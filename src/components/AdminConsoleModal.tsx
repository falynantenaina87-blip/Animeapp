import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Cloud,
  Database,
  ExternalLink,
  Flag,
  Globe,
  KeyRound,
  Link2,
  Megaphone,
  Plus,
  RefreshCw,
  Save,
  Search,
  Shield,
  Sparkles,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import type {
  AdSlotConfig,
  AdminEpisodeLink,
  AdminEpisodeProbeResult,
  AdminOverrideRecord,
  AdminSeasonOverride,
  AnalyzedAnimeCoverageSummary,
  AnalyzedAnimeDetailResponse,
  AnimeReportItem,
  AnimeSeries,
  BotWorkerStatus,
  LanguageMode,
  MemorySummary,
  ReportStatus,
  SiteAnnouncement,
  SourceBalanceMode,
  SourceHealthSnapshot,
  SourceKey,
  SourceRoutingConfig,
  SourceSlotEngine,
  StaffPickItem,
  StoredIframesMode,
  SupabaseStatusInfo,
} from '../types/stream';
import {
  formatAdminCatalogOptionLabel,
  formatEpisodeProbeSummary,
  parseBulkEpisodeLines,
  slugifyAnimeId,
} from '../utils/adminData';

interface AdminConsoleModalProps {
  adminToken: string | null;
  onTokenChange: (token: string | null) => void;
  onClose: () => void;
  onCatalogUpdated: () => void;
  onAdConfigUpdated: (cfg: AdSlotConfig) => void;
  onNotify: (msg: string) => void;
}

type AdminTab =
  | 'overrides'
  | 'reports'
  | 'highlights'
  | 'ads'
  | 'sources'
  | 'workers'
  | 'cloud';

interface CatalogOptionItem {
  id: string;
  title: string;
  year?: number;
  seasonsCount?: number;
  vfEpisodesCount?: number;
  vostfrEpisodesCount?: number;
  isAvailable?: boolean;
}

export function AdminConsoleModal({
  adminToken,
  onTokenChange,
  onClose,
  onCatalogUpdated,
  onAdConfigUpdated,
  onNotify,
}: AdminConsoleModalProps) {
  const [authStatus, setAuthStatus] = useState<{
    loading: boolean;
    claimed: boolean;
    hasEnvPasscode: boolean;
  }>({ loading: true, claimed: true, hasEnvPasscode: false });
  const [passcodeInput, setPasscodeInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>('overrides');

  // Overrides & Catalogue state
  const [catalogOptions, setCatalogOptions] = useState<CatalogOptionItem[]>([]);
  const [overrides, setOverrides] = useState<AdminOverrideRecord[]>([]);
  const [selectedAnimeId, setSelectedAnimeId] = useState('');
  const [overrideTitle, setOverrideTitle] = useState('');
  const [overrideYear, setOverrideYear] = useState('2024');
  const [overrideGenres, setOverrideGenres] = useState('Action, Animation');
  const [overrideSynopsis, setOverrideSynopsis] = useState('');
  const [overridePoster, setOverridePoster] = useState('');
  const [isCustomSeries, setIsCustomSeries] = useState(false);
  const [s1VfPath, setS1VfPath] = useState('');
  const [s1VostfrPath, setS1VostfrPath] = useState('');
  const [s2VfPath, setS2VfPath] = useState('');
  const [s2VostfrPath, setS2VostfrPath] = useState('');
  const [bulkLang, setBulkLang] = useState<LanguageMode>('VF');
  const [bulkSeason, setBulkSeason] = useState('1');
  const [bulkText, setBulkText] = useState('');
  const [vfEpisodes, setVfEpisodes] = useState<AdminEpisodeLink[]>([]);
  const [vostfrEpisodes, setVostfrEpisodes] = useState<AdminEpisodeLink[]>([]);
  const [manualSeasons, setManualSeasons] = useState<AdminSeasonOverride[]>([]);
  const [probeUrl, setProbeUrl] = useState('');
  const [probeResult, setProbeResult] = useState<AdminEpisodeProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [savingOverride, setSavingOverride] = useState(false);

  // Reports
  const [reports, setReports] = useState<AnimeReportItem[]>([]);

  // Highlights (Announcements + Staff Picks)
  const [announcements, setAnnouncements] = useState<SiteAnnouncement[]>([]);
  const [newAnnouncementMsg, setNewAnnouncementMsg] = useState('');
  const [newAnnouncementVariant, setNewAnnouncementVariant] =
    useState<'release' | 'info' | 'warning'>('release');
  const [newAnnouncementAnimeId, setNewAnnouncementAnimeId] = useState('');
  const [staffPicksTitle, setStaffPicksTitle] = useState('Suggestions de la semaine');
  const [staffPicks, setStaffPicks] = useState<StaffPickItem[]>([]);
  const [newPickAnimeId, setNewPickAnimeId] = useState('');
  const [newPickNote, setNewPickNote] = useState('');

  // Ads
  const [adEnabled, setAdEnabled] = useState(true);
  const [adDuration, setAdDuration] = useState(15);
  const [adSponsorName, setAdSponsorName] = useState('Partenaire Cinéma · Sponsor');
  const [adHeadline, setAdHeadline] = useState('');
  const [adCtaLabel, setAdCtaLabel] = useState('');
  const [adTargetUrl, setAdTargetUrl] = useState('');

  // Sources
  const [sourceConfig, setSourceConfig] = useState<SourceRoutingConfig | null>(null);
  const [sourceHealth, setSourceHealth] = useState<SourceHealthSnapshot | null>(null);
  const [testingSources, setTestingSources] = useState(false);

  // Workers & Coverage
  const [memorySummary, setMemorySummary] = useState<MemorySummary | null>(null);
  const [coverageList, setCoverageList] = useState<AnalyzedAnimeCoverageSummary[]>([]);
  const [coverageSearch, setCoverageSearch] = useState('');
  const [coverageDetail, setCoverageDetail] = useState<AnalyzedAnimeDetailResponse | null>(null);

  // Cloud (PostgreSQL / Supabase)
  const [cloudStatus, setCloudStatus] = useState<SupabaseStatusInfo | null>(null);
  const [sbUrlInput, setSbUrlInput] = useState('');
  const [sbKeyInput, setSbKeyInput] = useState('');
  const [syncingCloud, setSyncingCloud] = useState(false);

  const authHeaders = useCallback(
    (extra?: Record<string, string>): Record<string, string> => ({
      ...(adminToken ? { Authorization: `Bearer ${adminToken}` } : {}),
      ...extra,
    }),
    [adminToken]
  );

  const loadAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/status', { headers: authHeaders() });
      if (res.ok) {
        const data = (await res.json()) as {
          authenticated?: boolean;
          claimed?: boolean;
          hasEnvPasscode?: boolean;
        };
        setAuthStatus({
          loading: false,
          claimed: Boolean(data.claimed),
          hasEnvPasscode: Boolean(data.hasEnvPasscode),
        });
        if (adminToken && data.authenticated === false) {
          onTokenChange(null);
        }
      } else {
        setAuthStatus((prev) => ({ ...prev, loading: false }));
      }
    } catch {
      setAuthStatus((prev) => ({ ...prev, loading: false }));
    }
  }, [adminToken, authHeaders, onTokenChange]);

  const loadAllAdminData = useCallback(async () => {
    if (!adminToken) return;
    const headers = authHeaders();
    try {
      const [
        optsRes,
        ovRes,
        repRes,
        annRes,
        adRes,
        srcRes,
        healthRes,
        memRes,
        covRes,
        cloudRes,
      ] = await Promise.all([
        fetch('/api/admin/catalog-options', { headers }),
        fetch('/api/admin/overrides', { headers }),
        fetch('/api/admin/reports', { headers }),
        fetch('/api/admin/announcements', { headers }),
        fetch('/api/ads/config'),
        fetch('/api/admin/sources', { headers }),
        fetch('/api/admin/sources/health', { headers }),
        fetch('/api/memory'),
        fetch('/api/admin/coverage', { headers }),
        fetch('/api/admin/supabase/status', { headers }),
      ]);

      if (optsRes.status === 401) {
        onTokenChange(null);
        return;
      }

      if (optsRes.ok) {
        const d = (await optsRes.json()) as { items?: CatalogOptionItem[] };
        setCatalogOptions(d.items || []);
      }
      if (ovRes.ok) {
        const d = (await ovRes.json()) as { items?: AdminOverrideRecord[] };
        setOverrides(d.items || []);
      }
      if (repRes.ok) {
        const d = (await repRes.json()) as { items?: AnimeReportItem[] };
        setReports(d.items || []);
      }
      if (annRes.ok) {
        const d = (await annRes.json()) as {
          items?: SiteAnnouncement[];
          staffPicks?: { title: string; items: StaffPickItem[] };
        };
        setAnnouncements(d.items || []);
        if (d.staffPicks) {
          setStaffPicksTitle(d.staffPicks.title || 'Suggestions de la semaine');
          setStaffPicks(d.staffPicks.items || []);
        }
      }
      if (adRes.ok) {
        const cfg = (await adRes.json()) as AdSlotConfig;
        setAdEnabled(cfg.enabled !== false);
        setAdDuration(cfg.durationSeconds ?? 15);
        setAdSponsorName(cfg.sponsorName || '');
        setAdHeadline(cfg.headline || '');
        setAdCtaLabel(cfg.ctaLabel || '');
        setAdTargetUrl(cfg.targetUrl || '');
      }
      if (srcRes.ok) {
        setSourceConfig((await srcRes.json()) as SourceRoutingConfig);
      }
      if (healthRes.ok) {
        setSourceHealth((await healthRes.json()) as SourceHealthSnapshot);
      }
      if (memRes.ok) {
        const d = (await memRes.json()) as { summary?: MemorySummary };
        if (d.summary) setMemorySummary(d.summary);
      }
      if (covRes.ok) {
        const d = (await covRes.json()) as { items?: AnalyzedAnimeCoverageSummary[] };
        setCoverageList(d.items || []);
      }
      if (cloudRes.ok) {
        const st = (await cloudRes.json()) as SupabaseStatusInfo;
        setCloudStatus(st);
        if (st.url) setSbUrlInput(st.url);
      }
    } catch {
      // ignore transient refresh failure
    }
  }, [adminToken, authHeaders, onTokenChange]);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  useEffect(() => {
    if (adminToken) {
      void loadAllAdminData();
    }
  }, [adminToken, loadAllAdminData]);

  useEffect(() => {
    if (!adminToken || activeTab !== 'workers') return;
    const timer = window.setInterval(() => {
      fetch('/api/memory')
        .then((r) => (r.ok ? (r.json() as Promise<{ summary?: MemorySummary }>) : null))
        .then((d) => {
          if (d?.summary) setMemorySummary(d.summary);
        })
        .catch(() => {});
    }, 5000);
    return () => window.clearInterval(timer);
  }, [adminToken, activeTab]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function populateOverrideEditor(animeId: string) {
    setSelectedAnimeId(animeId);
    const existing = overrides.find((o) => o.animeId.toLowerCase() === animeId.toLowerCase());
    if (existing) {
      setOverrideTitle(existing.title);
      setOverrideYear(String(existing.year || 2024));
      setOverrideGenres((existing.genres || []).join(', '));
      setOverrideSynopsis(existing.synopsis || '');
      setOverridePoster(existing.posterUrl || '');
      setIsCustomSeries(Boolean(existing.isCustomSeries));
      setS1VfPath(existing.source1VfPath || '');
      setS1VostfrPath(existing.source1VostfrPath || '');
      setS2VfPath(existing.source2VfPath || '');
      setS2VostfrPath(existing.source2VostfrPath || '');
      setVfEpisodes(existing.vfEpisodes || []);
      setVostfrEpisodes(existing.vostfrEpisodes || []);
      setManualSeasons(existing.manualSeasons || []);
      return;
    }

    const opt = catalogOptions.find((o) => o.id.toLowerCase() === animeId.toLowerCase());
    if (opt) {
      setOverrideTitle(opt.title);
      setOverrideYear(String(opt.year || 2024));
      setOverrideGenres('Animation, Action');
      setOverrideSynopsis('');
      setOverridePoster('');
      setIsCustomSeries(false);
    } else {
      setOverrideTitle('');
      setOverrideYear('2024');
      setOverrideGenres('Action, Animation');
      setOverrideSynopsis('');
      setOverridePoster('');
      setIsCustomSeries(true);
    }
    setS1VfPath('');
    setS1VostfrPath('');
    setS2VfPath('');
    setS2VostfrPath('');
    setVfEpisodes([]);
    setVostfrEpisodes([]);
    setManualSeasons([]);
  }

  async function handleAuthSubmit(e: FormEvent) {
    e.preventDefault();
    if (!passcodeInput.trim()) return;
    setAuthSubmitting(true);
    setAuthError(null);
    const endpoint =
      !authStatus.claimed && !authStatus.hasEnvPasscode
        ? '/api/admin/claim'
        : '/api/admin/login';
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: passcodeInput.trim() }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        token?: string;
        error?: string;
      };
      if (!res.ok || !payload.token) {
        setAuthError(payload.error || 'Code administrateur invalide.');
        return;
      }
      onTokenChange(payload.token);
      setPasscodeInput('');
      onNotify('Session administrateur ouverte.');
    } catch {
      setAuthError('Erreur réseau lors de la connexion.');
    } finally {
      setAuthSubmitting(false);
    }
  }

  function handleApplyBulkLinks() {
    if (!bulkText.trim()) return;
    const defaultSeason = Number.parseInt(bulkSeason, 10) || 1;
    const parsed = parseBulkEpisodeLines(bulkText, defaultSeason);
    if (parsed.length === 0) {
      onNotify('Aucun lien HTTP valide détecté dans le bloc.');
      return;
    }
    if (bulkLang === 'VF') {
      const byKey = new Map(
        vfEpisodes.map((ep) => [`${ep.seasonNumber || 1}:${ep.episodeNumber}`, ep])
      );
      parsed.forEach((ep) => byKey.set(`${ep.seasonNumber || 1}:${ep.episodeNumber}`, ep));
      setVfEpisodes(
        Array.from(byKey.values()).sort(
          (a, b) => (a.seasonNumber || 1) - (b.seasonNumber || 1) || a.episodeNumber - b.episodeNumber
        )
      );
    } else {
      const byKey = new Map(
        vostfrEpisodes.map((ep) => [`${ep.seasonNumber || 1}:${ep.episodeNumber}`, ep])
      );
      parsed.forEach((ep) => byKey.set(`${ep.seasonNumber || 1}:${ep.episodeNumber}`, ep));
      setVostfrEpisodes(
        Array.from(byKey.values()).sort(
          (a, b) => (a.seasonNumber || 1) - (b.seasonNumber || 1) || a.episodeNumber - b.episodeNumber
        )
      );
    }
    setBulkText('');
    onNotify(`${parsed.length} lien(s) ${bulkLang} ajouté(s) au brouillon.`);
  }

  async function handleProbeLink() {
    if (!probeUrl.trim()) return;
    setProbing(true);
    setProbeResult(null);
    try {
      const res = await fetch('/api/admin/probe-link', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ url: probeUrl.trim() }),
      });
      const data = (await res.json()) as AdminEpisodeProbeResult;
      setProbeResult(data);
    } catch {
      onNotify('Erreur lors de l’analyse du lien.');
    } finally {
      setProbing(false);
    }
  }

  async function handleSaveOverride(e: FormEvent) {
    e.preventDefault();
    const cleanTitle = overrideTitle.trim();
    const idToSave = (selectedAnimeId || slugifyAnimeId(cleanTitle)).trim().toLowerCase();
    if (!cleanTitle || !idToSave) {
      onNotify('Titre et identifiant requis.');
      return;
    }
    setSavingOverride(true);
    try {
      const genres = overrideGenres
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean);
      const res = await fetch('/api/admin/overrides', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          animeId: idToSave,
          title: cleanTitle,
          year: Number.parseInt(overrideYear, 10) || undefined,
          genres,
          synopsis: overrideSynopsis.trim() || undefined,
          posterUrl: overridePoster.trim() || undefined,
          isCustomSeries,
          source1VfPath: s1VfPath.trim() || undefined,
          source1VostfrPath: s1VostfrPath.trim() || undefined,
          source2VfPath: s2VfPath.trim() || undefined,
          source2VostfrPath: s2VostfrPath.trim() || undefined,
          manualSeasons,
          vfEpisodes,
          vostfrEpisodes,
        }),
      });
      if (!res.ok) {
        onNotify('Impossible d’enregistrer la fiche.');
        return;
      }
      onNotify(`Fiche « ${cleanTitle} » enregistrée.`);
      onCatalogUpdated();
      await loadAllAdminData();
    } finally {
      setSavingOverride(false);
    }
  }

  async function handleDeleteOverride(animeId: string) {
    const res = await fetch(`/api/admin/overrides/${encodeURIComponent(animeId)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (res.ok) {
      onNotify('Override supprimé.');
      onCatalogUpdated();
      await loadAllAdminData();
    }
  }

  async function handleUpdateReport(id: string, status: ReportStatus) {
    const res = await fetch(`/api/admin/reports/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      await loadAllAdminData();
    }
  }

  async function handleDeleteReport(id: string) {
    const res = await fetch(`/api/admin/reports/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (res.ok) {
      await loadAllAdminData();
    }
  }

  async function handleCreateAnnouncement(e: FormEvent) {
    e.preventDefault();
    if (!newAnnouncementMsg.trim()) return;
    const matchedOpt = catalogOptions.find((o) => o.id === newAnnouncementAnimeId);
    const res = await fetch('/api/admin/announcements', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: `ann-${Date.now()}`,
        message: newAnnouncementMsg.trim(),
        variant: newAnnouncementVariant,
        animeId: matchedOpt?.id || undefined,
        animeTitle: matchedOpt?.title || undefined,
        active: true,
      }),
    });
    if (res.ok) {
      setNewAnnouncementMsg('');
      setNewAnnouncementAnimeId('');
      onCatalogUpdated();
      await loadAllAdminData();
      onNotify('Annonce publiée.');
    }
  }

  async function handleDeleteAnnouncement(id: string) {
    const res = await fetch(`/api/admin/announcements/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (res.ok) {
      onCatalogUpdated();
      await loadAllAdminData();
    }
  }

  async function handleSaveStaffPicks(nextItems: StaffPickItem[], nextTitle = staffPicksTitle) {
    const res = await fetch('/api/admin/staff-picks', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title: nextTitle, items: nextItems }),
    });
    if (res.ok) {
      onCatalogUpdated();
      await loadAllAdminData();
      onNotify('Suggestions enregistrées.');
    }
  }

  async function handleSaveAds(e: FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/admin/ads', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        enabled: adEnabled,
        durationSeconds: adDuration,
        sponsorName: adSponsorName.trim(),
        headline: adHeadline.trim(),
        ctaLabel: adCtaLabel.trim(),
        targetUrl: adTargetUrl.trim(),
      }),
    });
    if (res.ok) {
      const updated = (await res.json()) as AdSlotConfig;
      onAdConfigUpdated(updated);
      onNotify('Configuration publicitaire mise à jour.');
    }
  }

  async function handleSaveSources(e: FormEvent) {
    e.preventDefault();
    if (!sourceConfig) return;
    const res = await fetch('/api/admin/sources', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(sourceConfig),
    });
    if (res.ok) {
      setSourceConfig((await res.json()) as SourceRoutingConfig);
      onNotify('Configuration des sources enregistrée.');
    }
  }

  async function handleTestSources() {
    setTestingSources(true);
    try {
      const res = await fetch('/api/admin/sources/test', {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.ok) {
        setSourceHealth((await res.json()) as SourceHealthSnapshot);
        onNotify('Diagnostic des sources terminé.');
      }
    } finally {
      setTestingSources(false);
    }
  }

  async function handleWorkerAction(
    endpoint: string,
    successMsg: string
  ) {
    const res = await fetch(endpoint, { method: 'POST', headers: authHeaders() });
    if (res.ok) {
      onNotify(successMsg);
      await loadAllAdminData();
    }
  }

  async function handleOpenCoverageDetail(animeId: string) {
    const res = await fetch(`/api/admin/coverage/${encodeURIComponent(animeId)}`, {
      headers: authHeaders(),
    });
    if (res.ok) {
      setCoverageDetail((await res.json()) as AnalyzedAnimeDetailResponse);
    }
  }

  async function handleSaveSupabaseConfig(e: FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/admin/supabase/config', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ url: sbUrlInput.trim(), key: sbKeyInput.trim() }),
    });
    if (res.ok) {
      setSbKeyInput('');
      onNotify('Configuration Supabase enregistrée.');
      await loadAllAdminData();
    }
  }

  async function handleSyncCloud() {
    setSyncingCloud(true);
    try {
      const res = await fetch('/api/admin/supabase/sync', {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        status?: SupabaseStatusInfo;
      };
      if (data.status) setCloudStatus(data.status);
      onNotify(data.message || 'Synchronisation terminée.');
    } finally {
      setSyncingCloud(false);
    }
  }

  const filteredCoverage = useMemo(() => {
    const q = coverageSearch.trim().toLowerCase();
    if (!q) return coverageList.slice(0, 60);
    return coverageList
      .filter((c) => c.title.toLowerCase().includes(q) || c.animeId.toLowerCase().includes(q))
      .slice(0, 60);
  }, [coverageList, coverageSearch]);

  const pendingReportsCount = reports.filter((r) => r.status === 'pending').length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-console-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 backdrop-blur-md sm:p-5"
    >
      <div className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-white/[0.1] bg-zinc-900/95 text-[#F4F5F7] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.08] bg-[#09090b] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Shield className="h-5 w-5 text-[#FB923C]" aria-hidden="true" />
            <div>
              <h2 id="admin-console-title" className="font-display text-base font-extrabold text-white">
                Console d’administration Anime App
              </h2>
              <p className="text-[11px] text-zinc-400">
                Gestion du catalogue, sources vidéo, robots d’indexation et publicité
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {adminToken && (
              <button
                type="button"
                onClick={() => onTokenChange(null)}
                className="rounded-lg border border-white/10 bg-[#191F2E] px-3 py-1.5 text-xs font-semibold text-[#D1D5DB] hover:border-[#F97316]"
              >
                Déconnexion
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer la console d’administration"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#191F2E] text-[#F4F5F7] hover:border-[#F97316]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Auth Gate */}
        {!adminToken ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <form
              onSubmit={handleAuthSubmit}
              className="w-full max-w-md space-y-4 rounded-2xl border border-white/[0.08] bg-[#0B0D12] p-6"
            >
              <div className="flex items-center gap-2.5">
                <KeyRound className="h-5 w-5 text-[#FB923C]" aria-hidden="true" />
                <h3 className="font-display text-lg font-bold">
                  {!authStatus.loading && !authStatus.claimed && !authStatus.hasEnvPasscode
                    ? 'Initialiser le code administrateur'
                    : 'Accès administrateur'}
                </h3>
              </div>
              <p className="text-xs leading-relaxed text-[#9CA3AF]">
                {!authStatus.loading && !authStatus.claimed && !authStatus.hasEnvPasscode
                  ? 'Aucun code administrateur défini : choisissez un mot de passe pour verrouiller cette console.'
                  : 'Saisissez votre code administrateur pour gérer le catalogue et les sources.'}
              </p>
              <div>
                <label htmlFor="admin-passcode" className="block text-xs font-semibold text-[#D1D5DB]">
                  Code secret
                </label>
                <input
                  id="admin-passcode"
                  type="password"
                  autoFocus
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="••••••••"
                  className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#131722] px-3.5 text-sm text-white focus:border-[#F97316] focus:outline-none"
                />
              </div>
              {authError && <p className="text-xs font-medium text-[#FCA5A5]">{authError}</p>}
              <button
                type="submit"
                disabled={authSubmitting}
                className="w-full min-h-[42px] rounded-lg bg-[#F97316] px-4 py-2 text-sm font-bold text-[#0B0D12] hover:bg-[#FB923C] disabled:opacity-50"
              >
                {authSubmitting
                  ? 'Vérification…'
                  : !authStatus.claimed && !authStatus.hasEnvPasscode
                  ? 'Définir le code et entrer'
                  : 'Se connecter'}
              </button>
            </form>
          </div>
        ) : (
          <div className="flex flex-1 flex-col overflow-hidden">
            {/* Tabs */}
            <nav
              aria-label="Sections d'administration"
              className="flex flex-wrap gap-1.5 border-b border-white/[0.08] bg-[#0B0D12]/80 px-5 py-2.5"
            >
              {(
                [
                  { id: 'overrides', label: 'Catalogue & Épisodes', icon: Tv },
                  {
                    id: 'reports',
                    label: `Signalements${pendingReportsCount > 0 ? ` (${pendingReportsCount})` : ''}`,
                    icon: Flag,
                  },
                  { id: 'highlights', label: 'Annonces & Suggestions', icon: Megaphone },
                  { id: 'ads', label: 'Publicité', icon: Sparkles },
                  { id: 'sources', label: 'Sources & Routage', icon: Globe },
                  { id: 'workers', label: 'Robots & Couverture', icon: Bot },
                  { id: 'cloud', label: 'Cloud Sync', icon: Cloud },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTab(t.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                      active
                        ? 'bg-[#F97316] text-[#0B0D12]'
                        : 'border border-white/[0.08] bg-[#131722] text-[#D1D5DB] hover:border-[#F97316]/60'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </nav>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {/* TAB 1: OVERRIDES */}
              {activeTab === 'overrides' && (
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                  <form
                    onSubmit={handleSaveOverride}
                    className="space-y-4 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4 lg:col-span-7"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-display text-sm font-bold text-[#F4F5F7]">
                        Éditer ou ajouter une série
                      </h3>
                      <select
                        aria-label="Choisir une série existante"
                        value={selectedAnimeId}
                        onChange={(e) => populateOverrideEditor(e.target.value)}
                        className="h-9 max-w-xs rounded-lg border border-white/10 bg-[#131722] px-2.5 text-xs text-white"
                      >
                        <option value="">+ Nouvelle série personnalisée</option>
                        {catalogOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {formatAdminCatalogOptionLabel(opt)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-semibold text-[#9CA3AF]">
                          Titre de la série
                        </label>
                        <input
                          type="text"
                          required
                          value={overrideTitle}
                          onChange={(e) => setOverrideTitle(e.target.value)}
                          placeholder="Ex. Solo Leveling"
                          className="mt-1 h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#9CA3AF]">
                          Année
                        </label>
                        <input
                          type="number"
                          value={overrideYear}
                          onChange={(e) => setOverrideYear(e.target.value)}
                          className="mt-1 h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-[11px] font-semibold text-[#9CA3AF]">
                          Genres (séparés par virgule)
                        </label>
                        <input
                          type="text"
                          value={overrideGenres}
                          onChange={(e) => setOverrideGenres(e.target.value)}
                          className="mt-1 h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#9CA3AF]">
                          Affiche (URL ou /src/assets/...)
                        </label>
                        <input
                          type="text"
                          value={overridePoster}
                          onChange={(e) => setOverridePoster(e.target.value)}
                          placeholder="https://..."
                          className="mt-1 h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        value={s1VfPath}
                        onChange={(e) => setS1VfPath(e.target.value)}
                        placeholder="Chemin Source 1 VF (ex: /anime/naruto-vf/)"
                        className="h-9 rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                      <input
                        type="text"
                        value={s1VostfrPath}
                        onChange={(e) => setS1VostfrPath(e.target.value)}
                        placeholder="Chemin Source 1 VOSTFR"
                        className="h-9 rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                      <input
                        type="text"
                        value={s2VfPath}
                        onChange={(e) => setS2VfPath(e.target.value)}
                        placeholder="Chemin Source 2 VF"
                        className="h-9 rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                      <input
                        type="text"
                        value={s2VostfrPath}
                        onChange={(e) => setS2VostfrPath(e.target.value)}
                        placeholder="Chemin Source 2 VOSTFR"
                        className="h-9 rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                    </div>

                    {/* Bulk Episode Links */}
                    <div className="space-y-2 rounded-lg border border-white/[0.08] bg-[#131722] p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[#F4F5F7]">
                          Ajout rapide de liens épisodes ({vfEpisodes.length} VF · {vostfrEpisodes.length} VOSTFR)
                        </span>
                        <div className="flex items-center gap-2">
                          <select
                            aria-label="Langue d'import"
                            value={bulkLang}
                            onChange={(e) => setBulkLang(e.target.value as LanguageMode)}
                            className="h-8 rounded-md border border-white/10 bg-[#0B0D12] px-2 text-xs text-white"
                          >
                            <option value="VF">VF</option>
                            <option value="VOSTFR">VOSTFR</option>
                          </select>
                          <input
                            type="number"
                            min={1}
                            max={20}
                            value={bulkSeason}
                            onChange={(e) => setBulkSeason(e.target.value)}
                            aria-label="Saison"
                            className="h-8 w-16 rounded-md border border-white/10 bg-[#0B0D12] px-2 text-xs text-white"
                          />
                        </div>
                      </div>
                      <textarea
                        rows={3}
                        value={bulkText}
                        onChange={(e) => setBulkText(e.target.value)}
                        placeholder={'1 | https://cdn.exemple.com/ep1.mp4\nS2E1 | https://cdn.exemple.com/s2-ep1.mp4'}
                        className="w-full rounded-lg border border-white/10 bg-[#0B0D12] p-2.5 text-xs text-white"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={handleApplyBulkLinks}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#F97316]/50 bg-[#191F2E] px-3 py-1.5 text-xs font-semibold text-[#FB923C]"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Ajouter ces liens</span>
                        </button>
                        <label className="flex items-center gap-1.5 text-xs text-[#9CA3AF]">
                          <input
                            type="checkbox"
                            checked={isCustomSeries}
                            onChange={(e) => setIsCustomSeries(e.target.checked)}
                          />
                          <span>Série personnalisée</span>
                        </label>
                      </div>
                    </div>

                    {/* Probe URL */}
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="url"
                        value={probeUrl}
                        onChange={(e) => setProbeUrl(e.target.value)}
                        placeholder="Tester un lien MP4/HLS/page épisode…"
                        className="h-9 flex-1 rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                      <button
                        type="button"
                        disabled={probing}
                        onClick={handleProbeLink}
                        className="h-9 rounded-lg border border-white/15 bg-[#191F2E] px-3 text-xs font-semibold text-white hover:border-[#F97316]"
                      >
                        {probing ? 'Test…' : 'Tester le lien'}
                      </button>
                    </div>
                    {probeResult && (
                      <p className="text-xs text-[#FB923C]">
                        {formatEpisodeProbeSummary(probeResult)}
                      </p>
                    )}

                    <button
                      type="submit"
                      disabled={savingOverride}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#F97316] px-4 py-2 text-xs font-bold text-[#0B0D12] hover:bg-[#FB923C]"
                    >
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{savingOverride ? 'Enregistrement…' : 'Enregistrer la fiche'}</span>
                    </button>
                  </form>

                  <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4 lg:col-span-5">
                    <h3 className="font-display text-sm font-bold text-[#F4F5F7]">
                      Fiches modifiées ({overrides.length})
                    </h3>
                    {overrides.length === 0 ? (
                      <p className="text-xs text-[#9CA3AF]">Aucune fiche modifiée pour le moment.</p>
                    ) : (
                      <ul className="space-y-2 max-h-[420px] overflow-y-auto">
                        {overrides.map((ov) => (
                          <li
                            key={ov.animeId}
                            className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#131722] p-3 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="truncate font-bold text-white">{ov.title}</p>
                              <p className="text-[11px] text-[#9CA3AF]">
                                {ov.vfEpisodes.length} VF · {ov.vostfrEpisodes.length} VOSTFR
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => populateOverrideEditor(ov.animeId)}
                                className="rounded-md border border-white/10 px-2.5 py-1 text-[11px] font-semibold text-[#D1D5DB] hover:border-[#F97316]"
                              >
                                Éditer
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteOverride(ov.animeId)}
                                aria-label={`Supprimer ${ov.title}`}
                                className="rounded-md border border-white/10 p-1.5 text-[#FCA5A5] hover:border-[#FCA5A5]"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 2: REPORTS */}
              {activeTab === 'reports' && (
                <div className="space-y-3">
                  <h3 className="font-display text-sm font-bold">
                    Demandes et signalements ({reports.length})
                  </h3>
                  {reports.length === 0 ? (
                    <p className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-6 text-center text-xs text-[#9CA3AF]">
                      Aucun signalement reçu pour le moment.
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {reports.map((rep) => (
                        <li
                          key={rep.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4 text-xs"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-white">{rep.title}</span>
                              <span className="rounded bg-[#191F2E] px-2 py-0.5 text-[10px] font-semibold text-[#FB923C]">
                                ×{rep.count} · {rep.kind}
                              </span>
                              <span className="text-[11px] text-[#9CA3AF]">{rep.status}</span>
                            </div>
                            {rep.note && <p className="text-[#D1D5DB]">{rep.note}</p>}
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleUpdateReport(rep.id, 'resolved')}
                              className="rounded-lg border border-white/10 bg-[#131722] px-3 py-1.5 text-[11px] font-semibold text-[#4ADE80]"
                            >
                              Résolu
                            </button>
                            <button
                              type="button"
                              onClick={() => handleUpdateReport(rep.id, 'dismissed')}
                              className="rounded-lg border border-white/10 bg-[#131722] px-3 py-1.5 text-[11px] font-semibold text-[#9CA3AF]"
                            >
                              Ignorer
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteReport(rep.id)}
                              className="rounded-lg border border-white/10 bg-[#131722] p-1.5 text-[#FCA5A5]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* TAB 3: HIGHLIGHTS */}
              {activeTab === 'highlights' && (
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                  <div className="space-y-4 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4">
                    <h3 className="font-display text-sm font-bold">Annonces du site</h3>
                    <form onSubmit={handleCreateAnnouncement} className="space-y-3">
                      <textarea
                        rows={2}
                        value={newAnnouncementMsg}
                        onChange={(e) => setNewAnnouncementMsg(e.target.value)}
                        placeholder="Message affiché en haut du site…"
                        className="w-full rounded-lg border border-white/10 bg-[#131722] p-2.5 text-xs text-white"
                      />
                      <div className="flex flex-wrap gap-2">
                        <select
                          aria-label="Style d'annonce"
                          value={newAnnouncementVariant}
                          onChange={(e) =>
                            setNewAnnouncementVariant(
                              e.target.value as 'release' | 'info' | 'warning'
                            )
                          }
                          className="h-9 rounded-lg border border-white/10 bg-[#131722] px-2.5 text-xs text-white"
                        >
                          <option value="release">Sortie / Nouveauté</option>
                          <option value="info">Information</option>
                          <option value="warning">Alerte</option>
                        </select>
                        <select
                          aria-label="Animé lié"
                          value={newAnnouncementAnimeId}
                          onChange={(e) => setNewAnnouncementAnimeId(e.target.value)}
                          className="h-9 flex-1 rounded-lg border border-white/10 bg-[#131722] px-2.5 text-xs text-white"
                        >
                          <option value="">Aucun animé lié</option>
                          {catalogOptions.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.title}
                            </option>
                          ))}
                        </select>
                        <button
                          type="submit"
                          className="rounded-lg bg-[#F97316] px-4 py-1.5 text-xs font-bold text-[#0B0D12]"
                        >
                          Publier
                        </button>
                      </div>
                    </form>
                    <ul className="space-y-2">
                      {announcements.map((a) => (
                        <li
                          key={a.id}
                          className="flex items-start justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#131722] p-3 text-xs"
                        >
                          <p className="text-[#D1D5DB]">{a.message}</p>
                          <button
                            type="button"
                            onClick={() => handleDeleteAnnouncement(a.id)}
                            className="text-[#FCA5A5]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-4 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4">
                    <h3 className="font-display text-sm font-bold">Suggestions de la semaine</h3>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={staffPicksTitle}
                        onChange={(e) => setStaffPicksTitle(e.target.value)}
                        className="h-9 flex-1 rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveStaffPicks(staffPicks, staffPicksTitle)}
                        className="rounded-lg border border-white/15 bg-[#191F2E] px-3 text-xs font-bold text-white"
                      >
                        Renommer
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <select
                        aria-label="Choisir une série à suggérer"
                        value={newPickAnimeId}
                        onChange={(e) => setNewPickAnimeId(e.target.value)}
                        className="h-9 flex-1 rounded-lg border border-white/10 bg-[#131722] px-2.5 text-xs text-white"
                      >
                        <option value="">Choisir une série…</option>
                        {catalogOptions.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.title}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={newPickNote}
                        onChange={(e) => setNewPickNote(e.target.value)}
                        placeholder="Note courte (optionnel)"
                        className="h-9 flex-1 rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const opt = catalogOptions.find((o) => o.id === newPickAnimeId);
                          if (!opt) return;
                          const next: StaffPickItem[] = [
                            ...staffPicks.filter((p) => p.animeId !== opt.id),
                            {
                              animeId: opt.id,
                              title: opt.title,
                              note: newPickNote.trim() || undefined,
                              order: staffPicks.length,
                              addedAt: new Date().toISOString(),
                            },
                          ];
                          setNewPickAnimeId('');
                          setNewPickNote('');
                          void handleSaveStaffPicks(next);
                        }}
                        className="rounded-lg bg-[#F97316] px-3 text-xs font-bold text-[#0B0D12]"
                      >
                        Ajouter
                      </button>
                    </div>
                    <ul className="space-y-2">
                      {staffPicks.map((p) => (
                        <li
                          key={p.animeId}
                          className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#131722] p-3 text-xs"
                        >
                          <div>
                            <span className="font-bold text-white">{p.title}</span>
                            {p.note && <span className="ml-2 text-[#9CA3AF]">· {p.note}</span>}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              void handleSaveStaffPicks(
                                staffPicks.filter((item) => item.animeId !== p.animeId)
                              )
                            }
                            className="text-[#FCA5A5]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {/* TAB 4: ADS */}
              {activeTab === 'ads' && (
                <form
                  onSubmit={handleSaveAds}
                  className="max-w-xl space-y-4 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-5"
                >
                  <h3 className="font-display text-sm font-bold">
                    Configuration de la fenêtre sponsorisée (AdGate)
                  </h3>
                  <label className="flex items-center gap-2 text-xs font-semibold text-[#D1D5DB]">
                    <input
                      type="checkbox"
                      checked={adEnabled}
                      onChange={(e) => setAdEnabled(e.target.checked)}
                    />
                    <span>Activer la fenêtre sponsorisée avant lecture / téléchargement</span>
                  </label>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-[11px] text-[#9CA3AF]">
                        Durée (0 s ou 15–30 s)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={30}
                        value={adDuration}
                        onChange={(e) => setAdDuration(Number(e.target.value) || 0)}
                        className="mt-1 h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#9CA3AF]">Nom du sponsor</label>
                      <input
                        type="text"
                        value={adSponsorName}
                        onChange={(e) => setAdSponsorName(e.target.value)}
                        className="mt-1 h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#9CA3AF]">Accroche</label>
                    <input
                      type="text"
                      value={adHeadline}
                      onChange={(e) => setAdHeadline(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-[11px] text-[#9CA3AF]">Texte du bouton CTA</label>
                      <input
                        type="text"
                        value={adCtaLabel}
                        onChange={(e) => setAdCtaLabel(e.target.value)}
                        className="mt-1 h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#9CA3AF]">URL partenaire</label>
                      <input
                        type="url"
                        value={adTargetUrl}
                        onChange={(e) => setAdTargetUrl(e.target.value)}
                        className="mt-1 h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#F97316] px-4 py-2 text-xs font-bold text-[#0B0D12]"
                  >
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Enregistrer la publicité</span>
                  </button>
                </form>
              )}

              {/* TAB 5: SOURCES */}
              {activeTab === 'sources' && sourceConfig && (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="font-display text-sm font-bold">
                      État et routage des sources externes
                    </h3>
                    <button
                      type="button"
                      disabled={testingSources}
                      onClick={handleTestSources}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#0B0D12] px-3 py-1.5 text-xs font-semibold text-white hover:border-[#F97316]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{testingSources ? 'Test…' : 'Tester la connectivité'}</span>
                    </button>
                  </div>

                  {sourceHealth && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                      {(['source1', 'source2', 'source3', 'tmdb'] as const).map((k) => {
                        const entry = sourceHealth[k];
                        return (
                          <div
                            key={k}
                            className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5 text-xs"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-bold uppercase text-white">{k}</span>
                              <span
                                className={`font-semibold ${
                                  entry.status === 'active'
                                    ? 'text-[#4ADE80]'
                                    : entry.status === 'antibot'
                                    ? 'text-[#FB923C]'
                                    : entry.status === 'error'
                                    ? 'text-[#FCA5A5]'
                                    : 'text-[#9CA3AF]'
                                }`}
                              >
                                {entry.status}
                              </span>
                            </div>
                            <p className="mt-1 truncate text-[11px] text-[#9CA3AF]">
                              {entry.hostname || 'Non configuré'}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <form
                    onSubmit={handleSaveSources}
                    className="space-y-4 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4"
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-[11px] text-[#9CA3AF]">
                          Mode d’équilibrage
                        </label>
                        <select
                          value={sourceConfig.balanceMode}
                          onChange={(e) =>
                            setSourceConfig({
                              ...sourceConfig,
                              balanceMode: e.target.value as SourceBalanceMode,
                            })
                          }
                          className="mt-1 h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                        >
                          <option value="equal">Égalité stricte (meilleure qualité gagne)</option>
                          <option value="ordered">Ordre prioritaire</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#9CA3AF]">
                          Utilisation des iframes mémorisées
                        </label>
                        <select
                          value={sourceConfig.storedIframesMode || 'fallback'}
                          onChange={(e) =>
                            setSourceConfig({
                              ...sourceConfig,
                              storedIframesMode: e.target.value as StoredIframesMode,
                            })
                          }
                          className="mt-1 h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                        >
                          <option value="fallback">Secours si source indisponible</option>
                          <option value="prefer">Prioritaire</option>
                          <option value="off">Désactivé</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <input
                        type="text"
                        value={sourceConfig.globalCookie || ''}
                        onChange={(e) =>
                          setSourceConfig({ ...sourceConfig, globalCookie: e.target.value })
                        }
                        placeholder="Cookie anti-bot global (cf_clearance=...)"
                        className="h-10 rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                      <input
                        type="text"
                        value={sourceConfig.globalUserAgent || ''}
                        onChange={(e) =>
                          setSourceConfig({ ...sourceConfig, globalUserAgent: e.target.value })
                        }
                        placeholder="User-Agent global personnalisé"
                        className="h-10 rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                      {(['source1', 'source2', 'source3'] as SourceKey[]).map((key) => {
                        const slot = sourceConfig.slots[key];
                        return (
                          <div
                            key={key}
                            className="space-y-2 rounded-lg border border-white/[0.06] bg-[#131722] p-3 text-xs"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-bold uppercase text-white">{key}</span>
                              <input
                                type="checkbox"
                                checked={slot.enabled}
                                onChange={(e) =>
                                  setSourceConfig({
                                    ...sourceConfig,
                                    slots: {
                                      ...sourceConfig.slots,
                                      [key]: { ...slot, enabled: e.target.checked },
                                    },
                                  })
                                }
                              />
                            </div>
                            <select
                              value={slot.engine}
                              onChange={(e) =>
                                setSourceConfig({
                                  ...sourceConfig,
                                  slots: {
                                    ...sourceConfig.slots,
                                    [key]: {
                                      ...slot,
                                      engine: e.target.value as SourceSlotEngine,
                                    },
                                  },
                                })
                              }
                              className="h-9 w-full rounded border border-white/10 bg-[#0B0D12] px-2 text-xs text-white"
                            >
                              <option value="native">Moteur natif</option>
                              <option value="source1">Source 1</option>
                              <option value="source2">Source 2</option>
                              <option value="source3">Source 3</option>
                              <option value="disabled">Désactivé</option>
                            </select>
                            <input
                              type="url"
                              value={slot.customBaseUrl || ''}
                              onChange={(e) =>
                                setSourceConfig({
                                  ...sourceConfig,
                                  slots: {
                                    ...sourceConfig.slots,
                                    [key]: { ...slot, customBaseUrl: e.target.value },
                                  },
                                })
                              }
                              placeholder="URL de base personnalisée"
                              className="h-9 w-full rounded border border-white/10 bg-[#0B0D12] px-2.5 text-xs text-white"
                            />
                          </div>
                        );
                      })}
                    </div>

                    <button
                      type="submit"
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#F97316] px-4 py-2 text-xs font-bold text-[#0B0D12]"
                    >
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Enregistrer le routage</span>
                    </button>
                  </form>
                </div>
              )}

              {/* TAB 6: WORKERS & COVERAGE */}
              {activeTab === 'workers' && (
                <div className="space-y-5">
                  {memorySummary && (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] text-[#9CA3AF]">Épisodes mémorisés</p>
                        <p className="mt-1 text-xl font-extrabold tabular-nums">
                          {memorySummary.rememberedEpisodesCount}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] text-[#9CA3AF]">Téléchargeables MP4/HLS</p>
                        <p className="mt-1 text-xl font-extrabold text-[#4ADE80] tabular-nums">
                          {memorySummary.downloadableEpisodesCount ?? 0}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] text-[#9CA3AF]">Iframes stockées</p>
                        <p className="mt-1 text-xl font-extrabold text-[#FB923C] tabular-nums">
                          {memorySummary.storedIframesMirrorsCount ?? 0}
                        </p>
                      </div>
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B0D12] p-3.5">
                        <p className="text-[11px] text-[#9CA3AF]">Robots actifs</p>
                        <p className="mt-1 text-xl font-extrabold tabular-nums">
                          {memorySummary.activeBotsCount ?? 0} / {memorySummary.maxBotsCount ?? 2}
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        handleWorkerAction('/api/admin/worker/trigger', 'Cycle robot déclenché.')
                      }
                      className="rounded-lg bg-[#F97316] px-3 py-2 text-xs font-bold text-[#0B0D12]"
                    >
                      Lancer un scan maintenant
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleWorkerAction(
                          '/api/admin/worker/requeue-incomplete',
                          'Animés incomplets remis en file.'
                        )
                      }
                      className="rounded-lg border border-white/15 bg-[#0B0D12] px-3 py-2 text-xs font-semibold text-white"
                    >
                      Re-scanner incomplets
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleWorkerAction(
                          '/api/admin/worker/requeue-missing-iframes',
                          'Iframes manquantes remises en file.'
                        )
                      }
                      className="rounded-lg border border-white/15 bg-[#0B0D12] px-3 py-2 text-xs font-semibold text-white"
                    >
                      Compléter iframes manquantes
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleWorkerAction(
                          '/api/admin/worker/reset-antibot',
                          'Pauses anti-bot réinitialisées.'
                        )
                      }
                      className="rounded-lg border border-white/15 bg-[#0B0D12] px-3 py-2 text-xs font-semibold text-white"
                    >
                      Réveiller les robots
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleWorkerAction(
                          '/api/admin/memory/clear',
                          'Mémoire de lecture réinitialisée.'
                        )
                      }
                      className="rounded-lg border border-[#FCA5A5]/40 bg-[#0B0D12] px-3 py-2 text-xs font-semibold text-[#FCA5A5]"
                    >
                      Vider cache lecture
                    </button>
                  </div>

                  {memorySummary?.botStatuses && memorySummary.botStatuses.length > 0 && (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {memorySummary.botStatuses.map((b: BotWorkerStatus) => (
                        <div
                          key={b.botId}
                          className="rounded-lg border border-white/[0.06] bg-[#0B0D12] p-3 text-xs"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-bold">Robot #{b.botId}</span>
                            <span
                              className={
                                b.state === 'running'
                                  ? 'text-[#4ADE80]'
                                  : b.state === 'antibot_pause'
                                  ? 'text-[#FB923C]'
                                  : 'text-[#9CA3AF]'
                              }
                            >
                              {b.state}
                            </span>
                          </div>
                          <p className="mt-1 truncate text-[11px] text-[#9CA3AF]">
                            {b.title ? `${b.title} · ${b.phase || ''}` : 'En attente'}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Coverage list */}
                  <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="font-display text-xs font-bold uppercase text-[#9CA3AF]">
                        Couverture du catalogue ({coverageList.length})
                      </h4>
                      <input
                        type="search"
                        value={coverageSearch}
                        onChange={(e) => setCoverageSearch(e.target.value)}
                        placeholder="Filtrer un animé…"
                        className="h-8 rounded-lg border border-white/10 bg-[#131722] px-3 text-xs text-white"
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 max-h-60 overflow-y-auto">
                      {filteredCoverage.map((cov) => (
                        <button
                          key={cov.animeId}
                          type="button"
                          onClick={() => handleOpenCoverageDetail(cov.animeId)}
                          className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#131722] p-2.5 text-left text-xs hover:border-[#F97316]"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-bold text-white">{cov.title}</p>
                            <p className="text-[11px] text-[#9CA3AF] tabular-nums">
                              {cov.downloadableCount} MP4 · {cov.watchOnlyCount} embed ·{' '}
                              {cov.totalEpisodesCount} ép.
                            </p>
                          </div>
                        </button>
                      ))}
                    </div>
                    {coverageDetail && (
                      <div className="rounded-lg border border-[#F97316]/40 bg-[#131722] p-3 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-white">{coverageDetail.title}</span>
                          <button
                            type="button"
                            onClick={() => setCoverageDetail(null)}
                            className="text-[#9CA3AF] hover:text-white"
                          >
                            Fermer
                          </button>
                        </div>
                        <p className="mt-1 text-[11px] text-[#9CA3AF]">
                          Analysés : {coverageDetail.analyzedCount} / {coverageDetail.totalEpisodesCount}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 7: CLOUD SYNC */}
              {activeTab === 'cloud' && (
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                  <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-5 text-xs">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Database className="h-4 w-4 text-[#FB923C]" aria-hidden="true" />
                        <h3 className="font-display text-sm font-bold">État des bases Cloud</h3>
                      </div>
                      <span className="rounded bg-[#191F2E] px-2 py-0.5 font-semibold text-[#FB923C]">
                        {cloudStatus?.activeBackend || 'local'}
                      </span>
                    </div>
                    <p className="text-[#D1D5DB]">
                      Supabase :{' '}
                      {cloudStatus?.configured
                        ? cloudStatus.connected
                          ? 'Connecté'
                          : 'Configuré'
                        : 'Non configuré'}
                    </p>
                    <p className="text-[11px] text-[#9CA3AF]">
                      Flux synchronisés : {cloudStatus?.syncedStreamsCount ?? 0} · Séries :{' '}
                      {cloudStatus?.syncedSeriesCount ?? 0}
                    </p>
                    <button
                      type="button"
                      disabled={syncingCloud}
                      onClick={handleSyncCloud}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#F97316] px-4 py-2 text-xs font-bold text-[#0B0D12]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{syncingCloud ? 'Synchronisation…' : 'Synchroniser maintenant'}</span>
                    </button>
                  </div>

                  <form
                    onSubmit={handleSaveSupabaseConfig}
                    className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0B0D12] p-5 text-xs"
                  >
                    <h3 className="font-display text-sm font-bold">Configuration Supabase</h3>
                    <input
                      type="url"
                      value={sbUrlInput}
                      onChange={(e) => setSbUrlInput(e.target.value)}
                      placeholder="https://xxxx.supabase.co"
                      className="h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-white"
                    />
                    <input
                      type="password"
                      value={sbKeyInput}
                      onChange={(e) => setSbKeyInput(e.target.value)}
                      placeholder="Clé Service Role / Anon Supabase"
                      className="h-10 w-full rounded-lg border border-white/10 bg-[#131722] px-3 text-white"
                    />
                    <button
                      type="submit"
                      className="rounded-lg border border-white/15 bg-[#191F2E] px-4 py-2 font-bold text-white hover:border-[#F97316]"
                    >
                      Enregistrer Supabase
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
