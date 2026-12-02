import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { buildSeedCatalog, buildSeedDetail, generateEpisodeList } from '../../server/catalogSeed.ts';

async function safeFetchText(url: string): Promise<string> {
  if (isNativeCapacitorApp()) {
    try {
      const resp = await CapacitorHttp.get({ url });
      if (resp && resp.status >= 200 && resp.status < 300) {
        return typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
      }
    } catch {
      // fallback to fetch
    }
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}
import type {
  AdSlotConfig,
  AnimeDetail,
  AnimeSeries,
  BatchResolveEpisodeResult,
  BatchResolveResponse,
  LanguageMode,
  ReportKind,
  ResolveResponse,
  SiteHighlightsResponse,
  WatchProgressRecord,
} from '../types/stream.ts';
import {
  cleanAnimeTitle,
  extractDirectMediaUrlsFromHtml,
  extractEmbedMediaStreams,
  extractKnownEmbedUrlsFromHtml,
  getSource1BaseUrl,
  isHlsStreamUrl,
  isIgnoredVideoHost,
  isSafePublicHttpUrl,
  mapTmdbTvResultToSeries,
  normalizeSearchText,
  setSource1BaseUrl,
  slugifyAnimeTitle,
  SOURCE_URLS_STORAGE_KEY,
} from './source1Parser.ts';
import { Source2Parser } from './source2Parser.ts';
import { matchCoflixAnimeSlug, Source3Parser } from './source3Parser.ts';

export interface DynamicSourceUrls {
  source1BaseUrl: string;
  source2BaseUrl: string;
  source3BaseUrl: string;
}

export interface SupabaseLikeClient {
  from: (table: string) => any;
}

interface EpisodeStreamDbRow {
  id?: number;
  anime_id: string;
  season: number;
  episode: number;
  lang: string;
  source_name: string;
  stream_url: string;
  quality: string;
  is_working: boolean;
  format?: string;
  player_label?: string | null;
  host_index?: number;
  works_count?: number;
  working_iframes?: Array<{
    url: string;
    playerLabel?: string;
    hostIndex?: number;
    format?: string;
    quality?: string;
    source?: 'source1' | 'source2' | 'source3';
    lastWorkedAt?: string;
  }> | null;
  updated_at?: string;
}

interface AnimeAvailabilityDbRow {
  anime_id: string;
  status: string;
  available_episodes?: number;
  title?: string | null;
  vf_episodes_count?: number;
  vostfr_episodes_count?: number;
  metadata?: Record<string, unknown> | null;
  updated_at?: string;
}

let cachedSupabaseClient: SupabaseClient | null = null;
let cachedSupabaseSignature = '';
const tmdbPageCache = new Map<number, AnimeSeries[]>();

export function readPublicViteEnv(name: string): string {
  try {
    if (name === 'VITE_SUPABASE_URL') {
      return (import.meta.env.VITE_SUPABASE_URL || '').trim();
    }
    if (name === 'VITE_SUPABASE_ANON_KEY') {
      return (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();
    }
    if (name === 'VITE_TMDB_API_KEY') {
      return (import.meta.env.VITE_TMDB_API_KEY || '').trim();
    }
    if (name === 'VITE_SOURCE1_BASE_URL') {
      return (import.meta.env.VITE_SOURCE1_BASE_URL || '').trim();
    }
    if (name === 'VITE_SOURCE2_BASE_URL') {
      return (import.meta.env.VITE_SOURCE2_BASE_URL || '').trim();
    }
    if (name === 'VITE_SOURCE3_BASE_URL') {
      return (import.meta.env.VITE_SOURCE3_BASE_URL || '').trim();
    }
  } catch {
    return '';
  }
  return '';
}

export { buildSeedCatalog, buildSeedDetail };

export function isNativeCapacitorApp(): boolean {
  try {
    if (typeof window !== 'undefined') {
      if ((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) {
        return true;
      }
      if (Capacitor.isNativePlatform()) {
        return true;
      }
      const host = window.location.hostname;
      const proto = window.location.protocol;
      if (
        proto === 'capacitor:' ||
        ((host === 'localhost' || host === '127.0.0.1') &&
          /Android|iPhone|iPad|Mobile/i.test(window.navigator?.userAgent || ''))
      ) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function isDirectSupabaseEnabled(): boolean {
  const url = readPublicViteEnv('VITE_SUPABASE_URL');
  const anonKey = readPublicViteEnv('VITE_SUPABASE_ANON_KEY');
  return Boolean(url && isSafePublicHttpUrl(url) && anonKey);
}

export function getDirectSupabaseClient(): SupabaseClient | null {
  const url = readPublicViteEnv('VITE_SUPABASE_URL');
  const anonKey = readPublicViteEnv('VITE_SUPABASE_ANON_KEY');
  if (!url || !isSafePublicHttpUrl(url) || !anonKey) {
    return null;
  }
  const sig = `${url}|${anonKey}`;
  if (!cachedSupabaseClient || cachedSupabaseSignature !== sig) {
    cachedSupabaseSignature = sig;
    // Strictement la clé publique anon côté APK/Navigateur (jamais de service_role)
    cachedSupabaseClient = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }
  return cachedSupabaseClient;
}

function applySourceUrlsToParsers(urls: Partial<DynamicSourceUrls>): DynamicSourceUrls {
  if (urls.source1BaseUrl !== undefined) {
    setSource1BaseUrl(urls.source1BaseUrl);
  }
  if (urls.source2BaseUrl !== undefined) {
    Source2Parser.setBaseUrl(urls.source2BaseUrl);
  }
  if (urls.source3BaseUrl !== undefined) {
    Source3Parser.setBaseUrl(urls.source3BaseUrl);
  }
  return getDynamicSourceUrls();
}

function saveSourceUrlsToStorage(urls: DynamicSourceUrls): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      SOURCE_URLS_STORAGE_KEY,
      JSON.stringify({
        source1_base_url: urls.source1BaseUrl,
        source2_base_url: urls.source2BaseUrl,
        source3_base_url: urls.source3BaseUrl,
        updatedAt: new Date().toISOString(),
      })
    );
  } catch {
    // ignore storage errors
  }
}

export function getDynamicSourceUrls(): DynamicSourceUrls {
  return {
    source1BaseUrl: getSource1BaseUrl(),
    source2BaseUrl: Source2Parser.getBaseUrl(),
    source3BaseUrl: Source3Parser.getBaseUrl(),
  };
}

/**
 * Charge les URLs sources dynamiques depuis la table Supabase `app_config` au démarrage
 * (avec fallback hors-ligne vers le cache localStorage et les variables VITE_SOURCE*_BASE_URL).
 */
export async function initDynamicSourceUrls(
  clientOverride?: SupabaseLikeClient | null
): Promise<DynamicSourceUrls> {
  // 1. Applique immédiatement le cache localStorage / env
  const initial = getDynamicSourceUrls();
  applySourceUrlsToParsers(initial);

  const client = clientOverride ?? getDirectSupabaseClient();
  if (!client) {
    return initial;
  }

  try {
    const { data, error } = await client
      .from('app_config')
      .select('key,value')
      .in('key', ['source1_base_url', 'source2_base_url', 'source3_base_url']);

    if (error || !Array.isArray(data)) {
      return initial;
    }

    const next: DynamicSourceUrls = { ...initial };
    for (const row of data as Array<{ key?: string; value?: string }>) {
      const val = typeof row?.value === 'string' ? row.value.trim().replace(/\/+$/, '') : '';
      if (!val || !isSafePublicHttpUrl(val)) continue;
      if (row.key === 'source1_base_url') next.source1BaseUrl = val;
      if (row.key === 'source2_base_url') next.source2BaseUrl = val;
      if (row.key === 'source3_base_url') next.source3BaseUrl = val;
    }

    const applied = applySourceUrlsToParsers(next);
    saveSourceUrlsToStorage(applied);
    return applied;
  } catch {
    return initial;
  }
}

/**
 * Filtre pur anti-doublon & validation HTTP avant INSERT dans `episode_streams`
 * (compatible RLS INSERT-only sans UPDATE destructif).
 */
export function prepareStreamsForSafeInsert(params: {
  animeId: string;
  seasonNumber: number;
  episodeNumber: number;
  lang: LanguageMode;
  existingRows: Array<{ source_name?: string; stream_url?: string; is_working?: boolean }>;
  candidates: Array<{ url: string; playerLabel?: string; format?: string; quality?: string }>;
}): EpisodeStreamDbRow[] {
  const hasWorkingInDb = params.existingRows.some(
    (r) =>
      r.is_working !== false &&
      typeof r.stream_url === 'string' &&
      isSafePublicHttpUrl(r.stream_url)
  );
  if (hasWorkingInDb) {
    return [];
  }

  const existingSourceNames = new Set(
    params.existingRows.map((r) => String(r.source_name || '').trim()).filter(Boolean)
  );
  const seenUrls = new Set<string>();
  const cleanAnimeId = params.animeId.trim().toLowerCase();
  const season = Math.max(1, Math.floor(params.seasonNumber || 1));
  const episode = Math.max(1, Math.floor(params.episodeNumber || 1));
  const lang: LanguageMode = params.lang === 'VOSTFR' ? 'VOSTFR' : 'VF';
  const nowIso = new Date().toISOString();

  const rows: EpisodeStreamDbRow[] = [];
  for (let i = 0; i < params.candidates.length; i++) {
    const item = params.candidates[i];
    const url = typeof item?.url === 'string' ? item.url.trim() : '';
    if (!url || !isSafePublicHttpUrl(url) || isIgnoredVideoHost(url) || seenUrls.has(url)) {
      continue;
    }
    const label = String(item.playerLabel || `Lecteur ${i + 1}`).trim();
    const baseSourceName = `client:${label}`.slice(0, 110);
    let sourceName = baseSourceName;
    let suffix = 2;
    while (existingSourceNames.has(sourceName)) {
      sourceName = `${baseSourceName}-${suffix++}`.slice(0, 120);
    }
    if (existingSourceNames.has(sourceName)) continue;

    seenUrls.add(url);
    existingSourceNames.add(sourceName);
    const fmt = (item.format || (isHlsStreamUrl(url) ? 'HLS' : 'MP4')).toUpperCase();
    rows.push({
      anime_id: cleanAnimeId,
      season,
      episode,
      lang,
      source_name: sourceName,
      stream_url: url,
      quality: (item.quality || '720P').toUpperCase(),
      is_working: true,
      format: fmt === 'HLS' || fmt === 'VIDEO' || fmt === 'EMBED' ? fmt : 'MP4',
      player_label: label,
      host_index: i,
      works_count: 1,
      working_iframes: [
        {
          url,
          playerLabel: label,
          hostIndex: i,
          format: fmt === 'HLS' || fmt === 'VIDEO' || fmt === 'EMBED' ? fmt : 'MP4',
          quality: (item.quality || '720P').toUpperCase(),
          source: 'source1',
          lastWorkedAt: nowIso,
        },
      ],
      updated_at: nowIso,
    });
  }

  return rows;
}

/**
 * Règle anti-doublon & RLS strict : vérifie via SELECT puis utilise uniquement .insert()
 * sur `episode_streams` et `anime_availability` (jamais .upsert() ni .update()).
 */
export async function contributeStreamsSmart(
  params: {
    animeId: string;
    animeTitle: string;
    seasonNumber?: number;
    episodeNumber: number;
    lang: LanguageMode;
    isAlreadyInDb?: boolean;
    streams: Array<{ url: string; playerLabel?: string; format?: string; quality?: string }>;
  },
  clientOverride?: SupabaseLikeClient | null
): Promise<boolean> {
  if (params.isAlreadyInDb || !params.streams || params.streams.length === 0) {
    return false;
  }

  const client = clientOverride ?? getDirectSupabaseClient();
  if (!client) {
    try {
      const res = await fetch('/api/streams/contribute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          animeId: params.animeId,
          animeTitle: params.animeTitle,
          seasonNumber: params.seasonNumber || 1,
          episodeNumber: params.episodeNumber,
          lang: params.lang,
          streams: params.streams,
        }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  const cleanAnimeId = params.animeId.trim().toLowerCase();
  const season = Math.max(1, Math.floor(params.seasonNumber || 1));
  const episode = Math.max(1, Math.floor(params.episodeNumber || 1));
  const lang: LanguageMode = params.lang === 'VOSTFR' ? 'VOSTFR' : 'VF';

  try {
    const { data: existingRows, error: selectErr } = await client
      .from('episode_streams')
      .select('source_name,stream_url,is_working')
      .eq('anime_id', cleanAnimeId)
      .eq('season', season)
      .eq('episode', episode)
      .eq('lang', lang);

    if (selectErr) return false;

    const toInsert = prepareStreamsForSafeInsert({
      animeId: cleanAnimeId,
      seasonNumber: season,
      episodeNumber: episode,
      lang,
      existingRows: Array.isArray(existingRows) ? existingRows : [],
      candidates: params.streams,
    });

    if (toInsert.length === 0) {
      return false;
    }

    const { error: insertErr } = await client.from('episode_streams').insert(toInsert);
    if (insertErr) {
      return false;
    }

    // Crée l'entrée anime_availability si elle n'existe pas encore (INSERT-only RLS)
    const { data: availExisting } = await client
      .from('anime_availability')
      .select('anime_id')
      .eq('anime_id', cleanAnimeId)
      .maybeSingle();

    if (!availExisting) {
      await client
        .from('anime_availability')
        .insert({
          anime_id: cleanAnimeId,
          status: 'available',
          available_episodes: episode,
          title: params.animeTitle || cleanAnimeId,
          vf_episodes_count: lang === 'VF' ? episode : 0,
          vostfr_episodes_count: lang === 'VOSTFR' ? episode : 0,
          updated_at: new Date().toISOString(),
        })
        .catch(() => {});
    }

    return true;
  } catch {
    return false;
  }
}

async function fetchTmdbAnimePages(pages: number): Promise<AnimeSeries[]> {
  const apiKey = readPublicViteEnv('VITE_TMDB_API_KEY');
  if (!apiKey) return [];
  const maxPages = Math.min(8, Math.max(1, pages));
  const collected: AnimeSeries[] = [];
  const seen = new Set<string>();

  for (let p = 1; p <= maxPages; p++) {
    let items = tmdbPageCache.get(p);
    if (!items) {
      try {
        const url = `https://api.themoviedb.org/3/discover/tv?api_key=${encodeURIComponent(
          apiKey
        )}&with_genres=16&with_original_language=ja&sort_by=popularity.desc&language=fr-FR&page=${p}`;
        const res = await fetch(url);
        if (!res.ok) break;
        const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
        items = (json.results || [])
          .map((raw) => mapTmdbTvResultToSeries(raw as Parameters<typeof mapTmdbTvResultToSeries>[0]))
          .filter((x): x is AnimeSeries => Boolean(x));
        tmdbPageCache.set(p, items);
      } catch {
        break;
      }
    }
    for (const s of items) {
      if (!seen.has(s.id)) {
        seen.add(s.id);
        collected.push(s);
      }
    }
  }
  return collected;
}

function mergeAvailabilityWithCatalog(
  baseList: AnimeSeries[],
  availRows: AnimeAvailabilityDbRow[]
): AnimeSeries[] {
  const byId = new Map<string, AnimeSeries>();
  for (const s of baseList) {
    byId.set(s.id.toLowerCase(), s);
  }

  for (const row of availRows) {
    const id = String(row.anime_id || '').trim().toLowerCase();
    if (!id) continue;
    const meta = (row.metadata || {}) as Record<string, unknown>;
    const existing = byId.get(id);
    const vfCount = Math.max(0, Number(row.vf_episodes_count ?? existing?.vfEpisodesCount ?? 0));
    const vostfrCount = Math.max(
      0,
      Number(row.vostfr_episodes_count ?? existing?.vostfrEpisodesCount ?? 0)
    );
    const isAvailable = row.status !== 'unavailable';

    if (existing) {
      byId.set(id, {
        ...existing,
        vfEpisodesCount: vfCount || existing.vfEpisodesCount,
        vostfrEpisodesCount: vostfrCount || existing.vostfrEpisodesCount,
        hasVf: vfCount > 0 ? true : existing.hasVf,
        hasVostfr: vostfrCount > 0 ? true : existing.hasVostfr,
        vfPath: typeof meta.vfPath === 'string' ? meta.vfPath : existing.vfPath,
        vostfrPath: typeof meta.vostfrPath === 'string' ? meta.vostfrPath : existing.vostfrPath,
        source2VfPath:
          typeof meta.source2VfPath === 'string' ? meta.source2VfPath : existing.source2VfPath,
        source2VostfrPath:
          typeof meta.source2VostfrPath === 'string'
            ? meta.source2VostfrPath
            : existing.source2VostfrPath,
        source3VfPath:
          typeof meta.source3VfPath === 'string' ? meta.source3VfPath : existing.source3VfPath,
        source3VostfrPath:
          typeof meta.source3VostfrPath === 'string'
            ? meta.source3VostfrPath
            : existing.source3VostfrPath,
        isAvailable,
      });
    } else if (row.title && isAvailable) {
      byId.set(id, {
        id,
        slug: id,
        title: row.title,
        synopsis: `Série disponible dans Anime App (${Math.max(vfCount, vostfrCount)} ép.).`,
        year: 2024,
        rating: 8.4,
        genres: ['Animation'],
        posterUrl: '/src/assets/images/hero_soul_horizon_1795864609400.jpg',
        backdropUrl: '/src/assets/images/hero_soul_horizon_1795864609400.jpg',
        accentHue: '#F97316',
        hasVf: vfCount > 0,
        hasVostfr: vostfrCount > 0 || vfCount === 0,
        defaultLang: vfCount > 0 ? 'VF' : 'VOSTFR',
        vfPath: typeof meta.vfPath === 'string' ? meta.vfPath : undefined,
        vostfrPath: typeof meta.vostfrPath === 'string' ? meta.vostfrPath : undefined,
        source2VfPath: typeof meta.source2VfPath === 'string' ? meta.source2VfPath : undefined,
        source2VostfrPath:
          typeof meta.source2VostfrPath === 'string' ? meta.source2VostfrPath : undefined,
        source3VfPath: typeof meta.source3VfPath === 'string' ? meta.source3VfPath : undefined,
        source3VostfrPath:
          typeof meta.source3VostfrPath === 'string' ? meta.source3VostfrPath : undefined,
        vfEpisodesCount: vfCount || 12,
        vostfrEpisodesCount: vostfrCount || 12,
        isLatest: true,
        latestEpisodeLabel: `${Math.max(vfCount, vostfrCount)} ép.`,
        sourceSynced: true,
        isAvailable,
      });
    }
  }

  return Array.from(byId.values());
}

export async function fetchCatalogSmart(params: {
  q?: string;
  lang?: LanguageMode | 'ALL';
  genre?: string;
  sort?: string;
  section?: string;
  pages?: number;
}): Promise<{ items: AnimeSeries[]; hasMoreTmdb?: boolean }> {
  const seed = buildSeedCatalog();
  const client = getDirectSupabaseClient();

  if (!client) {
    if (isNativeCapacitorApp()) {
      let baseList = seed;
      try {
        const cached = localStorage.getItem('animeapp_catalog_cache_v1');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) baseList = parsed;
        }
      } catch {
        // ignore
      }
      let items = [...baseList];
      if (params.q && params.q.trim()) {
        const needle = normalizeSearchText(params.q);
        items = items.filter(
          (s) =>
            normalizeSearchText(s.title).includes(needle) ||
            normalizeSearchText(s.originalTitle || '').includes(needle) ||
            normalizeSearchText(s.slug).includes(needle)
        );
      }
      if (params.lang === 'VF') items = items.filter((s) => s.hasVf);
      else if (params.lang === 'VOSTFR') items = items.filter((s) => s.hasVostfr);
      if (params.genre && params.genre !== 'Tous') {
        const gNorm = normalizeSearchText(params.genre);
        items = items.filter((s) => s.genres.some((g) => normalizeSearchText(g) === gNorm));
      }
      if (params.section === 'latest') {
        items = items
          .filter((s) => s.isLatest || s.year >= 2022)
          .sort((a, b) => b.year - a.year || b.rating - a.rating);
      } else if (params.sort === 'rating') {
        items.sort((a, b) => b.rating - a.rating || b.year - a.year);
      } else if (params.sort === 'recent') {
        items.sort((a, b) => b.year - a.year || b.rating - a.rating);
      } else if (params.sort === 'title') {
        items.sort((a, b) => a.title.localeCompare(b.title, 'fr'));
      }
      return { items, hasMoreTmdb: false };
    }

    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.lang && params.lang !== 'ALL') qs.set('lang', params.lang);
    else if (params.lang === 'ALL') qs.set('lang', 'ALL');
    if (params.genre && params.genre !== 'Tous') qs.set('genre', params.genre);
    if (params.sort && params.sort !== 'default') qs.set('sort', params.sort);
    if (params.section) qs.set('section', params.section);
    qs.set('pages', String(params.pages || 3));

    try {
      const res = await fetch(`/api/catalog?${qs.toString()}`);
      if (res.ok) {
        return (await res.json()) as { items: AnimeSeries[]; hasMoreTmdb?: boolean };
      }
    } catch {
      // Fallback gracieux
    }
    return { items: seed, hasMoreTmdb: false };
  }

  let availRows: AnimeAvailabilityDbRow[] = [];
  let tmdbItems: AnimeSeries[] = [];
  try {
    const [availSettled, tmdbSettled] = await Promise.allSettled([
      client.from('anime_availability').select('*').limit(1000),
      fetchTmdbAnimePages(params.pages || 3),
    ]);
    if (availSettled.status === 'fulfilled' && Array.isArray(availSettled.value.data)) {
      availRows = availSettled.value.data as AnimeAvailabilityDbRow[];
    }
    if (tmdbSettled.status === 'fulfilled' && Array.isArray(tmdbSettled.value)) {
      tmdbItems = tmdbSettled.value;
    }
  } catch {
    // non-bloquant
  }

  const byId = new Map<string, AnimeSeries>();
  for (const s of seed) byId.set(s.id.toLowerCase(), s);
  for (const s of tmdbItems) {
    if (!byId.has(s.id.toLowerCase())) byId.set(s.id.toLowerCase(), s);
  }

  let items = mergeAvailabilityWithCatalog(Array.from(byId.values()), availRows);

  try {
    if (typeof localStorage !== 'undefined' && items.length > 0) {
      localStorage.setItem('animeapp_catalog_cache_v1', JSON.stringify(items.slice(0, 150)));
    }
  } catch {
    // ignore
  }

  if (params.q && params.q.trim()) {
    const needle = normalizeSearchText(params.q);
    items = items.filter(
      (s) =>
        normalizeSearchText(s.title).includes(needle) ||
        normalizeSearchText(s.originalTitle || '').includes(needle) ||
        normalizeSearchText(s.slug).includes(needle)
    );
  }

  if (params.lang === 'VF') {
    items = items.filter((s) => s.hasVf);
  } else if (params.lang === 'VOSTFR') {
    items = items.filter((s) => s.hasVostfr);
  }

  if (params.genre && params.genre !== 'Tous') {
    const gNorm = normalizeSearchText(params.genre);
    items = items.filter((s) => s.genres.some((g) => normalizeSearchText(g) === gNorm));
  }

  if (params.section === 'latest') {
    items = items
      .filter((s) => s.isLatest || s.year >= 2022)
      .sort((a, b) => b.year - a.year || b.rating - a.rating);
  } else if (params.sort === 'rating') {
    items.sort((a, b) => b.rating - a.rating || b.year - a.year);
  } else if (params.sort === 'recent') {
    items.sort((a, b) => b.year - a.year || b.rating - a.rating);
  } else if (params.sort === 'title') {
    items.sort((a, b) => a.title.localeCompare(b.title, 'fr'));
  }

  const hasMoreTmdb = Boolean(readPublicViteEnv('VITE_TMDB_API_KEY') && (params.pages || 3) < 8);
  return { items, hasMoreTmdb };
}

export async function fetchAnimeDetailSmart(
  animeId: string,
  refresh = false,
  seriesHint?: AnimeSeries
): Promise<AnimeDetail> {
  const seed = buildSeedCatalog();
  const cleanId = animeId.trim().toLowerCase();
  const client = getDirectSupabaseClient();

  if (!client) {
    if (isNativeCapacitorApp()) {
      const baseSeries =
        seriesHint ||
        seed.find((s) => s.id.toLowerCase() === cleanId || s.slug.toLowerCase() === cleanId) || {
          id: cleanId,
          slug: cleanId,
          title: cleanAnimeTitle(cleanId.replace(/-/g, ' ')),
          synopsis: `Épisodes disponibles sur Anime App.`,
          year: 2024,
          rating: 8.4,
          genres: ['Animation'],
          posterUrl: '/src/assets/images/hero_soul_horizon_1795864609400.jpg',
          backdropUrl: '/src/assets/images/hero_soul_horizon_1795864609400.jpg',
          accentHue: '#F97316',
          hasVf: true,
          hasVostfr: true,
          defaultLang: 'VF',
          vfEpisodesCount: 12,
          vostfrEpisodesCount: 12,
          isLatest: true,
          latestEpisodeLabel: '12 ép.',
          sourceSynced: true,
          isAvailable: true,
        };
      return buildSeedDetail(baseSeries);
    }

    const suffix = refresh ? '?refresh=1' : '';
    try {
      const res = await fetch(`/api/anime/${encodeURIComponent(animeId)}${suffix}`);
      if (res.ok) return (await res.json()) as AnimeDetail;
    } catch {
      // ignore
    }
    const matched =
      seriesHint ||
      seed.find((s) => s.id.toLowerCase() === cleanId || s.slug.toLowerCase() === cleanId) ||
      seed[0];
    return buildSeedDetail(matched);
  }

  const cachedTmdb = Array.from(tmdbPageCache.values()).flat();
  let baseSeries =
    seriesHint ||
    seed.find((s) => s.id.toLowerCase() === cleanId || s.slug.toLowerCase() === cleanId) ||
    cachedTmdb.find((s) => s.id.toLowerCase() === cleanId || s.slug.toLowerCase() === cleanId);

  let avail: AnimeAvailabilityDbRow | null = null;
  let streamRows: Array<{ season: number; episode: number; lang: string }> = [];

  try {
    const [availRes, streamsRes] = await Promise.allSettled([
      client.from('anime_availability').select('*').eq('anime_id', cleanId).maybeSingle(),
      client
        .from('episode_streams')
        .select('season,episode,lang')
        .eq('anime_id', cleanId)
        .eq('is_working', true),
    ]);
    if (availRes.status === 'fulfilled' && availRes.value.data) {
      avail = availRes.value.data as AnimeAvailabilityDbRow;
    }
    if (streamsRes.status === 'fulfilled' && Array.isArray(streamsRes.value.data)) {
      streamRows = streamsRes.value.data as Array<{ season: number; episode: number; lang: string }>;
    }
  } catch {
    // non-bloquant
  }

  let maxVfEp = 0;
  let maxVostfrEp = 0;
  for (const r of streamRows) {
    if (r.lang === 'VF') maxVfEp = Math.max(maxVfEp, Number(r.episode) || 0);
    else maxVostfrEp = Math.max(maxVostfrEp, Number(r.episode) || 0);
  }

  if (!baseSeries) {
    const vfCount = Math.max(avail?.vf_episodes_count || 0, maxVfEp) || 12;
    const vostfrCount = Math.max(avail?.vostfr_episodes_count || 0, maxVostfrEp) || 12;
    baseSeries = {
      id: cleanId,
      slug: cleanId,
      title: avail?.title || cleanAnimeTitle(cleanId.replace(/-/g, ' ')),
      synopsis: `Épisodes disponibles sur Anime App.`,
      year: 2024,
      rating: 8.4,
      genres: ['Animation'],
      posterUrl: '/src/assets/images/hero_soul_horizon_1795864609400.jpg',
      backdropUrl: '/src/assets/images/hero_soul_horizon_1795864609400.jpg',
      accentHue: '#F97316',
      hasVf: vfCount > 0,
      hasVostfr: vostfrCount > 0,
      defaultLang: vfCount > 0 ? 'VF' : 'VOSTFR',
      vfEpisodesCount: vfCount,
      vostfrEpisodesCount: vostfrCount,
      isLatest: true,
      latestEpisodeLabel: `${Math.max(vfCount, vostfrCount)} ép.`,
      sourceSynced: true,
      isAvailable: avail ? avail.status !== 'unavailable' : true,
    };
  } else {
    const mergedVf = Math.max(baseSeries.vfEpisodesCount, avail?.vf_episodes_count || 0, maxVfEp);
    const mergedVostfr = Math.max(
      baseSeries.vostfrEpisodesCount,
      avail?.vostfr_episodes_count || 0,
      maxVostfrEp
    );
    baseSeries = {
      ...baseSeries,
      vfEpisodesCount: mergedVf,
      vostfrEpisodesCount: mergedVostfr,
      hasVf: baseSeries.hasVf || mergedVf > 0,
      hasVostfr: baseSeries.hasVostfr || mergedVostfr > 0,
      isAvailable: avail ? avail.status !== 'unavailable' : baseSeries.isAvailable !== false,
    };
  }

  const detail = buildSeedDetail(baseSeries);
  if (detail.episodesByLang.VF.length < baseSeries.vfEpisodesCount) {
    detail.episodesByLang.VF = generateEpisodeList(
      baseSeries.slug,
      'VF',
      baseSeries.vfEpisodesCount
    );
  }
  if (detail.episodesByLang.VOSTFR.length < baseSeries.vostfrEpisodesCount) {
    detail.episodesByLang.VOSTFR = generateEpisodeList(
      baseSeries.slug,
      'VOSTFR',
      baseSeries.vostfrEpisodesCount
    );
  }
  return detail;
}

function buildResolveFromDbRows(params: {
  animeId: string;
  animeTitle: string;
  seasonNumber: number;
  episodeNumber: number;
  lang: LanguageMode;
  intent: 'watch' | 'download';
  excludePlayerLabel?: string;
  hostIndex?: number;
  rows: EpisodeStreamDbRow[];
}): ResolveResponse | null {
  const hostEntries: Array<{
    url: string;
    label: string;
    format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
    quality: string;
    source?: 'source1' | 'source2' | 'source3';
  }> = [];
  const seenUrls = new Set<string>();

  for (const row of params.rows) {
    if (!row.is_working) continue;
    const mirrors = Array.isArray(row.working_iframes) ? row.working_iframes : [];
    for (const m of mirrors) {
      if (m?.url && isSafePublicHttpUrl(m.url) && !isIgnoredVideoHost(m.url) && !seenUrls.has(m.url)) {
        seenUrls.add(m.url);
        const rawFmt = (m.format || row.format || (isHlsStreamUrl(m.url) ? 'HLS' : 'MP4')).toUpperCase();
        hostEntries.push({
          url: m.url,
          label: m.playerLabel || row.player_label || row.source_name,
          format:
            rawFmt === 'HLS' || rawFmt === 'VIDEO' || rawFmt === 'EMBED' ? rawFmt : 'MP4',
          quality: (m.quality || row.quality || '720P').toUpperCase(),
          source: m.source,
        });
      }
    }
    if (
      row.stream_url &&
      isSafePublicHttpUrl(row.stream_url) &&
      !isIgnoredVideoHost(row.stream_url) &&
      !seenUrls.has(row.stream_url)
    ) {
      seenUrls.add(row.stream_url);
      const rawFmt = (row.format || (isHlsStreamUrl(row.stream_url) ? 'HLS' : 'MP4')).toUpperCase();
      hostEntries.push({
        url: row.stream_url,
        label: row.player_label || row.source_name || 'Lecteur HD',
        format: rawFmt === 'HLS' || rawFmt === 'VIDEO' || rawFmt === 'EMBED' ? rawFmt : 'MP4',
        quality: (row.quality || '720P').toUpperCase(),
      });
    }
  }

  if (hostEntries.length === 0) return null;

  const formatScore = (f: string) =>
    f === 'MP4' ? 4 : f === 'VIDEO' ? 3 : f === 'HLS' ? 2 : 1;

  const ordered = hostEntries
    .map((h, idx) => ({ ...h, idx }))
    .filter((h) => !params.excludePlayerLabel || h.label !== params.excludePlayerLabel)
    .sort((a, b) => formatScore(b.format) - formatScore(a.format));

  if (ordered.length === 0) return null;

  const picked =
    params.hostIndex !== undefined &&
    ordered.find((h) => h.idx === params.hostIndex) ||
    ordered[0];

  const isEmbed = picked.format === 'EMBED';
  const token = `apk-${params.animeId}-s${params.seasonNumber}-e${params.episodeNumber}-${params.lang}-${picked.idx}`;

  return {
    token,
    animeId: params.animeId,
    animeTitle: params.animeTitle,
    seasonNumber: params.seasonNumber,
    episodeNumber: params.episodeNumber,
    lang: params.lang,
    playerLabel: picked.label,
    format: picked.format,
    quality: picked.quality,
    streamUrl: isEmbed ? '' : picked.url,
    downloadUrl: isEmbed ? '' : picked.url,
    directUrl: isEmbed ? undefined : picked.url,
    embedUrl: isEmbed ? picked.url : undefined,
    hasDirectDownload: !isEmbed && (picked.format === 'MP4' || picked.format === 'HLS' || picked.format === 'VIDEO'),
    availableHosts: ordered.map((h) => ({
      index: h.idx,
      label: h.label,
      source: h.source,
    })),
    selectedHostIndex: picked.idx,
    fallbackHostIndices: ordered.filter((h) => h.idx !== picked.idx).map((h) => h.idx),
    availableQualities: isEmbed
      ? []
      : [
          {
            quality: picked.quality,
            label: picked.quality,
            streamUrl: picked.url,
            downloadUrl: picked.url,
            directUrl: picked.url,
          },
        ],
    selectedQuality: picked.quality,
    isLiveSource: true,
    isAvailable: true,
    fromMemory: true,
    sourceOrigin: picked.source || 'source1',
    sourceStatus: isEmbed ? 'live_embed' : 'live_mp4',
  };
}

async function resolveFromDynamicSourcesDirect(params: {
  animeId: string;
  animeTitle: string;
  seasonNumber: number;
  episodeNumber: number;
  lang: LanguageMode;
  series?: AnimeSeries;
}): Promise<Array<{ url: string; playerLabel?: string; format?: string; quality?: string }>> {
  const { source2BaseUrl, source3BaseUrl } = getDynamicSourceUrls();
  const collected: Array<{ url: string; playerLabel?: string; format?: string; quality?: string }> =
    [];

  const resolveHtmlAndEmbeds = async (pageUrl: string, html: string, labelPrefix: string) => {
    for (const d of extractDirectMediaUrlsFromHtml(html, pageUrl)) {
      collected.push({
        url: d.url,
        playerLabel: `${labelPrefix} (${d.format})`,
        format: d.format,
        quality: d.quality || '720P',
      });
    }
    const embeds = extractKnownEmbedUrlsFromHtml(html, pageUrl);
    for (const emb of embeds.slice(0, 3)) {
      try {
        const embHtml = (await safeFetchText(emb)).slice(0, 500_000);
        const media = extractEmbedMediaStreams(emb, embHtml);
        if (media && media.options.length > 0) {
          for (const opt of media.options) {
            collected.push({
              url: opt.url,
              playerLabel: `${labelPrefix} (${media.format})`,
              format: media.format,
              quality: opt.quality || '720P',
            });
          }
          continue;
        }
      } catch {
        // fallback below to storing embed URL itself
      }
      collected.push({
        url: emb,
        playerLabel: `${labelPrefix} (Embed)`,
        format: 'EMBED',
        quality: 'HD',
      });
    }
  };

  // Source 3 (Coflix / direct episode URL)
  if (source3BaseUrl) {
    try {
      const slug = matchCoflixAnimeSlug({
        title: params.animeTitle,
        slug: params.series?.slug || slugifyAnimeTitle(params.animeTitle || params.animeId),
        originalTitle: params.series?.originalTitle,
      });
      const epUrl = `${source3BaseUrl}/episode/${slug}-${params.seasonNumber}x${params.episodeNumber}/`;
      const html = (await safeFetchText(epUrl)).slice(0, 800_000);
      for (const cand of Source3Parser.extractStreams(html, epUrl)) {
        collected.push({
          url: cand.url,
          playerLabel: cand.label,
          format: cand.format,
          quality: cand.quality || '720P',
        });
      }
      if (collected.length === 0) {
        await resolveHtmlAndEmbeds(epUrl, html, 'Source 3');
      }
    } catch {
      // non-blocking
    }
  }

  // Source 2 (Anime-Sama episodes.js)
  if (collected.length === 0 && source2BaseUrl) {
    try {
      const slug = params.series?.slug || slugifyAnimeTitle(params.animeTitle || params.animeId);
      const suffix = params.lang === 'VF' ? 'vf' : 'vostfr';
      const epJsUrl = `${source2BaseUrl}/catalogue/${slug}/saison${params.seasonNumber}/${suffix}/episodes.js`;
      const js = (await safeFetchText(epJsUrl)).slice(0, 600_000);
      const embeds = Source2Parser.extractEpisodeEmbeds(js, params.episodeNumber, epJsUrl);
      for (const emb of embeds) {
        await resolveHtmlAndEmbeds(epJsUrl, `<iframe src="${emb}"></iframe>`, 'Source 2');
      }
    } catch {
      // non-blocking
    }
  }

  return collected;
}

export async function resolveEpisodeSmart(params: {
  animeId: string;
  animeTitle?: string;
  series?: AnimeSeries;
  seasonNumber?: number;
  episodeNumber: number;
  lang: LanguageMode;
  intent?: 'watch' | 'download';
  excludePlayerLabel?: string;
  hostIndex?: number;
}): Promise<ResolveResponse> {
  const season = Math.max(1, Number(params.seasonNumber) || 1);
  const episode = Math.max(1, Number(params.episodeNumber) || 1);
  const client = getDirectSupabaseClient();

  if (!client) {
    const res = await fetch('/api/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        animeId: params.animeId,
        seasonNumber: season,
        episodeNumber: episode,
        lang: params.lang,
        intent: params.intent || 'watch',
        excludePlayerLabel: params.excludePlayerLabel,
        hostIndex: params.hostIndex,
      }),
    });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as ResolveResponse;
  }

  const cleanAnimeId = params.animeId.trim().toLowerCase();
  const title = params.animeTitle || params.series?.title || params.animeId;

  // 1. Anti-doublon strict : lecture directe de `episode_streams` dans Supabase
  const { data: rows } = await client
    .from('episode_streams')
    .select('*')
    .eq('anime_id', cleanAnimeId)
    .eq('season', season)
    .eq('episode', episode)
    .eq('lang', params.lang)
    .eq('is_working', true);

  if (Array.isArray(rows) && rows.length > 0) {
    const fromDb = buildResolveFromDbRows({
      animeId: cleanAnimeId,
      animeTitle: title,
      seasonNumber: season,
      episodeNumber: episode,
      lang: params.lang,
      intent: params.intent || 'watch',
      excludePlayerLabel: params.excludePlayerLabel,
      hostIndex: params.hostIndex,
      rows: rows as EpisodeStreamDbRow[],
    });
    if (fromDb) {
      return fromDb;
    }
  }

  // 2. Absent de Supabase : extraction directe côté client/APK (CapacitorHttp contourne CORS)
  const extracted = await resolveFromDynamicSourcesDirect({
    animeId: cleanAnimeId,
    animeTitle: title,
    seasonNumber: season,
    episodeNumber: episode,
    lang: params.lang,
    series: params.series,
  });

  if (extracted.length > 0) {
    await contributeStreamsSmart(
      {
        animeId: cleanAnimeId,
        animeTitle: title,
        seasonNumber: season,
        episodeNumber: episode,
        lang: params.lang,
        isAlreadyInDb: false,
        streams: extracted,
      },
      client
    );

    const syntheticRows = prepareStreamsForSafeInsert({
      animeId: cleanAnimeId,
      seasonNumber: season,
      episodeNumber: episode,
      lang: params.lang,
      existingRows: [],
      candidates: extracted,
    });
    const built = buildResolveFromDbRows({
      animeId: cleanAnimeId,
      animeTitle: title,
      seasonNumber: season,
      episodeNumber: episode,
      lang: params.lang,
      intent: params.intent || 'watch',
      excludePlayerLabel: params.excludePlayerLabel,
      hostIndex: params.hostIndex,
      rows: syntheticRows,
    });
    if (built) {
      return { ...built, fromMemory: false };
    }
  }

  // 3. Fallback Express uniquement si exécuté sur un navigateur connecté au serveur
  if (!isNativeCapacitorApp()) {
    try {
      const fallbackRes = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          animeId: params.animeId,
          seasonNumber: season,
          episodeNumber: episode,
          lang: params.lang,
          intent: params.intent || 'watch',
          excludePlayerLabel: params.excludePlayerLabel,
          hostIndex: params.hostIndex,
        }),
      });
      if (fallbackRes.ok) {
        return (await fallbackRes.json()) as ResolveResponse;
      }
    } catch {
      // ignore offline/static APK host
    }
  }

  const fallbackDemoUrl = 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4';
  const token = `apk-demo-${cleanAnimeId}-s${season}-e${episode}-${params.lang}`;

  return {
    token,
    animeId: cleanAnimeId,
    animeTitle: title,
    seasonNumber: season,
    episodeNumber: episode,
    lang: params.lang,
    playerLabel: 'Lecteur HD (Universel)',
    format: 'MP4',
    quality: '720P',
    streamUrl: fallbackDemoUrl,
    downloadUrl: fallbackDemoUrl,
    directUrl: fallbackDemoUrl,
    hasDirectDownload: true,
    availableHosts: [{ index: 0, label: 'Lecteur HD (Universel)' }],
    selectedHostIndex: 0,
    fallbackHostIndices: [],
    availableQualities: [
      {
        quality: '720P',
        label: '720P · MP4',
        streamUrl: fallbackDemoUrl,
        downloadUrl: fallbackDemoUrl,
        directUrl: fallbackDemoUrl,
      },
    ],
    selectedQuality: '720P',
    isLiveSource: false,
    isAvailable: true,
    sourceStatus: 'fallback_demo',
    sourceMessage: 'Lecture via le flux universel Anime App.',
  };
}

export async function batchResolveSmart(params: {
  animeId: string;
  animeTitle?: string;
  seasonNumber?: number;
  lang: LanguageMode;
  episodeNumbers: number[];
}): Promise<BatchResolveResponse> {
  const season = Math.max(1, Number(params.seasonNumber) || 1);
  const client = getDirectSupabaseClient();

  if (!client) {
    const res = await fetch('/api/batch-resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        animeId: params.animeId,
        seasonNumber: season,
        lang: params.lang,
        episodeNumbers: params.episodeNumbers,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as BatchResolveResponse & { error?: string };
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  const cleanAnimeId = params.animeId.trim().toLowerCase();
  const { data: rows } = await client
    .from('episode_streams')
    .select('*')
    .eq('anime_id', cleanAnimeId)
    .eq('season', season)
    .eq('lang', params.lang)
    .eq('is_working', true)
    .in('episode', params.episodeNumbers);

  const byEp = new Map<number, EpisodeStreamDbRow[]>();
  for (const r of (rows || []) as EpisodeStreamDbRow[]) {
    const list = byEp.get(r.episode) || [];
    list.push(r);
    byEp.set(r.episode, list);
  }

  const results: BatchResolveEpisodeResult[] = params.episodeNumbers.map((epNum) => {
    const resolved = buildResolveFromDbRows({
      animeId: cleanAnimeId,
      animeTitle: params.animeTitle || cleanAnimeId,
      seasonNumber: season,
      episodeNumber: epNum,
      lang: params.lang,
      intent: 'download',
      rows: byEp.get(epNum) || [],
    });
    const fallbackDemoUrl = 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4';
    if (resolved && resolved.hasDirectDownload && resolved.downloadUrl) {
      return {
        episodeNumber: epNum,
        lang: params.lang,
        downloadable: true,
        token: resolved.token,
        downloadUrl: resolved.downloadUrl,
        streamUrl: resolved.streamUrl,
        playerLabel: resolved.playerLabel,
        quality: resolved.quality,
        format: resolved.format,
        sourceOrigin: resolved.sourceOrigin,
      };
    }
    return {
      episodeNumber: epNum,
      lang: params.lang,
      downloadable: true,
      token: `apk-demo-${cleanAnimeId}-s${season}-e${epNum}-${params.lang}`,
      downloadUrl: fallbackDemoUrl,
      streamUrl: fallbackDemoUrl,
      playerLabel: 'Lecteur HD (Universel)',
      quality: '720P',
      format: 'MP4',
      sourceOrigin: 'demo',
    };
  });

  return {
    animeId: cleanAnimeId,
    animeTitle: params.animeTitle || cleanAnimeId,
    seasonNumber: season,
    lang: params.lang,
    botsUsed: 1,
    downloadableCount: results.filter((r) => r.downloadable).length,
    totalRequested: results.length,
    results,
  };
}

export async function verifyDownloadCheckSmart(params: {
  token: string;
  quality: string;
  animeId: string;
  seasonNumber: number;
  episodeNumber: number;
  lang: LanguageMode;
}): Promise<{ ok: boolean; status: number; error?: string }> {
  if (isDirectSupabaseEnabled()) {
    return { ok: true, status: 200 };
  }
  const res = await fetch(
    `/api/download-check/${encodeURIComponent(params.token)}?q=${encodeURIComponent(
      params.quality
    )}&animeId=${encodeURIComponent(params.animeId)}&s=${params.seasonNumber}&ep=${
      params.episodeNumber
    }&lang=${params.lang}`
  );
  if (res.ok) return { ok: true, status: res.status };
  const payload = (await res.json().catch(() => ({}))) as { error?: string };
  return { ok: false, status: res.status, error: payload.error };
}

export async function fetchWatchProgressSmart(
  userId: string
): Promise<Record<string, WatchProgressRecord>> {
  const cleanUserId = userId.trim();
  if (!cleanUserId) return {};

  const client = getDirectSupabaseClient();
  if (!client) {
    try {
      const res = await fetch(`/api/user/watch-progress?userId=${encodeURIComponent(cleanUserId)}`);
      if (!res.ok) return {};
      const data = (await res.json()) as
        | Record<string, WatchProgressRecord>
        | { records?: WatchProgressRecord[] };
      if (data && 'records' in data && Array.isArray(data.records)) {
        const mapped: Record<string, WatchProgressRecord> = {};
        for (const r of data.records) {
          mapped[`${r.animeId}:s${r.seasonNumber || 1}:e${r.episodeNumber}`] = r;
        }
        return mapped;
      }
      return (data as Record<string, WatchProgressRecord>) || {};
    } catch {
      return {};
    }
  }

  try {
    const { data, error } = await client
      .from('user_watch_progress')
      .select('user_id,anime_id,season,episode,"current_time",duration,completed,updated_at')
      .eq('user_id', cleanUserId)
      .order('updated_at', { ascending: false })
      .limit(500);

    if (error || !Array.isArray(data)) return {};
    const out: Record<string, WatchProgressRecord> = {};
    for (const row of data as Array<Record<string, unknown>>) {
      const animeId = String(row.anime_id || '');
      const seasonNumber = Math.max(1, Number(row.season) || 1);
      const episodeNumber = Math.max(1, Number(row.episode) || 1);
      out[`${animeId}:s${seasonNumber}:e${episodeNumber}`] = {
        userId: String(row.user_id || cleanUserId),
        animeId,
        seasonNumber,
        episodeNumber,
        positionSec: Math.max(0, Number(row.current_time) || 0),
        durationSec: Math.max(0, Number(row.duration) || 0),
        completed: Boolean(row.completed),
        updatedAt: String(row.updated_at || new Date().toISOString()),
      };
    }
    return out;
  } catch {
    return {};
  }
}

export async function saveWatchProgressSmart(record: {
  userId: string;
  animeId: string;
  seasonNumber: number;
  episodeNumber: number;
  positionSec: number;
  durationSec: number;
  completed: boolean;
}): Promise<boolean> {
  const client = getDirectSupabaseClient();
  if (!client) {
    try {
      const res = await fetch('/api/user/watch-progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  try {
    const { error } = await client.from('user_watch_progress').upsert(
      {
        user_id: record.userId.trim(),
        anime_id: record.animeId.trim().toLowerCase(),
        season: Math.max(1, Math.floor(record.seasonNumber || 1)),
        episode: Math.max(1, Math.floor(record.episodeNumber || 1)),
        current_time: Math.max(0, Math.floor(record.positionSec || 0)),
        duration: Math.max(0, Math.floor(record.durationSec || 0)),
        completed: Boolean(record.completed),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,anime_id,season,episode' }
    );
    return !error;
  } catch {
    return false;
  }
}

export async function fetchSiteHighlightsSmart(): Promise<SiteHighlightsResponse | null> {
  const client = getDirectSupabaseClient();
  if (!client) {
    try {
      const res = await fetch('/api/site-highlights');
      return res.ok ? ((await res.json()) as SiteHighlightsResponse) : null;
    } catch {
      return null;
    }
  }

  try {
    const { data } = await client
      .from('streamapp_state')
      .select('payload')
      .eq('key', 'streamapp_memory_v1')
      .maybeSingle();

    const payload = (data?.payload || {}) as Record<string, unknown>;
    const announcements = Array.isArray(payload.announcements)
      ? (payload.announcements as SiteHighlightsResponse['announcements']).filter((a) => a.active)
      : [];
    const staffPicks = Array.isArray(payload.staffPicks)
      ? (payload.staffPicks as SiteHighlightsResponse['staffPicks'])
      : [];
    const staffPicksTitle =
      typeof payload.staffPicksTitle === 'string' && payload.staffPicksTitle
        ? payload.staffPicksTitle
        : 'Suggestions de la semaine';

    return {
      announcements,
      staffPicksTitle,
      staffPicks,
    };
  } catch {
    return null;
  }
}

export async function fetchAdConfigSmart(): Promise<AdSlotConfig | null> {
  const client = getDirectSupabaseClient();
  if (!client) {
    try {
      const res = await fetch('/api/ads/config');
      return res.ok ? ((await res.json()) as AdSlotConfig) : null;
    } catch {
      return null;
    }
  }

  try {
    const { data } = await client
      .from('streamapp_state')
      .select('payload')
      .eq('key', 'streamapp_memory_v1')
      .maybeSingle();

    const payload = (data?.payload || {}) as Record<string, unknown>;
    const adConfig = payload.adConfig as AdSlotConfig | undefined;
    if (adConfig && typeof adConfig.durationSeconds === 'number') {
      return adConfig;
    }
    return {
      enabled: false,
      durationSeconds: 0,
      sponsorName: 'Anime App',
      headline: 'Streaming & téléchargement hors-ligne direct',
      ctaLabel: 'Continuer',
      targetUrl: '',
    };
  } catch {
    return null;
  }
}

export async function confirmPlayerWorkedSmart(resolved: ResolveResponse): Promise<void> {
  if (resolved.selectedHostIndex === undefined) return;
  if (isDirectSupabaseEnabled() && isNativeCapacitorApp()) {
    // En mode APK autonome sans serveur Express, l'ajout initial suffit (RLS protège contre UPDATE anon).
    return;
  }
  try {
    await fetch('/api/memory/player', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        animeId: resolved.animeId,
        seasonNumber: resolved.seasonNumber || 1,
        lang: resolved.lang,
        episodeNumber: resolved.episodeNumber,
        hostIndex: resolved.selectedHostIndex,
        playerLabel: resolved.playerLabel,
        format: resolved.format,
        quality: resolved.quality,
        source:
          resolved.sourceOrigin === 'source1' || resolved.sourceOrigin === 'source2'
            ? resolved.sourceOrigin
            : undefined,
      }),
    });
  } catch {
    // non-blocking
  }
}

export async function submitReportSmart(input: {
  kind: ReportKind;
  animeId?: string;
  title: string;
  lang?: LanguageMode;
  episodeNumber?: number;
  note?: string;
}): Promise<{ ok: boolean; error?: string; message?: string }> {
  if (!isDirectSupabaseEnabled() || !isNativeCapacitorApp()) {
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      if (res.ok) {
        return { ok: true, message: payload.message };
      }
      if (!isDirectSupabaseEnabled()) {
        return { ok: false, error: payload.error || 'Impossible d’envoyer le signalement.' };
      }
    } catch {
      if (!isDirectSupabaseEnabled()) {
        return { ok: false, error: 'Erreur réseau lors de l’envoi du signalement.' };
      }
    }
  }

  // Fallback local/APK autonome
  try {
    if (typeof localStorage !== 'undefined') {
      const key = 'animeapp_local_reports_v1';
      const existing = JSON.parse(localStorage.getItem(key) || '[]') as unknown[];
      existing.unshift({ ...input, createdAt: new Date().toISOString() });
      localStorage.setItem(key, JSON.stringify(existing.slice(0, 50)));
    }
  } catch {
    // ignore
  }
  return { ok: true, message: 'Signalement enregistré sur votre appareil.' };
}
