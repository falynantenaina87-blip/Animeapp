import type {
  AdSlotConfig,
  AdminOverrideRecord,
  AnalyzedAnimeCoverageSummary,
  AnalyzedAnimeDetailResponse,
  AnalyzedEpisodeDetail,
  AnalyzedSeasonCoverageSummary,
  AnalyzedSeasonDetail,
  AnimeReportItem,
  AnimeSeasonDetail,
  AnimeSeries,
  EpisodeItem,
  LanguageMode,
  SiteAnnouncement,
  SourceKey,
  SourceRoutingConfig,
  SourceSlotConfig,
  SourceSlotEngine,
  StaffPickItem,
  StoredIframeMirror,
} from '../types/stream.ts';
import {
  normalizeAdminOverride,
  normalizeAnnouncement,
  normalizeStaffPicks,
  sortReportsByPriority,
} from './adminData.ts';
import {
  formatEpisodeLabel,
  isIgnoredVideoHost,
  isSafePublicHttpUrl,
  qualityLabelToHeight,
} from './source1Parser.ts';

export const UNAVAILABLE_CACHE_TTL_MS = 45 * 60 * 1000;
export const AVAILABLE_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

export interface RememberedEpisodeRecord {
  animeId: string;
  seasonNumber?: number;
  lang: LanguageMode;
  episodeNumber: number;
  hostIndex: number;
  playerLabel: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality: string;
  source?: 'source1' | 'source2' | 'source3';
  workingIframes?: StoredIframeMirror[];
  worksCount: number;
  lastWorkedAt: string;
}

export interface RememberedSeriesRecord {
  animeId: string;
  seasonNumber?: number;
  lang: LanguageMode;
  hostIndex: number;
  playerLabel: string;
  format: string;
  source?: 'source1' | 'source2' | 'source3';
  worksCount: number;
  lastWorkedAt: string;
}

export interface AnimeAvailabilityRecord {
  animeId: string;
  title: string;
  available: boolean;
  vfEpisodesCount: number;
  vostfrEpisodesCount: number;
  vfPath?: string;
  vostfrPath?: string;
  source2VfPath?: string;
  source2VostfrPath?: string;
  source3VfPath?: string;
  source3VostfrPath?: string;
  seasonsCount?: number;
  scannedEpisodesCount?: number;
  scanComplete?: boolean;
  checkedBy?: 'user' | 'worker';
  sourcesFingerprint?: string;
  reason?: string;
  checkedAt: string;
}

export interface WorkerTaskLog {
  animeId: string;
  title: string;
  status: 'available' | 'unavailable' | 'bot_blocked' | 'error';
  vfEpisodesCount: number;
  vostfrEpisodesCount: number;
  scannedEpisodesCount?: number;
  downloadableEpisodesCount?: number;
  bestPlayerLabel?: string;
  bestSource?: 'source1' | 'source2' | 'source3';
  durationSec?: number;
  botId?: number;
  checkedAt: string;
}

export interface WorkerMemoryState {
  totalTasksCompleted: number;
  lastRunAt?: string;
  lastAnimeId?: string;
  lastAnimeTitle?: string;
  lastStatus?: string;
  recentLogs: WorkerTaskLog[];
}

export interface PlaybackMemoryState {
  version: number;
  playersByEpisode: Record<string, RememberedEpisodeRecord>;
  playersBySeries: Record<string, RememberedSeriesRecord>;
  downloadPlayersBySeries: Record<string, RememberedSeriesRecord>;
  watchOnlyHostsByEpisode?: Record<string, string[]>;
  availability: Record<string, AnimeAvailabilityRecord>;
  worker: WorkerMemoryState;
  adminCredentialHash?: string;
  adminOverrides: Record<string, AdminOverrideRecord>;
  reports: AnimeReportItem[];
  announcements: SiteAnnouncement[];
  staffPicksTitle: string;
  staffPicksUpdatedAt?: string;
  staffPicks: StaffPickItem[];
  adConfig?: AdSlotConfig;
  sourceConfig?: SourceRoutingConfig;
}

export interface RecordWorkingPlayerInput {
  animeId: string;
  seasonNumber?: number;
  lang: LanguageMode;
  episodeNumber: number;
  hostIndex: number;
  playerLabel: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality: string;
  source?: 'source1' | 'source2' | 'source3';
  embedUrl?: string;
  workingIframes?: StoredIframeMirror[];
  nowIso?: string;
}

export interface RecordAvailabilityInput {
  animeId: string;
  title: string;
  available: boolean;
  vfEpisodesCount: number;
  vostfrEpisodesCount: number;
  vfPath?: string;
  vostfrPath?: string;
  source2VfPath?: string;
  source2VostfrPath?: string;
  source3VfPath?: string;
  source3VostfrPath?: string;
  seasonsCount?: number;
  scannedEpisodesCount?: number;
  scanComplete?: boolean;
  checkedBy?: 'user' | 'worker';
  sourcesFingerprint?: string;
  reason?: string;
  checkedAt?: string;
}

export interface RememberedPlayerLookup {
  scope: 'episode' | 'series';
  hostIndex: number;
  playerLabel: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality?: string;
  source?: 'source1' | 'source2' | 'source3';
  worksCount: number;
  lastWorkedAt: string;
}

export interface EffectiveSourceSlot {
  slotKey: SourceKey;
  effectiveEngine: SourceKey;
  baseUrl: string;
  cookie?: string;
  userAgent?: string;
}

const HOST_BRAND_KEYWORDS = [
  'sibnet',
  'vidmoly',
  'sendvid',
  'streamtape',
  'stape',
  'mytv',
  'my.mail.ru',
  'ok.ru',
  'uqload',
  'dood',
  'luluvdo',
  'lulustream',
  'smoothpre',
  'oneupload',
  'fusevideo',
  'streamwish',
  'filelions',
  'vidhide',
  'mp4upload',
  'yourupload',
  'lecteurvideo',
];

function cleanSeasonNumber(seasonNumber?: number): number {
  if (typeof seasonNumber !== 'number' || !Number.isFinite(seasonNumber) || seasonNumber < 1) {
    return 1;
  }
  return Math.floor(seasonNumber);
}

export function makeEpisodeMemoryKey(
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1
): string {
  const id = animeId.trim().toLowerCase();
  const s = cleanSeasonNumber(seasonNumber);
  const ep = Math.max(1, Math.floor(episodeNumber));
  return s > 1 ? `${id}:s${s}:${lang}:${ep}` : `${id}:${lang}:${ep}`;
}

export function makeSeriesMemoryKey(
  animeId: string,
  lang: LanguageMode,
  seasonNumber = 1
): string {
  const id = animeId.trim().toLowerCase();
  const s = cleanSeasonNumber(seasonNumber);
  return s > 1 ? `${id}:s${s}:${lang}` : `${id}:${lang}`;
}

export function createEmptyMemoryState(): PlaybackMemoryState {
  return {
    version: 1,
    playersByEpisode: {},
    playersBySeries: {},
    downloadPlayersBySeries: {},
    watchOnlyHostsByEpisode: {},
    availability: {},
    worker: {
      totalTasksCompleted: 0,
      recentLogs: [],
    },
    adminOverrides: {},
    reports: [],
    announcements: [],
    staffPicksTitle: 'Suggestions de la semaine',
    staffPicks: [],
  };
}

export function sanitizeHttpHeaderValue(raw: unknown, maxLen = 2048): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, maxLen);
  return cleaned || undefined;
}

export function createDefaultSourceRoutingConfig(): SourceRoutingConfig {
  return {
    balanceMode: 'equal',
    priorityOrder: ['source1', 'source2', 'source3'],
    storeIframesEnabled: true,
    storedIframesMode: 'fallback',
    slots: {
      source1: { enabled: true, engine: 'native' },
      source2: { enabled: true, engine: 'native' },
      source3: { enabled: true, engine: 'native' },
    },
  };
}

function normalizeSlotConfig(raw: unknown): SourceSlotConfig {
  if (!raw || typeof raw !== 'object') {
    return { enabled: true, engine: 'native' };
  }
  const obj = raw as Record<string, unknown>;
  const validEngines: SourceSlotEngine[] = [
    'native',
    'source1',
    'source2',
    'source3',
    'disabled',
  ];
  const engine = validEngines.includes(obj.engine as SourceSlotEngine)
    ? (obj.engine as SourceSlotEngine)
    : 'native';
  const enabled = obj.enabled !== false && engine !== 'disabled';
  const rawUrl = typeof obj.customBaseUrl === 'string' ? obj.customBaseUrl.trim().replace(/\/+$/, '') : '';
  const customBaseUrl = rawUrl && isSafePublicHttpUrl(rawUrl) ? rawUrl : undefined;
  return {
    enabled,
    engine,
    customBaseUrl,
    customCookie: sanitizeHttpHeaderValue(obj.customCookie, 4096),
    customUserAgent: sanitizeHttpHeaderValue(obj.customUserAgent, 512),
  };
}

export function normalizeSourceRoutingConfig(raw: unknown): SourceRoutingConfig {
  const defaults = createDefaultSourceRoutingConfig();
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as Record<string, unknown>;

  const balanceMode = obj.balanceMode === 'ordered' ? 'ordered' : 'equal';
  const validKeys: SourceKey[] = ['source1', 'source2', 'source3'];
  const rawOrder = Array.isArray(obj.priorityOrder)
    ? obj.priorityOrder.filter((k): k is SourceKey => validKeys.includes(k as SourceKey))
    : [];
  const priorityOrder: SourceKey[] = [...rawOrder];
  for (const k of validKeys) {
    if (!priorityOrder.includes(k)) priorityOrder.push(k);
  }

  const slotsRaw = (obj.slots && typeof obj.slots === 'object' ? obj.slots : {}) as Record<
    string,
    unknown
  >;

  const storedMode =
    obj.storedIframesMode === 'prefer' || obj.storedIframesMode === 'off'
      ? obj.storedIframesMode
      : 'fallback';

  return {
    balanceMode,
    priorityOrder,
    globalCookie: sanitizeHttpHeaderValue(obj.globalCookie, 4096),
    globalUserAgent: sanitizeHttpHeaderValue(obj.globalUserAgent, 512),
    storeIframesEnabled: obj.storeIframesEnabled !== false,
    storedIframesMode: storedMode,
    slots: {
      source1: normalizeSlotConfig(slotsRaw.source1),
      source2: normalizeSlotConfig(slotsRaw.source2),
      source3: normalizeSlotConfig(slotsRaw.source3),
    },
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
  };
}

export function resolveEffectiveSourceSlots(
  config: SourceRoutingConfig,
  envBaseUrls: Partial<Record<SourceKey, string>>
): EffectiveSourceSlot[] {
  const results: EffectiveSourceSlot[] = [];
  for (const slotKey of config.priorityOrder) {
    const slot = config.slots[slotKey];
    if (!slot || !slot.enabled || slot.engine === 'disabled') continue;
    const effectiveEngine: SourceKey =
      slot.engine === 'native' ? slotKey : (slot.engine as SourceKey);
    const envBase = envBaseUrls[effectiveEngine]?.trim().replace(/\/+$/, '');
    const baseUrl = slot.customBaseUrl || envBase;
    if (!baseUrl || !isSafePublicHttpUrl(baseUrl)) continue;
    results.push({
      slotKey,
      effectiveEngine,
      baseUrl,
      cookie: slot.customCookie || config.globalCookie,
      userAgent: slot.customUserAgent || config.globalUserAgent,
    });
  }
  return results;
}

export function isStableIframeUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!isSafePublicHttpUrl(trimmed)) return false;
  if (isIgnoredVideoHost(trimmed)) return false;
  // Reject expiring direct CDN media paths (.mp4 / .m3u8 / .ts / .webm / .mkv)
  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.toLowerCase();
    if (/\.(?:mp4|m3u8|webm|mkv|mov|ts)$/.test(pathname)) {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

function formatPriorityRank(fmt?: string): number {
  if (fmt === 'MP4') return 4;
  if (fmt === 'VIDEO') return 3;
  if (fmt === 'HLS') return 2;
  return 1;
}

export function mergeStoredIframeMirrors(
  existing: StoredIframeMirror[] = [],
  incoming: StoredIframeMirror[] = []
): StoredIframeMirror[] {
  const byUrl = new Map<string, StoredIframeMirror>();

  for (const item of [...existing, ...incoming]) {
    if (!item || typeof item.url !== 'string') continue;
    const cleanUrl = item.url.trim();
    if (!isStableIframeUrl(cleanUrl)) continue;
    const prev = byUrl.get(cleanUrl);
    if (!prev) {
      byUrl.set(cleanUrl, {
        ...item,
        url: cleanUrl,
      });
      continue;
    }

    const prevRank = formatPriorityRank(prev.format);
    const nextRank = formatPriorityRank(item.format);
    const keepIncoming =
      nextRank > prevRank ||
      (nextRank === prevRank && (item.lastWorkedAt || '') > (prev.lastWorkedAt || ''));

    byUrl.set(cleanUrl, keepIncoming ? { ...item, url: cleanUrl } : prev);
  }

  return Array.from(byUrl.values())
    .sort((a, b) => {
      const rDiff = formatPriorityRank(b.format) - formatPriorityRank(a.format);
      if (rDiff !== 0) return rDiff;
      const qDiff =
        qualityLabelToHeight(b.quality || '') - qualityLabelToHeight(a.quality || '');
      if (qDiff !== 0) return qDiff;
      return (b.lastWorkedAt || '').localeCompare(a.lastWorkedAt || '');
    })
    .slice(0, 12);
}

export function hasStoredIframeUrls(epRec?: RememberedEpisodeRecord | null): boolean {
  return Boolean(
    epRec?.workingIframes && epRec.workingIframes.some((m) => isStableIframeUrl(m.url))
  );
}

export function normalizeMemoryState(raw: unknown): PlaybackMemoryState {
  const base = createEmptyMemoryState();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;

  if (obj.playersByEpisode && typeof obj.playersByEpisode === 'object') {
    for (const [k, v] of Object.entries(obj.playersByEpisode as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as RememberedEpisodeRecord;
      if (!rec.animeId || !rec.playerLabel || isIgnoredVideoHost(rec.playerLabel)) continue;
      const cleanMirrors = Array.isArray(rec.workingIframes)
        ? mergeStoredIframeMirrors([], rec.workingIframes)
        : undefined;
      base.playersByEpisode[k] = {
        ...rec,
        animeId: rec.animeId.trim().toLowerCase(),
        seasonNumber: cleanSeasonNumber(rec.seasonNumber),
        workingIframes: cleanMirrors && cleanMirrors.length > 0 ? cleanMirrors : undefined,
        worksCount: typeof rec.worksCount === 'number' ? rec.worksCount : 1,
        lastWorkedAt: rec.lastWorkedAt || new Date().toISOString(),
      };
    }
  }

  if (obj.playersBySeries && typeof obj.playersBySeries === 'object') {
    for (const [k, v] of Object.entries(obj.playersBySeries as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as RememberedSeriesRecord;
      if (!rec.animeId || !rec.playerLabel || isIgnoredVideoHost(rec.playerLabel)) continue;
      base.playersBySeries[k] = {
        ...rec,
        animeId: rec.animeId.trim().toLowerCase(),
        seasonNumber: cleanSeasonNumber(rec.seasonNumber),
        worksCount: typeof rec.worksCount === 'number' ? rec.worksCount : 1,
        lastWorkedAt: rec.lastWorkedAt || new Date().toISOString(),
      };
    }
  }

  if (obj.downloadPlayersBySeries && typeof obj.downloadPlayersBySeries === 'object') {
    for (const [k, v] of Object.entries(obj.downloadPlayersBySeries as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as RememberedSeriesRecord;
      if (!rec.animeId || !rec.playerLabel || isIgnoredVideoHost(rec.playerLabel)) continue;
      base.downloadPlayersBySeries[k] = {
        ...rec,
        animeId: rec.animeId.trim().toLowerCase(),
        seasonNumber: cleanSeasonNumber(rec.seasonNumber),
        worksCount: typeof rec.worksCount === 'number' ? rec.worksCount : 1,
        lastWorkedAt: rec.lastWorkedAt || new Date().toISOString(),
      };
    }
  }

  if (obj.watchOnlyHostsByEpisode && typeof obj.watchOnlyHostsByEpisode === 'object') {
    const cleanHosts: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(obj.watchOnlyHostsByEpisode as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue;
      const list = Array.from(
        new Set(v.filter((item): item is string => typeof item === 'string' && item.trim().length > 0))
      ).slice(0, 12);
      if (list.length > 0) cleanHosts[k] = list;
    }
    base.watchOnlyHostsByEpisode = cleanHosts;
  }

  if (obj.availability && typeof obj.availability === 'object') {
    for (const [k, v] of Object.entries(obj.availability as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as AnimeAvailabilityRecord;
      if (!rec.animeId) continue;
      base.availability[k.trim().toLowerCase()] = {
        ...rec,
        animeId: rec.animeId.trim().toLowerCase(),
        checkedAt: rec.checkedAt || new Date().toISOString(),
      };
    }
  }

  if (obj.worker && typeof obj.worker === 'object') {
    const w = obj.worker as WorkerMemoryState;
    base.worker = {
      totalTasksCompleted:
        typeof w.totalTasksCompleted === 'number' ? w.totalTasksCompleted : 0,
      lastRunAt: w.lastRunAt,
      lastAnimeId: w.lastAnimeId,
      lastAnimeTitle: w.lastAnimeTitle,
      lastStatus: w.lastStatus,
      recentLogs: Array.isArray(w.recentLogs) ? w.recentLogs.slice(0, 40) : [],
    };
  }

  if (typeof obj.adminCredentialHash === 'string' && obj.adminCredentialHash.trim()) {
    base.adminCredentialHash = obj.adminCredentialHash.trim();
  }

  if (obj.adminOverrides && typeof obj.adminOverrides === 'object') {
    for (const [k, v] of Object.entries(obj.adminOverrides as Record<string, unknown>)) {
      const normalized = normalizeAdminOverride(v);
      if (normalized) {
        base.adminOverrides[k.trim().toLowerCase()] = normalized;
      }
    }
  }

  if (Array.isArray(obj.reports)) {
    base.reports = sortReportsByPriority(
      obj.reports.filter((r): r is AnimeReportItem => Boolean(r && typeof r === 'object' && r.id && r.title))
    );
  }

  if (Array.isArray(obj.announcements)) {
    base.announcements = obj.announcements
      .map((a) => normalizeAnnouncement(a))
      .filter((a): a is SiteAnnouncement => a !== null);
  }

  if (typeof obj.staffPicksTitle === 'string' && obj.staffPicksTitle.trim()) {
    base.staffPicksTitle = obj.staffPicksTitle.trim().slice(0, 80);
  }
  if (typeof obj.staffPicksUpdatedAt === 'string') {
    base.staffPicksUpdatedAt = obj.staffPicksUpdatedAt;
  }
  if (Array.isArray(obj.staffPicks)) {
    base.staffPicks = normalizeStaffPicks(obj.staffPicks);
  }

  if (obj.adConfig && typeof obj.adConfig === 'object') {
    const rawAd = obj.adConfig as Record<string, unknown>;
    base.adConfig = {
      enabled: rawAd.enabled !== false,
      durationSeconds:
        typeof rawAd.durationSeconds === 'number' && Number.isFinite(rawAd.durationSeconds)
          ? Math.max(0, Math.min(30, Math.round(rawAd.durationSeconds)))
          : 15,
      sponsorName:
        typeof rawAd.sponsorName === 'string' && rawAd.sponsorName.trim()
          ? rawAd.sponsorName.trim()
          : typeof rawAd.sponsorTitle === 'string' && rawAd.sponsorTitle.trim()
          ? rawAd.sponsorTitle.trim()
          : 'Partenaire Cinéma · Sponsor',
      headline:
        typeof rawAd.headline === 'string' && rawAd.headline.trim()
          ? rawAd.headline.trim()
          : typeof rawAd.sponsorTagline === 'string' && rawAd.sponsorTagline.trim()
          ? rawAd.sponsorTagline.trim()
          : 'Lecture HD et téléchargement MP4 offerts grâce au sponsor de la séance',
      ctaLabel:
        typeof rawAd.ctaLabel === 'string' && rawAd.ctaLabel.trim()
          ? rawAd.ctaLabel.trim()
          : 'Découvrir l’offre partenaire',
      targetUrl:
        typeof rawAd.targetUrl === 'string' && rawAd.targetUrl.trim()
          ? rawAd.targetUrl.trim()
          : typeof rawAd.ctaUrl === 'string' && rawAd.ctaUrl.trim()
          ? rawAd.ctaUrl.trim()
          : 'https://example.org/sponsor',
      updatedAt: typeof rawAd.updatedAt === 'string' ? rawAd.updatedAt : undefined,
    };
  }

  if (obj.sourceConfig && typeof obj.sourceConfig === 'object') {
    base.sourceConfig = normalizeSourceRoutingConfig(obj.sourceConfig);
  }

  return base;
}

export function mergePlaybackMemoryStates(
  local: PlaybackMemoryState,
  remoteRaw: PlaybackMemoryState
): PlaybackMemoryState {
  const remote = normalizeMemoryState(remoteRaw);
  const next: PlaybackMemoryState = {
    ...local,
    playersByEpisode: { ...local.playersByEpisode },
    playersBySeries: { ...local.playersBySeries },
    downloadPlayersBySeries: { ...local.downloadPlayersBySeries },
    watchOnlyHostsByEpisode: { ...(local.watchOnlyHostsByEpisode || {}) },
    availability: { ...local.availability },
    adminOverrides: { ...local.adminOverrides },
    worker: {
      totalTasksCompleted: Math.max(
        local.worker.totalTasksCompleted || 0,
        remote.worker.totalTasksCompleted || 0
      ),
      lastRunAt:
        (remote.worker.lastRunAt || '') > (local.worker.lastRunAt || '')
          ? remote.worker.lastRunAt
          : local.worker.lastRunAt,
      lastAnimeId:
        (remote.worker.lastRunAt || '') > (local.worker.lastRunAt || '')
          ? remote.worker.lastAnimeId
          : local.worker.lastAnimeId,
      lastAnimeTitle:
        (remote.worker.lastRunAt || '') > (local.worker.lastRunAt || '')
          ? remote.worker.lastAnimeTitle
          : local.worker.lastAnimeTitle,
      lastStatus:
        (remote.worker.lastRunAt || '') > (local.worker.lastRunAt || '')
          ? remote.worker.lastStatus
          : local.worker.lastStatus,
      recentLogs:
        (remote.worker.recentLogs?.length || 0) >= (local.worker.recentLogs?.length || 0)
          ? remote.worker.recentLogs
          : local.worker.recentLogs,
    },
  };

  for (const [k, remEp] of Object.entries(remote.playersByEpisode)) {
    const locEp = next.playersByEpisode[k];
    if (!locEp) {
      next.playersByEpisode[k] = remEp;
      continue;
    }
    const mergedMirrors = mergeStoredIframeMirrors(locEp.workingIframes, remEp.workingIframes);
    const locRank = formatPriorityRank(locEp.format);
    const remRank = formatPriorityRank(remEp.format);
    const useRemote =
      remRank > locRank ||
      (remRank === locRank && (remEp.lastWorkedAt || '') > (locEp.lastWorkedAt || ''));
    const chosen = useRemote ? remEp : locEp;
    next.playersByEpisode[k] = {
      ...chosen,
      worksCount: Math.max(locEp.worksCount || 1, remEp.worksCount || 1),
      workingIframes: mergedMirrors.length > 0 ? mergedMirrors : chosen.workingIframes,
    };
  }

  for (const [k, remSer] of Object.entries(remote.playersBySeries)) {
    const locSer = next.playersBySeries[k];
    if (!locSer || (remSer.lastWorkedAt || '') > (locSer.lastWorkedAt || '')) {
      next.playersBySeries[k] = remSer;
    }
  }

  for (const [k, remDl] of Object.entries(remote.downloadPlayersBySeries)) {
    const locDl = next.downloadPlayersBySeries[k];
    if (!locDl) {
      next.downloadPlayersBySeries[k] = remDl;
    } else {
      const remIsMp4 = remDl.format === 'MP4' || remDl.format === 'VIDEO';
      const locIsMp4 = locDl.format === 'MP4' || locDl.format === 'VIDEO';
      if ((remIsMp4 && !locIsMp4) || (remIsMp4 === locIsMp4 && (remDl.lastWorkedAt || '') > (locDl.lastWorkedAt || ''))) {
        next.downloadPlayersBySeries[k] = remDl;
      }
    }
  }

  for (const [k, remHosts] of Object.entries(remote.watchOnlyHostsByEpisode || {})) {
    const locHosts = next.watchOnlyHostsByEpisode![k] || [];
    next.watchOnlyHostsByEpisode![k] = Array.from(new Set([...locHosts, ...remHosts])).slice(0, 12);
  }

  for (const [k, remAv] of Object.entries(remote.availability)) {
    const locAv = next.availability[k];
    if (!locAv || (remAv.checkedAt || '') > (locAv.checkedAt || '')) {
      next.availability[k] = remAv;
    }
  }

  if (!next.adminCredentialHash && remote.adminCredentialHash) {
    next.adminCredentialHash = remote.adminCredentialHash;
  }

  for (const [k, remOv] of Object.entries(remote.adminOverrides)) {
    const locOv = next.adminOverrides[k];
    if (!locOv || (remOv.updatedAt || '') > (locOv.updatedAt || '')) {
      next.adminOverrides[k] = remOv;
    }
  }

  if (remote.reports.length > 0) {
    const byId = new Map<string, AnimeReportItem>();
    for (const r of [...local.reports, ...remote.reports]) {
      const prev = byId.get(r.id);
      if (!prev || (r.updatedAt || '') > (prev.updatedAt || '')) {
        byId.set(r.id, r);
      }
    }
    next.reports = sortReportsByPriority(Array.from(byId.values()));
  }

  if (remote.announcements.length > 0 && local.announcements.length === 0) {
    next.announcements = remote.announcements;
  } else if (remote.announcements.length > 0) {
    const byId = new Map<string, SiteAnnouncement>();
    for (const a of [...local.announcements, ...remote.announcements]) {
      byId.set(a.id, a);
    }
    next.announcements = Array.from(byId.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
  }

  const localStaffTs = local.staffPicksUpdatedAt || '';
  const remoteStaffTs = remote.staffPicksUpdatedAt || '';
  if (remoteStaffTs > localStaffTs || (local.staffPicks.length === 0 && remote.staffPicks.length > 0)) {
    next.staffPicksTitle = remote.staffPicksTitle || next.staffPicksTitle;
    next.staffPicks = remote.staffPicks;
    next.staffPicksUpdatedAt = remote.staffPicksUpdatedAt;
  } else if (remote.staffPicksTitle && remote.staffPicksTitle !== 'Suggestions de la semaine' && local.staffPicksTitle === 'Suggestions de la semaine') {
    next.staffPicksTitle = remote.staffPicksTitle;
  }

  if (remote.adConfig) {
    const locAdTs = local.adConfig?.updatedAt || '';
    const remAdTs = remote.adConfig.updatedAt || '';
    if (!local.adConfig || remAdTs >= locAdTs) {
      next.adConfig = remote.adConfig;
    }
  }

  if (remote.sourceConfig) {
    const locSrcTs = local.sourceConfig?.updatedAt || '';
    const remSrcTs = remote.sourceConfig.updatedAt || '';
    if (!local.sourceConfig || remSrcTs >= locSrcTs) {
      next.sourceConfig = remote.sourceConfig;
    }
  }

  return next;
}

export function shouldPushInitialCloudState(
  pullOk: boolean,
  remoteState: PlaybackMemoryState | null,
  localState: PlaybackMemoryState
): boolean {
  if (!pullOk) return false;
  if (remoteState !== null) return false;

  return (
    Object.keys(localState.playersByEpisode).length > 0 ||
    Object.keys(localState.availability).length > 0 ||
    Object.keys(localState.adminOverrides).length > 0 ||
    localState.reports.length > 0 ||
    localState.announcements.length > 0 ||
    localState.staffPicks.length > 0 ||
    Boolean(localState.adminCredentialHash)
  );
}

function isDownloadableFormat(fmt: string): boolean {
  return fmt === 'MP4' || fmt === 'VIDEO' || fmt === 'HLS';
}

export function recordWorkingPlayer(
  state: PlaybackMemoryState,
  input: RecordWorkingPlayerInput
): PlaybackMemoryState {
  if (!input.animeId || !input.playerLabel || isIgnoredVideoHost(input.playerLabel)) {
    return state;
  }

  const animeId = input.animeId.trim().toLowerCase();
  const seasonNumber = cleanSeasonNumber(input.seasonNumber);
  const episodeNumber = Math.max(1, Math.floor(input.episodeNumber));
  const nowIso = input.nowIso || new Date().toISOString();
  const epKey = makeEpisodeMemoryKey(animeId, input.lang, episodeNumber, seasonNumber);
  const seriesKey = makeSeriesMemoryKey(animeId, input.lang, seasonNumber);

  const prevEp = state.playersByEpisode[epKey];
  const incomingMirrors: StoredIframeMirror[] = [
    ...(input.workingIframes || []),
    ...(input.embedUrl && isStableIframeUrl(input.embedUrl)
      ? [
          {
            url: input.embedUrl.trim(),
            playerLabel: input.playerLabel,
            hostIndex: input.hostIndex,
            format: input.format,
            quality: input.quality,
            source: input.source,
            lastWorkedAt: nowIso,
          },
        ]
      : []),
  ];

  const mergedMirrors = mergeStoredIframeMirrors(prevEp?.workingIframes, incomingMirrors);

  // Do not downgrade an already-working MP4/HLS episode record to EMBED
  const prevRank = prevEp ? formatPriorityRank(prevEp.format) : 0;
  const newRank = formatPriorityRank(input.format);
  const keepPrevCore = prevEp && prevRank > newRank;

  const nextEpRecord: RememberedEpisodeRecord = keepPrevCore
    ? {
        ...prevEp,
        worksCount: prevEp.worksCount + 1,
        workingIframes: mergedMirrors.length > 0 ? mergedMirrors : prevEp.workingIframes,
      }
    : {
        animeId,
        seasonNumber,
        lang: input.lang,
        episodeNumber,
        hostIndex: input.hostIndex,
        playerLabel: input.playerLabel,
        format: input.format,
        quality: input.quality,
        source: input.source || prevEp?.source,
        workingIframes: mergedMirrors.length > 0 ? mergedMirrors : prevEp?.workingIframes,
        worksCount: (prevEp?.worksCount || 0) + 1,
        lastWorkedAt: nowIso,
      };

  const prevSer = state.playersBySeries[seriesKey];
  const nextSerRecord: RememberedSeriesRecord = {
    animeId,
    seasonNumber,
    lang: input.lang,
    hostIndex: input.hostIndex,
    playerLabel: input.playerLabel,
    format: input.format,
    source: input.source || prevSer?.source,
    worksCount: (prevSer?.worksCount || 0) + 1,
    lastWorkedAt: nowIso,
  };

  let nextDownloadPlayers = state.downloadPlayersBySeries;
  if (isDownloadableFormat(input.format)) {
    const prevDl = state.downloadPlayersBySeries[seriesKey];
    const shouldReplaceDl =
      !prevDl ||
      input.format === 'MP4' ||
      (prevDl.format !== 'MP4' && isDownloadableFormat(input.format));
    if (shouldReplaceDl) {
      nextDownloadPlayers = {
        ...state.downloadPlayersBySeries,
        [seriesKey]: {
          animeId,
          seasonNumber,
          lang: input.lang,
          hostIndex: input.hostIndex,
          playerLabel: input.playerLabel,
          format: input.format,
          source: input.source || prevDl?.source,
          worksCount: (prevDl?.worksCount || 0) + 1,
          lastWorkedAt: nowIso,
        },
      };
    }
  }

  // If this player now delivers MP4/HLS/VIDEO, remove it from watchOnlyHostsByEpisode
  let nextWatchOnlyMap = state.watchOnlyHostsByEpisode;
  if (isDownloadableFormat(input.format) && state.watchOnlyHostsByEpisode?.[epKey]) {
    const filtered = state.watchOnlyHostsByEpisode[epKey].filter(
      (h) => !doesHostEntryMatch(input.playerLabel, h)
    );
    nextWatchOnlyMap = { ...state.watchOnlyHostsByEpisode };
    if (filtered.length > 0) {
      nextWatchOnlyMap[epKey] = filtered;
    } else {
      delete nextWatchOnlyMap[epKey];
    }
  }

  return {
    ...state,
    playersByEpisode: {
      ...state.playersByEpisode,
      [epKey]: nextEpRecord,
    },
    playersBySeries: {
      ...state.playersBySeries,
      [seriesKey]: nextSerRecord,
    },
    downloadPlayersBySeries: nextDownloadPlayers,
    watchOnlyHostsByEpisode: nextWatchOnlyMap,
  };
}

export function getRememberedPlayer(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1
): RememberedPlayerLookup | null {
  const epKey = makeEpisodeMemoryKey(animeId, lang, episodeNumber, seasonNumber);
  const epRec = state.playersByEpisode[epKey];
  if (epRec && !isIgnoredVideoHost(epRec.playerLabel)) {
    return {
      scope: 'episode',
      hostIndex: epRec.hostIndex,
      playerLabel: epRec.playerLabel,
      format: epRec.format,
      quality: epRec.quality,
      source: epRec.source,
      worksCount: epRec.worksCount,
      lastWorkedAt: epRec.lastWorkedAt,
    };
  }

  const seriesKey = makeSeriesMemoryKey(animeId, lang, seasonNumber);
  const serRec = state.playersBySeries[seriesKey];
  if (serRec && !isIgnoredVideoHost(serRec.playerLabel)) {
    return {
      scope: 'series',
      hostIndex: serRec.hostIndex,
      playerLabel: serRec.playerLabel,
      format: (serRec.format as RememberedPlayerLookup['format']) || 'MP4',
      source: serRec.source,
      worksCount: serRec.worksCount,
      lastWorkedAt: serRec.lastWorkedAt,
    };
  }

  return null;
}

export function getRememberedDownloadPlayer(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1
): RememberedPlayerLookup | null {
  const epKey = makeEpisodeMemoryKey(animeId, lang, episodeNumber, seasonNumber);
  const epRec = state.playersByEpisode[epKey];
  if (epRec && isDownloadableFormat(epRec.format) && !isIgnoredVideoHost(epRec.playerLabel)) {
    return {
      scope: 'episode',
      hostIndex: epRec.hostIndex,
      playerLabel: epRec.playerLabel,
      format: epRec.format,
      quality: epRec.quality,
      source: epRec.source,
      worksCount: epRec.worksCount,
      lastWorkedAt: epRec.lastWorkedAt,
    };
  }

  const seriesKey = makeSeriesMemoryKey(animeId, lang, seasonNumber);
  const dlSer = state.downloadPlayersBySeries[seriesKey];
  if (dlSer && !isIgnoredVideoHost(dlSer.playerLabel)) {
    return {
      scope: 'series',
      hostIndex: dlSer.hostIndex,
      playerLabel: dlSer.playerLabel,
      format: (dlSer.format as RememberedPlayerLookup['format']) || 'MP4',
      source: dlSer.source,
      worksCount: dlSer.worksCount,
      lastWorkedAt: dlSer.lastWorkedAt,
    };
  }

  return null;
}

export function getRememberedSeriesPlayerLabel(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  seasonNumber = 1
): string | undefined {
  const seriesKey = makeSeriesMemoryKey(animeId, lang, seasonNumber);
  return state.playersBySeries[seriesKey]?.playerLabel;
}

export function matchHostFromMemory(
  hosts: Array<{ index: number; label: string }>,
  remembered: RememberedPlayerLookup | null
): number | undefined {
  if (!remembered || hosts.length === 0) return undefined;
  const targetNorm = remembered.playerLabel.trim().toLowerCase();

  const exactLabel = hosts.find((h) => h.label.trim().toLowerCase() === targetNorm);
  if (exactLabel) return exactLabel.index;

  const targetBrand = HOST_BRAND_KEYWORDS.find((kw) => targetNorm.includes(kw));
  if (targetBrand) {
    const brandMatch = hosts.find((h) => h.label.toLowerCase().includes(targetBrand));
    if (brandMatch) return brandMatch.index;
  }

  const byIndex = hosts.find((h) => h.index === remembered.hostIndex);
  return byIndex?.index;
}

function doesHostEntryMatch(candidateLabelOrUrl: string, excludedToken: string): boolean {
  const cand = candidateLabelOrUrl.trim().toLowerCase();
  const excl = excludedToken.trim().toLowerCase();
  if (!cand || !excl) return false;
  if (cand === excl) return true;

  for (const kw of HOST_BRAND_KEYWORDS) {
    if (cand.includes(kw) && excl.includes(kw)) {
      return true;
    }
  }

  return false;
}

export function getWatchOnlyHostsForEpisode(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1
): string[] {
  const epKey = makeEpisodeMemoryKey(animeId, lang, episodeNumber, seasonNumber);
  return state.watchOnlyHostsByEpisode?.[epKey] || [];
}

export function recordWatchOnlyHostForEpisode(
  state: PlaybackMemoryState,
  input: {
    animeId: string;
    seasonNumber?: number;
    lang: LanguageMode;
    episodeNumber: number;
    playerLabel?: string;
    embedUrl?: string;
  }
): PlaybackMemoryState {
  if (!input.animeId) return state;
  const epKey = makeEpisodeMemoryKey(
    input.animeId,
    input.lang,
    input.episodeNumber,
    cleanSeasonNumber(input.seasonNumber)
  );
  const existing = state.watchOnlyHostsByEpisode?.[epKey] || [];
  const additions: string[] = [];

  if (input.playerLabel && input.playerLabel.trim()) {
    additions.push(input.playerLabel.trim());
  }
  if (input.embedUrl && isSafePublicHttpUrl(input.embedUrl)) {
    const lowUrl = input.embedUrl.toLowerCase();
    for (const kw of HOST_BRAND_KEYWORDS) {
      if (lowUrl.includes(kw)) {
        additions.push(kw);
      }
    }
  }

  if (additions.length === 0) return state;
  const merged = Array.from(new Set([...existing, ...additions])).slice(0, 12);
  if (merged.length === existing.length) return state;

  return {
    ...state,
    watchOnlyHostsByEpisode: {
      ...(state.watchOnlyHostsByEpisode || {}),
      [epKey]: merged,
    },
  };
}

export function isHostExcludedForEpisode(
  labelOrUrl: string,
  excludedList: string[]
): boolean {
  if (!labelOrUrl || excludedList.length === 0) return false;
  return excludedList.some((excl) => doesHostEntryMatch(labelOrUrl, excl));
}

export function getRememberedWorkingIframes(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1
): StoredIframeMirror[] {
  const epKey = makeEpisodeMemoryKey(animeId, lang, episodeNumber, seasonNumber);
  return state.playersByEpisode[epKey]?.workingIframes || [];
}

export function getStoredSeasonsDetailForAnime(
  state: PlaybackMemoryState,
  series: AnimeSeries
): AnimeSeasonDetail[] {
  const id = series.id.trim().toLowerCase();
  const bySeason = new Map<
    number,
    { VF: Map<number, EpisodeItem>; VOSTFR: Map<number, EpisodeItem> }
  >();

  for (const epRec of Object.values(state.playersByEpisode)) {
    if (epRec.animeId.trim().toLowerCase() !== id) continue;
    const sNum = cleanSeasonNumber(epRec.seasonNumber);
    let bucket = bySeason.get(sNum);
    if (!bucket) {
      bucket = { VF: new Map(), VOSTFR: new Map() };
      bySeason.set(sNum, bucket);
    }
    const targetMap = epRec.lang === 'VF' ? bucket.VF : bucket.VOSTFR;
    const epNum = Math.max(1, Math.floor(epRec.episodeNumber));
    if (!targetMap.has(epNum)) {
      const mirrorUrl = epRec.workingIframes?.[0]?.url || '';
      targetMap.set(epNum, {
        number: epNum,
        title: `${formatEpisodeLabel(epNum)} · ${epRec.lang}`,
        slug: `${series.slug}-s${sNum}-ep-${epNum}-${epRec.lang.toLowerCase()}`,
        sourcePath: mirrorUrl,
        durationMinutes: 24,
      });
    }
  }

  return Array.from(bySeason.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([seasonNumber, langs]) => {
      const vfList = Array.from(langs.VF.values()).sort((a, b) => a.number - b.number);
      const vostList = Array.from(langs.VOSTFR.values()).sort((a, b) => a.number - b.number);
      return {
        seasonNumber,
        label: `Saison ${seasonNumber}`,
        slug: series.slug,
        hasVf: vfList.length > 0,
        hasVostfr: vostList.length > 0,
        vfEpisodesCount: vfList.length,
        vostfrEpisodesCount: vostList.length,
        episodesByLang: {
          VF: vfList,
          VOSTFR: vostList,
        },
      };
    });
}

export function isEpisodeFinishedForBackgroundBot(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1,
  requireStoredIframes = false
): boolean {
  const epKey = makeEpisodeMemoryKey(animeId, lang, episodeNumber, seasonNumber);
  const epRec = state.playersByEpisode[epKey];
  if (!epRec) return false;
  if (!isDownloadableFormat(epRec.format)) return false;
  if (requireStoredIframes && !hasStoredIframeUrls(epRec)) return false;
  return true;
}

/**
 * Règle anti-doublon stricte : vérifie si l'épisode possède déjà au moins un flux valide
 * enregistré en base (is_working = true / URL ou iframe valide), auquel cas les robots
 * et clients doivent le sauter immédiatement sauf signalement utilisateur en attente.
 */
export function hasValidEpisodeStreamInDb(
  state: PlaybackMemoryState,
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number,
  seasonNumber = 1
): boolean {
  const epKey = makeEpisodeMemoryKey(animeId, lang, episodeNumber, seasonNumber);
  const epRec = state.playersByEpisode[epKey];
  if (!epRec || (epRec.worksCount || 0) < 1) return false;
  if (hasStoredIframeUrls(epRec)) return true;
  return (
    (epRec.format === 'MP4' || epRec.format === 'HLS' || epRec.format === 'VIDEO') &&
    Boolean(epRec.playerLabel)
  );
}

export function hasPendingBrokenReportForEpisode(
  reports: AnimeReportItem[],
  animeId: string,
  lang: LanguageMode,
  episodeNumber: number
): boolean {
  const cleanId = animeId.trim().toLowerCase();
  if (!cleanId || !Array.isArray(reports) || reports.length === 0) return false;
  return reports.some((rep) => {
    if (rep.status !== 'pending') return false;
    if ((rep.animeId || '').trim().toLowerCase() !== cleanId) return false;
    if (rep.kind === 'unavailable_anime') return true;
    if (rep.kind !== 'broken_episode') return false;
    if (rep.episodeNumber && rep.episodeNumber !== episodeNumber) return false;
    if (rep.lang && rep.lang !== lang) return false;
    return true;
  });
}

export function hasAnyPendingBrokenReportForAnime(
  reports: AnimeReportItem[],
  animeId: string
): boolean {
  const cleanId = animeId.trim().toLowerCase();
  if (!cleanId || !Array.isArray(reports) || reports.length === 0) return false;
  return reports.some(
    (rep) =>
      rep.status === 'pending' &&
      (rep.animeId || '').trim().toLowerCase() === cleanId &&
      (rep.kind === 'broken_episode' || rep.kind === 'unavailable_anime')
  );
}

export function recordAnimeAvailability(
  state: PlaybackMemoryState,
  input: RecordAvailabilityInput
): PlaybackMemoryState {
  const key = input.animeId.trim().toLowerCase();
  if (!key) return state;
  const prev = state.availability[key];

  return {
    ...state,
    availability: {
      ...state.availability,
      [key]: {
        animeId: key,
        title: input.title || prev?.title || key,
        available: input.available,
        vfEpisodesCount: input.vfEpisodesCount,
        vostfrEpisodesCount: input.vostfrEpisodesCount,
        vfPath: input.vfPath ?? prev?.vfPath,
        vostfrPath: input.vostfrPath ?? prev?.vostfrPath,
        source2VfPath: input.source2VfPath ?? prev?.source2VfPath,
        source2VostfrPath: input.source2VostfrPath ?? prev?.source2VostfrPath,
        source3VfPath: input.source3VfPath ?? prev?.source3VfPath,
        source3VostfrPath: input.source3VostfrPath ?? prev?.source3VostfrPath,
        seasonsCount: input.seasonsCount ?? prev?.seasonsCount,
        scannedEpisodesCount: input.scannedEpisodesCount ?? prev?.scannedEpisodesCount,
        scanComplete: input.scanComplete ?? prev?.scanComplete,
        checkedBy: input.checkedBy ?? prev?.checkedBy,
        sourcesFingerprint: input.sourcesFingerprint ?? prev?.sourcesFingerprint,
        reason: input.reason,
        checkedAt: input.checkedAt || new Date().toISOString(),
      },
    },
  };
}

export function getAnimeAvailability(
  state: PlaybackMemoryState,
  animeId: string,
  maxAgeMs?: number,
  nowMs = Date.now(),
  expectedSourcesFingerprint?: string
): AnimeAvailabilityRecord | null {
  const key = animeId.trim().toLowerCase();
  const rec = state.availability[key];
  if (!rec) return null;

  if (
    !rec.available &&
    expectedSourcesFingerprint &&
    rec.sourcesFingerprint &&
    rec.sourcesFingerprint !== expectedSourcesFingerprint
  ) {
    return null;
  }

  const checkedMs = Date.parse(rec.checkedAt);
  const effectiveMaxAge =
    maxAgeMs ?? (rec.available ? AVAILABLE_CACHE_TTL_MS : UNAVAILABLE_CACHE_TTL_MS);

  if (Number.isFinite(checkedMs) && nowMs - checkedMs > effectiveMaxAge) {
    return null;
  }

  return rec;
}

export function recordWorkerTaskLog(
  state: PlaybackMemoryState,
  log: WorkerTaskLog
): PlaybackMemoryState {
  const recentLogs = [log, ...(state.worker.recentLogs || [])].slice(0, 40);
  return {
    ...state,
    worker: {
      totalTasksCompleted: (state.worker.totalTasksCompleted || 0) + 1,
      lastRunAt: log.checkedAt,
      lastAnimeId: log.animeId,
      lastAnimeTitle: log.title,
      lastStatus: log.status,
      recentLogs,
    },
  };
}

export function summarizeMemoryState(state: PlaybackMemoryState) {
  const allEpRecords = Object.values(state.playersByEpisode);
  const allAvail = Object.values(state.availability);
  let downloadableEpisodesCount = 0;
  let watchOnlyEpisodesCount = 0;
  let storedIframesEpisodesCount = 0;
  let storedIframesMirrorsCount = 0;
  let episodesMissingStoredIframesCount = 0;

  for (const ep of allEpRecords) {
    if (isDownloadableFormat(ep.format)) {
      downloadableEpisodesCount++;
    } else {
      watchOnlyEpisodesCount++;
    }
    const mirrors = ep.workingIframes?.filter((m) => isStableIframeUrl(m.url)) || [];
    if (mirrors.length > 0) {
      storedIframesEpisodesCount++;
      storedIframesMirrorsCount += mirrors.length;
    } else {
      episodesMissingStoredIframesCount++;
    }
  }

  return {
    rememberedEpisodesCount: allEpRecords.length,
    rememberedSeriesCount: Object.keys(state.playersBySeries).length,
    unavailableAnimeCount: allAvail.filter((a) => !a.available).length,
    availableAnimeCount: allAvail.filter((a) => a.available).length,
    workerTasksCompleted: state.worker.totalTasksCompleted || 0,
    workerLastRunAt: state.worker.lastRunAt,
    workerLastAnimeTitle: state.worker.lastAnimeTitle,
    workerLastStatus: state.worker.lastStatus,
    totalEpisodesScanned: allEpRecords.length,
    downloadableEpisodesCount,
    watchOnlyEpisodesCount,
    storedIframesEpisodesCount,
    storedIframesMirrorsCount,
    episodesMissingStoredIframesCount,
  };
}

function collectEpisodesByAnime(state: PlaybackMemoryState) {
  const byAnime = new Map<string, RememberedEpisodeRecord[]>();
  for (const [key, rec] of Object.entries(state.playersByEpisode)) {
    const id = (rec.animeId || key.split(':')[0] || '').trim().toLowerCase();
    if (!id) continue;
    const arr = byAnime.get(id) || [];
    arr.push(rec);
    byAnime.set(id, arr);
  }
  return byAnime;
}

export function buildAnalyzedCoverageSummaries(
  state: PlaybackMemoryState,
  catalog: AnimeSeries[]
): AnalyzedAnimeCoverageSummary[] {
  const byAnime = collectEpisodesByAnime(state);
  const catalogById = new Map<string, AnimeSeries>();
  for (const s of catalog) catalogById.set(s.id.trim().toLowerCase(), s);

  const allIds = new Set<string>([
    ...byAnime.keys(),
    ...Object.keys(state.availability),
  ]);

  const summaries: AnalyzedAnimeCoverageSummary[] = [];

  for (const animeId of allIds) {
    const series = catalogById.get(animeId);
    const avail = state.availability[animeId];
    const epRecords = byAnime.get(animeId) || [];
    if (!avail && epRecords.length === 0) continue;

    const seasonNums = new Set<number>();
    if (series?.seasons && series.seasons.length > 0) {
      for (const s of series.seasons) seasonNums.add(s.seasonNumber);
    } else {
      seasonNums.add(1);
    }
    for (const ep of epRecords) {
      seasonNums.add(cleanSeasonNumber(ep.seasonNumber));
    }

    const seasons: AnalyzedSeasonCoverageSummary[] = Array.from(seasonNums)
      .sort((a, b) => a - b)
      .map((sNum) => {
        const sEntry = series?.seasons?.find((s) => s.seasonNumber === sNum);
        const sEps = epRecords.filter((e) => cleanSeasonNumber(e.seasonNumber) === sNum);
        const dlCount = sEps.filter((e) => isDownloadableFormat(e.format)).length;
        const woCount = sEps.filter((e) => !isDownloadableFormat(e.format)).length;
        const expectedSeasonTotal = sEntry
          ? (sEntry.vfEpisodesCount || 0) + (sEntry.vostfrEpisodesCount || 0)
          : sNum === 1 && avail
          ? (avail.vfEpisodesCount || 0) + (avail.vostfrEpisodesCount || 0)
          : sNum === 1 && series
          ? (series.vfEpisodesCount || 0) + (series.vostfrEpisodesCount || 0)
          : 0;
        const totalEp = Math.max(expectedSeasonTotal, sEps.length);
        return {
          seasonNumber: sNum,
          label: sEntry?.label || `Saison ${sNum}`,
          analyzedCount: sEps.length,
          downloadableCount: dlCount,
          watchOnlyCount: woCount,
          totalEpisodesCount: totalEp,
        };
      });

    const downloadableCount = epRecords.filter((e) => isDownloadableFormat(e.format)).length;
    const watchOnlyCount = epRecords.filter((e) => !isDownloadableFormat(e.format)).length;
    const analyzedCount = epRecords.length;
    const totalFromAvail = avail
      ? (avail.vfEpisodesCount || 0) + (avail.vostfrEpisodesCount || 0)
      : 0;
    const totalFromSeries = series
      ? (series.vfEpisodesCount || 0) + (series.vostfrEpisodesCount || 0)
      : 0;
    const totalFromSeasons = seasons.reduce((acc, s) => acc + s.totalEpisodesCount, 0);
    const totalEpisodesCount = Math.max(totalFromAvail, totalFromSeries, totalFromSeasons, analyzedCount);
    const pendingCount = Math.max(0, totalEpisodesCount - analyzedCount);

    let storedIframesEpisodesCount = 0;
    let storedIframesMirrorsCount = 0;
    for (const ep of epRecords) {
      const mirrors = ep.workingIframes?.filter((m) => isStableIframeUrl(m.url)) || [];
      if (mirrors.length > 0) {
        storedIframesEpisodesCount++;
        storedIframesMirrorsCount += mirrors.length;
      }
    }

    summaries.push({
      animeId,
      title: series?.title || avail?.title || animeId,
      posterUrl: series?.posterUrl,
      year: series?.year,
      available: avail ? avail.available : analyzedCount > 0,
      scanComplete: Boolean(avail?.scanComplete) && pendingCount === 0,
      seasonsCount: seasons.length,
      totalEpisodesCount,
      analyzedCount,
      downloadableCount,
      watchOnlyCount,
      pendingCount,
      storedIframesEpisodesCount,
      storedIframesMirrorsCount,
      checkedAt: avail?.checkedAt,
      seasons,
    });
  }

  return summaries.sort(
    (a, b) =>
      b.analyzedCount - a.analyzedCount ||
      (b.checkedAt || '').localeCompare(a.checkedAt || '')
  );
}

export function buildAnalyzedAnimeDetail(
  state: PlaybackMemoryState,
  series: AnimeSeries,
  seasonsDetail?: AnimeSeasonDetail[]
): AnalyzedAnimeDetailResponse {
  const animeId = series.id.trim().toLowerCase();
  const avail = state.availability[animeId];
  const epRecords = (collectEpisodesByAnime(state).get(animeId) || []).filter(
    (e) => e.animeId.trim().toLowerCase() === animeId
  );

  const bySeasonLangEp = new Map<string, RememberedEpisodeRecord>();
  const seasonNumbers = new Set<number>([1]);

  if (seasonsDetail && seasonsDetail.length > 0) {
    for (const sd of seasonsDetail) seasonNumbers.add(sd.seasonNumber);
  } else if (series.seasons && series.seasons.length > 0) {
    for (const s of series.seasons) seasonNumbers.add(s.seasonNumber);
  }
  for (const rec of epRecords) {
    const sNum = cleanSeasonNumber(rec.seasonNumber);
    seasonNumbers.add(sNum);
    bySeasonLangEp.set(`${sNum}:${rec.lang}:${rec.episodeNumber}`, rec);
  }

  let totalAnalyzed = 0;
  let totalDownloadable = 0;
  let totalWatchOnly = 0;
  let totalEpisodes = 0;

  const seasons: AnalyzedSeasonDetail[] = Array.from(seasonNumbers)
    .sort((a, b) => a - b)
    .map((sNum) => {
      const sd = seasonsDetail?.find((s) => s.seasonNumber === sNum);
      const sEntry = series.seasons?.find((s) => s.seasonNumber === sNum);

      const buildLangList = (lang: LanguageMode): AnalyzedEpisodeDetail[] => {
        const knownMaxFromSd = sd ? sd.episodesByLang[lang]?.length || 0 : 0;
        const knownMaxFromEntry = sEntry
          ? lang === 'VF'
            ? sEntry.vfEpisodesCount
            : sEntry.vostfrEpisodesCount
          : sNum === 1
          ? lang === 'VF'
            ? avail?.vfEpisodesCount ?? series.vfEpisodesCount
            : avail?.vostfrEpisodesCount ?? series.vostfrEpisodesCount
          : 0;
        const maxRecNum = epRecords
          .filter((e) => cleanSeasonNumber(e.seasonNumber) === sNum && e.lang === lang)
          .reduce((max, e) => Math.max(max, e.episodeNumber), 0);

        const count = Math.max(knownMaxFromSd, knownMaxFromEntry, maxRecNum);
        const list: AnalyzedEpisodeDetail[] = [];

        for (let ep = 1; ep <= count; ep++) {
          const rec = bySeasonLangEp.get(`${sNum}:${lang}:${ep}`);
          const watchOnlyHosts = getWatchOnlyHostsForEpisode(state, animeId, lang, ep, sNum);
          if (!rec) {
            list.push({
              episodeNumber: ep,
              status: 'pending',
              watchOnlyHosts: watchOnlyHosts.length > 0 ? watchOnlyHosts : undefined,
            });
            continue;
          }
          const isDl = isDownloadableFormat(rec.format);
          list.push({
            episodeNumber: ep,
            status: isDl ? 'downloadable' : 'watch_only',
            format: rec.format,
            quality: rec.quality,
            playerLabel: rec.playerLabel,
            source: rec.source,
            lastWorkedAt: rec.lastWorkedAt,
            watchOnlyHosts: watchOnlyHosts.length > 0 ? watchOnlyHosts : undefined,
            storedIframesCount: rec.workingIframes?.length || 0,
          });
        }
        return list;
      };

      const vfList = buildLangList('VF');
      const vostList = buildLangList('VOSTFR');
      const combined = [...vfList, ...vostList];
      const analyzedCount = combined.filter((e) => e.status !== 'pending').length;
      const downloadableCount = combined.filter((e) => e.status === 'downloadable').length;
      const watchOnlyCount = combined.filter((e) => e.status === 'watch_only').length;

      totalAnalyzed += analyzedCount;
      totalDownloadable += downloadableCount;
      totalWatchOnly += watchOnlyCount;
      totalEpisodes += combined.length;

      return {
        seasonNumber: sNum,
        label: sd?.label || sEntry?.label || `Saison ${sNum}`,
        episodesByLang: {
          VF: vfList,
          VOSTFR: vostList,
        },
        analyzedCount,
        downloadableCount,
        watchOnlyCount,
        totalEpisodesCount: combined.length,
      };
    });

  return {
    animeId,
    title: series.title,
    posterUrl: series.posterUrl,
    year: series.year,
    available: avail ? avail.available : totalAnalyzed > 0,
    scanComplete: Boolean(avail?.scanComplete) && totalAnalyzed >= totalEpisodes,
    analyzedCount: totalAnalyzed,
    downloadableCount: totalDownloadable,
    watchOnlyCount: totalWatchOnly,
    totalEpisodesCount: totalEpisodes,
    seasons,
  };
}

export function getIncompleteAnalyzedAnimeIds(
  state: PlaybackMemoryState,
  catalog: AnimeSeries[]
): string[] {
  const summaries = buildAnalyzedCoverageSummaries(state, catalog);
  return summaries
    .filter((s) => s.available && (s.pendingCount > 0 || s.watchOnlyCount > 0 || !s.scanComplete))
    .map((s) => s.animeId);
}

export function markIncompleteAnimesForRescan(
  state: PlaybackMemoryState,
  animeIds: string[]
): PlaybackMemoryState {
  if (animeIds.length === 0) return state;
  const nextAvail = { ...state.availability };
  let changed = false;
  for (const rawId of animeIds) {
    const id = rawId.trim().toLowerCase();
    if (nextAvail[id]) {
      nextAvail[id] = {
        ...nextAvail[id],
        scanComplete: false,
      };
      changed = true;
    }
  }
  return changed ? { ...state, availability: nextAvail } : state;
}

export function getAnimesMissingStoredIframesIds(
  state: PlaybackMemoryState,
  catalog: AnimeSeries[]
): string[] {
  const byAnime = collectEpisodesByAnime(state);
  const catalogIds = new Set(catalog.map((c) => c.id.trim().toLowerCase()));
  const missing: string[] = [];

  for (const [animeId, eps] of byAnime.entries()) {
    if (catalogIds.size > 0 && !catalogIds.has(animeId)) continue;
    if (eps.some((ep) => !hasStoredIframeUrls(ep))) {
      missing.push(animeId);
    }
  }

  return missing;
}

export function markAnimesMissingIframesForRescan(
  state: PlaybackMemoryState,
  animeIds: string[]
): PlaybackMemoryState {
  return markIncompleteAnimesForRescan(state, animeIds);
}
