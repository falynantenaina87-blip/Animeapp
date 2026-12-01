import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AdSlotConfig,
  AdminOverrideRecord,
  AnalyzedAnimeCoverageSummary,
  AnalyzedAnimeDetailResponse,
  AnimeReportItem,
  AnimeSeasonDetail,
  AnimeSeries,
  LanguageMode,
  MemorySummary,
  ReportStatus,
  SiteAnnouncement,
  SourceRoutingConfig,
  StaffPickItem,
  StoredIframeMirror,
  SupabaseStatusInfo,
  WatchProgressRecord,
} from '../src/types/stream.ts';
import { supabaseService } from './supabaseClient.ts';
import {
  normalizeAdminOverride,
  normalizeAnnouncement,
  normalizeStaffPicks,
  sortReportsByPriority,
  upsertAnimeReport,
  type UpsertReportInput,
} from '../src/utils/adminData.ts';
import {
  buildAnalyzedAnimeDetail,
  buildAnalyzedCoverageSummaries,
  createDefaultSourceRoutingConfig,
  createEmptyMemoryState,
  getAnimeAvailability,
  getAnimesMissingStoredIframesIds,
  getIncompleteAnalyzedAnimeIds,
  getRememberedDownloadPlayer,
  getRememberedPlayer,
  getRememberedSeriesPlayerLabel,
  getRememberedWorkingIframes,
  getStoredSeasonsDetailForAnime,
  getWatchOnlyHostsForEpisode,
  hasAnyPendingBrokenReportForAnime,
  hasPendingBrokenReportForEpisode,
  hasValidEpisodeStreamInDb,
  isEpisodeFinishedForBackgroundBot,
  makeEpisodeMemoryKey,
  markAnimesMissingIframesForRescan,
  markIncompleteAnimesForRescan,
  mergePlaybackMemoryStates,
  normalizeMemoryState,
  normalizeSourceRoutingConfig,
  recordAnimeAvailability,
  recordWatchOnlyHostForEpisode,
  recordWorkerTaskLog,
  recordWorkingPlayer,
  shouldPushInitialCloudState,
  summarizeMemoryState,
  type AnimeAvailabilityRecord,
  type PlaybackMemoryState,
  type RecordAvailabilityInput,
  type RecordWorkingPlayerInput,
  type RememberedEpisodeRecord,
  type RememberedPlayerLookup,
  type WorkerMemoryState,
  type WorkerTaskLog,
} from '../src/utils/playbackMemory.ts';

const MEMORY_FILENAME = 'streamapp-memory.json';
const CLOUD_PUSH_DEBOUNCE_MS = 30_000;
const DISK_FLUSH_DEBOUNCE_MS = 5_000;

function resolveMemoryDirectory(): { dir: string; writable: boolean; label: string } {
  const candidates = [
    process.env.MEMORY_DIR,
    path.resolve(process.cwd(), 'data'),
    path.join(os.tmpdir(), 'streamapp-data'),
  ].filter((v): v is string => Boolean(v && v.trim()));

  for (const candidate of candidates) {
    try {
      const resolved = path.resolve(candidate.trim());
      fs.mkdirSync(resolved, { recursive: true });
      const probe = path.join(resolved, '.write-check');
      fs.writeFileSync(probe, 'ok', 'utf8');
      fs.unlinkSync(probe);
      return {
        dir: resolved,
        writable: true,
        label:
          resolved === path.resolve(process.cwd(), 'data')
            ? 'data/streamapp-memory.json'
            : `${path.basename(resolved)}/${MEMORY_FILENAME}`,
      };
    } catch {
      // Try next storage candidate
    }
  }

  return {
    dir: os.tmpdir(),
    writable: false,
    label: 'mémoire vive uniquement',
  };
}

class ServerMemoryStore {
  private state: PlaybackMemoryState = createEmptyMemoryState();
  private storageDir: string;
  private storageFile: string;
  private storageWritable: boolean;
  private storageLabel: string;
  private cloudSyncTimer: NodeJS.Timeout | null = null;
  private diskFlushTimer: NodeJS.Timeout | null = null;
  private isHydrated = false;
  private isDirty = false;
  private initialSyncPromise: Promise<void>;

  constructor() {
    const resolved = resolveMemoryDirectory();
    this.storageDir = resolved.dir;
    this.storageFile = path.join(resolved.dir, MEMORY_FILENAME);
    this.storageWritable = resolved.writable;
    this.storageLabel = resolved.label;
    this.loadFromDisk();
    this.initialSyncPromise = this.initCloudSync().catch(() => {
      this.isHydrated = true;
    });
  }

  public async waitForInitialSync(): Promise<void> {
    await this.initialSyncPromise;
  }

  private isAnyCloudConfigured(): boolean {
    return supabaseService.isConfigured();
  }

  private async pushToCloudIfDirty(): Promise<void> {
    if (!this.isAnyCloudConfigured() || !this.isHydrated || !this.isDirty) {
      return;
    }
    this.isDirty = false;
    const res = await supabaseService.pushState(this.state);
    if (!res.ok) {
      this.isDirty = true;
    }
  }

  private async migrateStateToNormalizedTables(
    legacyRemoteState: PlaybackMemoryState | null
  ): Promise<boolean> {
    if (!supabaseService.isConfigured()) return false;

    const episodeList = Object.values(this.state.playersByEpisode || {});
    const availabilityList = Object.values(this.state.availability || {});

    let migratedOk = true;

    if (episodeList.length > 0) {
      const epRes = await supabaseService.upsertEpisodeStreamsBatch(episodeList);
      if (!epRes.ok) migratedOk = false;
    }

    if (availabilityList.length > 0) {
      const avRes = await supabaseService.upsertAnimeAvailabilitiesBatch(availabilityList);
      if (!avRes.ok) migratedOk = false;
    }

    await supabaseService.migrateLegacyWatchProgress();

    // Si la migration depuis l'ancien JSON monolithique (streamapp_memory_v1) vers les tables normalisées a réussi,
    // on compacte l'ancien snapshot streamapp_state pour éviter de futurs timeouts PostgreSQL.
    const hadLegacyStreamsInBlob = Boolean(
      legacyRemoteState &&
        (Object.keys(legacyRemoteState.playersByEpisode || {}).length > 0 ||
          Object.keys(legacyRemoteState.availability || {}).length > 0)
    );
    if (migratedOk && hadLegacyStreamsInBlob && supabaseService.areNormalizedTablesReady()) {
      await supabaseService.pushState(this.state);
    }

    return migratedOk;
  }

  private async initCloudSync(): Promise<void> {
    if (!this.isAnyCloudConfigured()) {
      this.isHydrated = true;
      return;
    }
    try {
      // 1. Lecture stricte AVANT toute écriture : on charge l'état existant (legacy + tables normalisées)
      const [sbPull, normPull] = await Promise.all([
        supabaseService.pullState(),
        supabaseService.pullNormalizedState(),
      ]);

      let mergedAnyRemote = false;

      if (sbPull.ok && sbPull.state) {
        this.mergeState(sbPull.state);
        mergedAnyRemote = true;
      }

      if (normPull.ok) {
        const normalizedPatch: PlaybackMemoryState = {
          ...createEmptyMemoryState(),
          playersByEpisode: normPull.playersByEpisode,
          playersBySeries: normPull.playersBySeries,
          availability: normPull.availability,
        };
        this.mergeState(normalizedPatch);
        mergedAnyRemote = true;
      }

      if (mergedAnyRemote) {
        this.writeStateToDiskOnly();
      }

      // 2. Autoriser les écritures cloud uniquement après la lecture initiale complète
      this.isHydrated = true;

      // 3. Migrer automatiquement sans perte les anciens flux (streamapp_memory_v1 / local) vers les tables normalisées
      if (normPull.ok) {
        await this.migrateStateToNormalizedTables(sbPull.ok ? sbPull.state : null);
      }

      // 4. Ne pousser l'état initial que si la base distante était explicitement vide et que l'état local contient des données
      if (shouldPushInitialCloudState(sbPull.ok, sbPull.state, this.state)) {
        this.isDirty = true;
        await this.pushToCloudIfDirty();
      } else if (this.isDirty) {
        await this.pushToCloudIfDirty();
      }
    } catch {
      // Conserver l'état local sans écraser la base distante en cas d'erreur réseau au démarrage
      this.isHydrated = true;
    }
  }

  public mergeState(remote: PlaybackMemoryState): void {
    this.state = mergePlaybackMemoryStates(this.state, remote);
  }

  /**
   * Planifie une synchronisation cloud avec debounce de 30s (uniquement si isHydrated && isDirty).
   * Aucune écriture vers Supabase n'est permise avant la fin de initCloudSync().
   */
  private scheduleCloudPush(immediate = false): void {
    this.isDirty = true;
    if (!this.isAnyCloudConfigured() || !this.isHydrated || !this.isDirty) {
      return;
    }
    if (this.cloudSyncTimer) {
      clearTimeout(this.cloudSyncTimer);
      this.cloudSyncTimer = null;
    }
    if (immediate) {
      void this.pushToCloudIfDirty();
      return;
    }
    this.cloudSyncTimer = setTimeout(() => {
      this.cloudSyncTimer = null;
      void this.pushToCloudIfDirty();
    }, CLOUD_PUSH_DEBOUNCE_MS);
    this.cloudSyncTimer.unref?.();
  }

  private loadFromDisk(): void {
    if (!this.storageWritable) return;
    try {
      if (!fs.existsSync(this.storageFile)) return;
      const raw = fs.readFileSync(this.storageFile, 'utf8');
      if (!raw.trim()) return;
      this.state = normalizeMemoryState(JSON.parse(raw));
    } catch {
      this.state = createEmptyMemoryState();
    }
  }

  private writeStateToDiskOnly(): void {
    if (!this.storageWritable) return;
    if (this.diskFlushTimer) {
      clearTimeout(this.diskFlushTimer);
      this.diskFlushTimer = null;
    }
    try {
      fs.mkdirSync(this.storageDir, { recursive: true });
      const tmpFile = `${this.storageFile}.${process.pid}.tmp`;
      // JSON compact pour limiter l'empreinte CPU/RAM lors d'écritures à 10 000+ flux
      fs.writeFileSync(tmpFile, JSON.stringify(this.state), 'utf8');
      fs.renameSync(tmpFile, this.storageFile);
    } catch {
      // Keep in-memory state intact even if disk write fails transiently
    }
  }

  private scheduleDiskWrite(): void {
    if (!this.storageWritable || this.diskFlushTimer) return;
    this.diskFlushTimer = setTimeout(() => {
      this.diskFlushTimer = null;
      this.writeStateToDiskOnly();
    }, DISK_FLUSH_DEBOUNCE_MS);
    this.diskFlushTimer.unref?.();
  }

  private flushToDisk(immediateCloud = false): void {
    this.scheduleCloudPush(immediateCloud);
    if (immediateCloud) {
      this.writeStateToDiskOnly();
    } else {
      this.scheduleDiskWrite();
    }
  }

  getRememberedPlayer(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number,
    seasonNumber = 1
  ): RememberedPlayerLookup | null {
    return getRememberedPlayer(this.state, animeId, lang, episodeNumber, seasonNumber);
  }

  getRememberedDownloadPlayer(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number,
    seasonNumber = 1
  ): RememberedPlayerLookup | null {
    return getRememberedDownloadPlayer(this.state, animeId, lang, episodeNumber, seasonNumber);
  }

  getRememberedSeriesPlayerLabel(
    animeId: string,
    lang: LanguageMode,
    seasonNumber = 1
  ): string | undefined {
    return getRememberedSeriesPlayerLabel(this.state, animeId, lang, seasonNumber);
  }

  hasValidEpisodeStreamInDb(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number,
    seasonNumber = 1
  ): boolean {
    return hasValidEpisodeStreamInDb(this.state, animeId, lang, episodeNumber, seasonNumber);
  }

  hasPendingBrokenReportForEpisode(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number
  ): boolean {
    return hasPendingBrokenReportForEpisode(this.state.reports, animeId, lang, episodeNumber);
  }

  hasAnyPendingBrokenReportForAnime(animeId: string): boolean {
    return hasAnyPendingBrokenReportForAnime(this.state.reports, animeId);
  }

  saveWorkingPlayer(input: RecordWorkingPlayerInput & { forceWrite?: boolean }): void {
    const epKey = makeEpisodeMemoryKey(
      input.animeId,
      input.lang,
      input.episodeNumber,
      input.seasonNumber || 1
    );
    const prevRecord = this.state.playersByEpisode[epKey];
    const incomingUrl = input.workingIframes?.[0]?.url || '';
    const prevUrl = prevRecord?.workingIframes?.[0]?.url || '';
    const unchanged = Boolean(
      !input.forceWrite &&
        prevRecord &&
        prevRecord.worksCount >= 1 &&
        prevRecord.playerLabel === input.playerLabel &&
        prevRecord.format === input.format &&
        prevRecord.quality === (input.quality || prevRecord.quality) &&
        (!incomingUrl || incomingUrl === prevUrl)
    );

    this.state = recordWorkingPlayer(this.state, input);
    this.scheduleDiskWrite();

    if (unchanged || !this.isHydrated || !supabaseService.isConfigured()) {
      return;
    }

    const epRecord: RememberedEpisodeRecord | undefined = this.state.playersByEpisode[epKey];
    if (epRecord) {
      void supabaseService.upsertEpisodeStream(epRecord).then((res) => {
        if (!res.ok && res.tableMissing) {
          this.scheduleCloudPush(false);
        }
      });
    }
  }

  getWatchOnlyHostsForEpisode(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number,
    seasonNumber = 1
  ): string[] {
    return getWatchOnlyHostsForEpisode(this.state, animeId, lang, episodeNumber, seasonNumber);
  }

  saveWatchOnlyHostForEpisode(input: {
    animeId: string;
    seasonNumber?: number;
    lang: LanguageMode;
    episodeNumber: number;
    playerLabel?: string;
    embedUrl?: string;
  }): void {
    const next = recordWatchOnlyHostForEpisode(this.state, input);
    if (next !== this.state) {
      this.state = next;
      this.flushToDisk();
    }
  }

  getRememberedWorkingIframes(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number,
    seasonNumber = 1
  ): StoredIframeMirror[] {
    return getRememberedWorkingIframes(this.state, animeId, lang, episodeNumber, seasonNumber);
  }

  getStoredSeasonsDetailForAnime(series: AnimeSeries): AnimeSeasonDetail[] {
    return getStoredSeasonsDetailForAnime(this.state, series);
  }

  isEpisodeFinishedForBackgroundBot(
    animeId: string,
    lang: LanguageMode,
    episodeNumber: number,
    seasonNumber = 1,
    requireStoredIframes = false
  ): boolean {
    return isEpisodeFinishedForBackgroundBot(
      this.state,
      animeId,
      lang,
      episodeNumber,
      seasonNumber,
      requireStoredIframes
    );
  }

  getAnalyzedCoverageSummaries(catalog: AnimeSeries[]): AnalyzedAnimeCoverageSummary[] {
    return buildAnalyzedCoverageSummaries(this.state, catalog);
  }

  getAnalyzedAnimeDetail(
    series: AnimeSeries,
    seasonsDetail?: AnimeSeasonDetail[]
  ): AnalyzedAnimeDetailResponse {
    return buildAnalyzedAnimeDetail(this.state, series, seasonsDetail);
  }

  getState(): PlaybackMemoryState {
    return this.state;
  }

  getAvailability(
    animeId: string,
    maxAgeMs?: number,
    expectedSourcesFingerprint?: string
  ): AnimeAvailabilityRecord | null {
    return getAnimeAvailability(
      this.state,
      animeId,
      maxAgeMs,
      Date.now(),
      expectedSourcesFingerprint
    );
  }

  saveAvailability(input: RecordAvailabilityInput): void {
    const key = input.animeId.trim().toLowerCase();
    const prev = this.state.availability[key];
    const unchanged = Boolean(
      prev &&
        prev.available === input.available &&
        prev.vfEpisodesCount === input.vfEpisodesCount &&
        prev.vostfrEpisodesCount === input.vostfrEpisodesCount &&
        Boolean(prev.scanComplete) === Boolean(input.scanComplete) &&
        (prev.scannedEpisodesCount || 0) === (input.scannedEpisodesCount || 0)
    );

    this.state = recordAnimeAvailability(this.state, input);
    this.scheduleDiskWrite();

    if (unchanged || !this.isHydrated || !supabaseService.isConfigured()) {
      return;
    }

    const record = this.state.availability[key];
    if (record) {
      void supabaseService.upsertAnimeAvailability(record).then((res) => {
        if (!res.ok && res.tableMissing) {
          this.scheduleCloudPush(false);
        }
      });
    }
  }

  recordWorkerTask(log: WorkerTaskLog): void {
    this.state = recordWorkerTaskLog(this.state, log);
    this.scheduleDiskWrite();
  }

  clearAll(): void {
    const preserved = {
      adminCredentialHash: this.state.adminCredentialHash,
      adminOverrides: this.state.adminOverrides,
      reports: this.state.reports,
      announcements: this.state.announcements,
      staffPicksTitle: this.state.staffPicksTitle,
      staffPicks: this.state.staffPicks,
      adConfig: this.state.adConfig,
      sourceConfig: this.state.sourceConfig,
    };
    this.state = {
      ...createEmptyMemoryState(),
      ...preserved,
    };
    this.flushToDisk(true);
  }

  // --- Admin Credential Hash ---
  getAdminCredentialHash(): string | undefined {
    return this.state.adminCredentialHash;
  }

  claimAdminCredentialHash(hash: string): boolean {
    if (this.state.adminCredentialHash) return false;
    this.state = {
      ...this.state,
      adminCredentialHash: hash,
    };
    this.flushToDisk(true);
    return true;
  }

  // --- Admin Manual Overrides ---
  getOverrides(): Record<string, AdminOverrideRecord> {
    return this.state.adminOverrides;
  }

  getOverride(animeId: string): AdminOverrideRecord | undefined {
    return this.state.adminOverrides[animeId.trim().toLowerCase()];
  }

  saveOverride(raw: unknown): AdminOverrideRecord | null {
    const normalized = normalizeAdminOverride(raw);
    if (!normalized) return null;
    const key = normalized.animeId.toLowerCase();
    const hasSourceBindings = Boolean(
      normalized.source1VfPath ||
        normalized.source1VostfrPath ||
        normalized.source2VfPath ||
        normalized.source2VostfrPath ||
        normalized.manualSeasons?.some(
          (ms) => ms.source1VfPath || ms.source1VostfrPath || ms.source2VfPath || ms.source2VostfrPath
        )
    );
    const seasonNumbers = new Set<number>([1]);
    for (const ms of normalized.manualSeasons || []) seasonNumbers.add(ms.seasonNumber);
    for (const ep of normalized.vfEpisodes) seasonNumbers.add(ep.seasonNumber || 1);
    for (const ep of normalized.vostfrEpisodes) seasonNumbers.add(ep.seasonNumber || 1);

    const nextAvailability = { ...this.state.availability };
    if (hasSourceBindings || (normalized.manualSeasons && normalized.manualSeasons.length > 0)) {
      delete nextAvailability[key];
    }

    this.state = {
      ...this.state,
      availability: nextAvailability,
      adminOverrides: {
        ...this.state.adminOverrides,
        [key]: normalized,
      },
    };
    if (
      normalized.vfEpisodes.length > 0 ||
      normalized.vostfrEpisodes.length > 0 ||
      (normalized.manualSeasons && normalized.manualSeasons.length > 0)
    ) {
      this.saveAvailability({
        animeId: key,
        title: normalized.title,
        available: true,
        vfEpisodesCount: normalized.vfEpisodes.length,
        vostfrEpisodesCount: normalized.vostfrEpisodes.length,
        vfPath: normalized.source1VfPath,
        vostfrPath: normalized.source1VostfrPath,
        source2VfPath: normalized.source2VfPath,
        source2VostfrPath: normalized.source2VostfrPath,
        seasonsCount: seasonNumbers.size,
        checkedBy: 'user',
      });
    }
    this.flushToDisk(true);
    return normalized;
  }

  deleteOverride(animeId: string): boolean {
    const key = animeId.trim().toLowerCase();
    if (!this.state.adminOverrides[key]) return false;
    const next = { ...this.state.adminOverrides };
    delete next[key];
    this.state = { ...this.state, adminOverrides: next };
    this.flushToDisk(true);
    return true;
  }

  // --- User Reports / Anime Requests ---
  getReports(): AnimeReportItem[] {
    return sortReportsByPriority(this.state.reports);
  }

  submitReport(input: UpsertReportInput): AnimeReportItem[] {
    this.state = {
      ...this.state,
      reports: upsertAnimeReport(this.state.reports, input),
    };
    this.flushToDisk(true);
    return this.getReports();
  }

  updateReportStatus(id: string, status: ReportStatus): AnimeReportItem | null {
    const idx = this.state.reports.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const updated: AnimeReportItem = {
      ...this.state.reports[idx],
      status,
      updatedAt: new Date().toISOString(),
    };
    const next = [...this.state.reports];
    next[idx] = updated;
    this.state = {
      ...this.state,
      reports: sortReportsByPriority(next),
    };
    this.flushToDisk(true);
    return updated;
  }

  deleteReport(id: string): boolean {
    const prevLen = this.state.reports.length;
    const next = this.state.reports.filter((r) => r.id !== id);
    if (next.length === prevLen) return false;
    this.state = { ...this.state, reports: next };
    this.flushToDisk(true);
    return true;
  }

  // --- Announcements ---
  getAnnouncements(onlyActive = false): SiteAnnouncement[] {
    const list = [...this.state.announcements].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    return onlyActive ? list.filter((a) => a.active) : list;
  }

  saveAnnouncement(raw: unknown): SiteAnnouncement | null {
    const normalized = normalizeAnnouncement(raw);
    if (!normalized) return null;
    const existingIdx = this.state.announcements.findIndex((a) => a.id === normalized.id);
    const next =
      existingIdx >= 0
        ? this.state.announcements.map((a, i) => (i === existingIdx ? normalized : a))
        : [normalized, ...this.state.announcements].slice(0, 30);
    this.state = {
      ...this.state,
      announcements: next,
    };
    this.flushToDisk(true);
    return normalized;
  }

  deleteAnnouncement(id: string): boolean {
    const prevLen = this.state.announcements.length;
    const next = this.state.announcements.filter((a) => a.id !== id);
    if (next.length === prevLen) return false;
    this.state = { ...this.state, announcements: next };
    this.flushToDisk(true);
    return true;
  }

  // --- Staff Picks ---
  getStaffPicks(): { title: string; items: StaffPickItem[] } {
    return {
      title: this.state.staffPicksTitle || 'Suggestions de la semaine',
      items: this.state.staffPicks,
    };
  }

  saveStaffPicks(title: string, rawItems: unknown): { title: string; items: StaffPickItem[] } {
    const cleanTitle = title.trim().slice(0, 80) || 'Suggestions de la semaine';
    const items = normalizeStaffPicks(rawItems);
    this.state = {
      ...this.state,
      staffPicksTitle: cleanTitle,
      staffPicksUpdatedAt: new Date().toISOString(),
      staffPicks: items,
    };
    this.flushToDisk(true);
    return { title: cleanTitle, items };
  }

  // --- Ad Config ---
  getStoredAdConfig(): AdSlotConfig | undefined {
    return this.state.adConfig;
  }

  saveStoredAdConfig(cfg: AdSlotConfig): void {
    this.state = {
      ...this.state,
      adConfig: {
        ...cfg,
        updatedAt: cfg.updatedAt || new Date().toISOString(),
      },
    };
    this.flushToDisk(true);
  }

  // --- Source Routing Config ---
  getSourceConfig(): SourceRoutingConfig {
    return this.state.sourceConfig
      ? normalizeSourceRoutingConfig(this.state.sourceConfig)
      : createDefaultSourceRoutingConfig();
  }

  saveSourceConfig(raw: unknown): SourceRoutingConfig {
    const normalized = normalizeSourceRoutingConfig(raw);
    normalized.updatedAt = new Date().toISOString();
    this.state = {
      ...this.state,
      sourceConfig: normalized,
    };
    this.flushToDisk(true);
    return normalized;
  }

  getIncompleteAnimeIds(catalog: AnimeSeries[]): string[] {
    return getIncompleteAnalyzedAnimeIds(this.state, catalog);
  }

  requeueIncompleteAnimes(catalog: AnimeSeries[]): string[] {
    const ids = getIncompleteAnalyzedAnimeIds(this.state, catalog);
    if (ids.length === 0) return [];
    const next = markIncompleteAnimesForRescan(this.state, ids);
    if (next !== this.state) {
      this.state = next;
      this.flushToDisk(true);
    }
    return ids;
  }

  getAnimesMissingStoredIframesIds(catalog: AnimeSeries[]): string[] {
    return getAnimesMissingStoredIframesIds(this.state, catalog);
  }

  requeueAnimesMissingIframes(catalog: AnimeSeries[]): string[] {
    const ids = getAnimesMissingStoredIframesIds(this.state, catalog);
    if (ids.length === 0) return [];
    const next = markAnimesMissingIframesForRescan(this.state, ids);
    if (next !== this.state) {
      this.state = next;
      this.flushToDisk(true);
    }
    return ids;
  }

  getSummary(): MemorySummary {
    const counts = summarizeMemoryState(this.state);
    return {
      ...counts,
      storageWritable: this.storageWritable,
      storagePathLabel: this.storageLabel,
    };
  }

  getSnapshot(): {
    summary: MemorySummary;
    recentPlayers: Array<{
      animeId: string;
      lang: LanguageMode;
      playerLabel: string;
      format: string;
      worksCount: number;
      lastWorkedAt: string;
    }>;
    unavailableAnimes: AnimeAvailabilityRecord[];
    worker: WorkerMemoryState;
  } {
    const recentPlayers = Object.values(this.state.playersBySeries)
      .sort((a, b) => b.lastWorkedAt.localeCompare(a.lastWorkedAt))
      .slice(0, 20);
    const unavailableAnimes = Object.values(this.state.availability)
      .filter((item) => !item.available)
      .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))
      .slice(0, 30);

    return {
      summary: this.getSummary(),
      recentPlayers,
      unavailableAnimes,
      worker: this.state.worker,
    };
  }

  // --- Cloud Database (Supabase uniquement) ---
  getSupabaseStatus(): SupabaseStatusInfo {
    const sb = supabaseService.getStatus();
    return {
      ...sb,
      syncedStreamsCount:
        sb.syncedStreamsCount || Object.keys(this.state.playersByEpisode).length,
      syncedSeriesCount:
        sb.syncedSeriesCount || Object.keys(this.state.availability).length,
      activeBackend: sb.configured ? 'supabase' : 'local',
    };
  }

  updateSupabaseConfig(url: string, key: string): boolean {
    const configured = supabaseService.configure(url, key);
    if (configured) {
      this.isHydrated = false;
      this.initialSyncPromise = this.initCloudSync().catch(() => {
        this.isHydrated = true;
      });
    }
    return configured;
  }

  async testSupabaseConnection() {
    return supabaseService.testConnection();
  }

  async syncWithSupabase(): Promise<{
    ok: boolean;
    message: string;
    status: SupabaseStatusInfo;
  }> {
    if (!this.isAnyCloudConfigured()) {
      return {
        ok: false,
        message: 'Supabase n’est pas configuré (renseignez SUPABASE_URL et sa clé API).',
        status: this.getSupabaseStatus(),
      };
    }

    if (!this.isHydrated) {
      await this.waitForInitialSync();
    }

    const test = await supabaseService.testConnection();
    if (!test.ok && !test.connected) {
      return {
        ok: false,
        message: test.message,
        status: this.getSupabaseStatus(),
      };
    }

    const [remotePull, normPull] = await Promise.all([
      supabaseService.pullState(),
      supabaseService.pullNormalizedState(),
    ]);

    if (remotePull.ok && remotePull.state) {
      this.mergeState(remotePull.state);
    }
    if (normPull.ok) {
      this.mergeState({
        ...createEmptyMemoryState(),
        playersByEpisode: normPull.playersByEpisode,
        playersBySeries: normPull.playersBySeries,
        availability: normPull.availability,
      });
    }
    this.writeStateToDiskOnly();

    if (normPull.ok) {
      await this.migrateStateToNormalizedTables(remotePull.ok ? remotePull.state : null);
    }

    if (remotePull.ok) {
      const push = await supabaseService.pushState(this.state);
      if (push.ok) {
        this.isDirty = false;
        return {
          ok: true,
          message: normPull.ok
            ? 'Supabase synchronisé (tables normalisées et configuration).'
            : 'Supabase synchronisé.',
          status: this.getSupabaseStatus(),
        };
      }
      return {
        ok: false,
        message: `Supabase : ${push.error || 'erreur push'}`,
        status: this.getSupabaseStatus(),
      };
    }

    return {
      ok: false,
      message: `Supabase : ${remotePull.error || 'erreur pull'}`,
      status: this.getSupabaseStatus(),
    };
  }

  async saveWatchProgress(record: WatchProgressRecord): Promise<boolean> {
    if (!supabaseService.isConfigured()) return false;
    return supabaseService.saveWatchProgress(record);
  }

  async getWatchProgress(userId: string): Promise<Record<string, WatchProgressRecord>> {
    if (!supabaseService.isConfigured()) return {};
    return supabaseService.getWatchProgress(userId);
  }

  exportSnapshot(): string {
    return JSON.stringify(this.state, null, 2);
  }

  importSnapshot(rawJson: string): boolean {
    try {
      const parsed = JSON.parse(rawJson);
      this.mergeState(normalizeMemoryState(parsed));
      this.flushToDisk(true);
      if (this.isHydrated && supabaseService.isConfigured()) {
        void this.migrateStateToNormalizedTables(null);
      }
      return true;
    } catch {
      return false;
    }
  }
}

export const memoryStore = new ServerMemoryStore();
