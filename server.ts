import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import type {
  AdSlotConfig,
  AnimeDetail,
  AnimeSeasonDetail,
  AnimeSeries,
  BatchResolveEpisodeResult,
  LanguageMode,
  QualityOption,
  ReportKind,
  ReportStatus,
  ResolveResponse,
  SourceHealthEntry,
  SourceHealthSnapshot,
  SourceKey,
  WatchProgressRecord,
} from './src/types/stream.ts';
import { BackgroundCatalogWorker } from './server/backgroundWorker.ts';
import { runDownloadBotPool } from './server/batchBots.ts';
import { buildSeedCatalog, buildSeedDetail, generateEpisodeList } from './server/catalogSeed.ts';
import { probeVideoMetadata } from './server/mediaConverter.ts';
import { memoryStore } from './server/memoryStore.ts';
import {
  probeHlsStream,
  probeRemoteVideoStream,
  streamHlsAsMergedDownload,
  streamRemoteVideoResilient,
} from './server/streamProxy.ts';
import {
  mergeManualEpisodes,
  mergeOverridesIntoCatalog,
  sanitizeVisitorMessage,
} from './src/utils/adminData.ts';
import { pickStealthHeaders } from './src/utils/batchBotPlanner.ts';
import {
  isHostExcludedForEpisode,
  matchHostFromMemory,
  resolveEffectiveSourceSlots,
} from './src/utils/playbackMemory.ts';
import { groupAnimeSeasons, scopeSeriesToSeason } from './src/utils/seasonGrouping.ts';
import {
  buildDownloadQualityChoices,
  clampAdSeconds,
  detectAntiBotChallenge,
  extractDirectMediaUrlsFromHtml,
  extractEmbedMediaStreams,
  extractKnownEmbedUrlsFromHtml,
  findBestCatalogMatch,
  isHlsStreamUrl,
  isIgnoredVideoHost,
  isSafePublicHttpUrl,
  mapTmdbTvResultToSeries,
  normalizeSearchText,
  parseMadaraEpisodesHtml,
  parseMadaraHostsHtml,
  parseMadaraSearchHtml,
  rewriteHlsPlaylistUrls,
  selectBestParallelCandidate,
  selectBestSourceResolution,
} from './src/utils/source1Parser.ts';
import { Source2Parser } from './src/utils/source2Parser.ts';
import { fetchLiveSource2Search } from './src/utils/source2Search.ts';
import { Source3Parser } from './src/utils/source3Parser.ts';

const PORT = Number(process.env.PORT) || 3000;
const DEMO_VIDEO_PATH = path.resolve(process.cwd(), 'server/assets/demo-episode.mp4');
const SESSION_SECRET =
  process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

interface CachedStreamToken {
  token: string;
  animeId: string;
  animeTitle: string;
  seasonNumber: number;
  episodeNumber: number;
  lang: LanguageMode;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality: string;
  isLocalDemo: boolean;
  targetUrl: string;
  referer?: string;
  qualities: Array<{
    quality: string;
    url: string;
    referer?: string;
    isAutoConverted?: boolean;
  }>;
  createdAt: number;
}

const streamTokens = new Map<string, CachedStreamToken>();

function pruneExpiredTokens(): void {
  const cutoff = Date.now() - 4 * 60 * 60 * 1000;
  if (streamTokens.size < 400) return;
  for (const [key, entry] of streamTokens.entries()) {
    if (entry.createdAt < cutoff) {
      streamTokens.delete(key);
    }
  }
}

function getDefaultAdConfig(): AdSlotConfig {
  const stored = memoryStore.getStoredAdConfig();
  return {
    enabled: stored?.enabled !== false,
    durationSeconds: clampAdSeconds(stored?.durationSeconds ?? 15),
    sponsorName: stored?.sponsorName || 'Partenaire Cinéma · Sponsor',
    headline:
      stored?.headline ||
      'Lecture HD et téléchargement MP4 offerts grâce au sponsor de la séance',
    ctaLabel: stored?.ctaLabel || 'Découvrir l’offre partenaire',
    targetUrl: stored?.targetUrl || 'https://example.org/sponsor',
    updatedAt: stored?.updatedAt,
  };
}

function getBaseUrlsFromEnv(): Record<SourceKey, string | undefined> {
  return {
    source1: process.env.SOURCE1_BASE_URL?.trim() || undefined,
    source2: process.env.SOURCE2_BASE_URL?.trim() || undefined,
    source3: process.env.SOURCE3_BASE_URL?.trim() || undefined,
  };
}

function getEffectiveSources() {
  return resolveEffectiveSourceSlots(memoryStore.getSourceConfig(), getBaseUrlsFromEnv());
}

function getSourcesFingerprint(): string {
  const slots = getEffectiveSources();
  const payload = slots.map((s) => `${s.slotKey}:${s.effectiveEngine}:${s.baseUrl}`).join('|');
  return crypto.createHash('sha1').update(payload).digest('hex').slice(0, 16);
}

const sourceHealthState: SourceHealthSnapshot = {
  source1: { configured: false, status: 'unconfigured', hitsCount: 0, episodesResolvedCount: 0 },
  source2: { configured: false, status: 'unconfigured', hitsCount: 0, episodesResolvedCount: 0 },
  source3: { configured: false, status: 'unconfigured', hitsCount: 0, episodesResolvedCount: 0 },
  tmdb: {
    configured: Boolean(process.env.TMDB_API_KEY?.trim()),
    status: process.env.TMDB_API_KEY?.trim() ? 'active' : 'unconfigured',
    hostname: 'api.themoviedb.org',
    hitsCount: 0,
    episodesResolvedCount: 0,
  },
};

function syncHealthConfiguredFlags(): void {
  const effective = getEffectiveSources();
  for (const key of ['source1', 'source2', 'source3'] as const) {
    const slot = effective.find((s) => s.slotKey === key);
    const entry = sourceHealthState[key];
    if (!slot) {
      entry.configured = false;
      if (entry.status === 'active') entry.status = 'unconfigured';
      entry.hostname = undefined;
    } else {
      entry.configured = true;
      try {
        entry.hostname = new URL(slot.baseUrl).hostname;
      } catch {
        entry.hostname = slot.baseUrl;
      }
      if (entry.status === 'unconfigured') entry.status = 'active';
    }
  }
  const hasTmdb = Boolean(process.env.TMDB_API_KEY?.trim());
  sourceHealthState.tmdb.configured = hasTmdb;
  if (!hasTmdb) sourceHealthState.tmdb.status = 'unconfigured';
}

// --- Password & Admin Bearer Token Helpers ---
function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasscodeAgainstHash(passcode: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, hexKey] = parts;
  if (!salt || !hexKey) return false;
  try {
    const expected = Buffer.from(hexKey, 'hex');
    const actual = crypto.scryptSync(passcode, salt, expected.length);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function verifyAdminPasscode(passcode: string): boolean {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envPass);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  const storedHash = memoryStore.getAdminCredentialHash();
  if (storedHash) {
    return verifyPasscodeAgainstHash(passcode, storedHash);
  }
  return false;
}

function createAdminToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'admin',
      exp: Date.now() + 24 * 60 * 60 * 1000,
      nonce: crypto.randomBytes(8).toString('hex'),
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminToken(token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return parsed.role === 'admin' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.toLowerCase().startsWith('bearer ')) return undefined;
  return header.slice(7).trim();
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!verifyAdminToken(token)) {
    res.status(401).json({ error: 'Authentification administrateur requise.' });
    return;
  }
  next();
}

// --- TMDB Cache & Discovery ---
const tmdbPageCache = new Map<number, { items: AnimeSeries[]; fetchedAt: number }>();
const tmdbSearchCache = new Map<string, { items: AnimeSeries[]; fetchedAt: number }>();

async function fetchTmdbDiscoverPage(page: number): Promise<AnimeSeries[]> {
  const apiKey = process.env.TMDB_API_KEY?.trim();
  if (!apiKey) return [];
  const cached = tmdbPageCache.get(page);
  if (cached && Date.now() - cached.fetchedAt < 30 * 60 * 1000) {
    return cached.items;
  }
  const url = `https://api.themoviedb.org/3/discover/tv?api_key=${encodeURIComponent(
    apiKey
  )}&with_genres=16&with_original_language=ja&language=fr-FR&sort_by=popularity.desc&page=${page}`;
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5000);
    const res = await fetch(url, { signal: ac.signal });
    clearTimeout(timer);
    if (!res.ok) {
      sourceHealthState.tmdb.status = 'error';
      sourceHealthState.tmdb.lastHttpStatus = res.status;
      return [];
    }
    const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
    const mapped = (json.results || [])
      .map((item) => mapTmdbTvResultToSeries(item as Parameters<typeof mapTmdbTvResultToSeries>[0]))
      .filter((s): s is AnimeSeries => Boolean(s));
    sourceHealthState.tmdb.status = 'active';
    sourceHealthState.tmdb.lastOkAt = new Date().toISOString();
    sourceHealthState.tmdb.hitsCount++;
    tmdbPageCache.set(page, { items: mapped, fetchedAt: Date.now() });
    return mapped;
  } catch {
    return [];
  }
}

async function searchTmdbAnime(query: string): Promise<AnimeSeries[]> {
  const apiKey = process.env.TMDB_API_KEY?.trim();
  if (!apiKey || !query.trim()) return [];
  const norm = normalizeSearchText(query);
  const cached = tmdbSearchCache.get(norm);
  if (cached && Date.now() - cached.fetchedAt < 15 * 60 * 1000) {
    return cached.items;
  }
  const url = `https://api.themoviedb.org/3/search/tv?api_key=${encodeURIComponent(
    apiKey
  )}&language=fr-FR&query=${encodeURIComponent(query.trim())}`;
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5000);
    const res = await fetch(url, { signal: ac.signal });
    clearTimeout(timer);
    if (!res.ok) return [];
    const json = (await res.json()) as { results?: Array<Record<string, unknown>> };
    const mapped = (json.results || [])
      .filter(
        (r) =>
          Array.isArray(r.genre_ids) &&
          r.genre_ids.includes(16)
      )
      .map((item) => mapTmdbTvResultToSeries(item as Parameters<typeof mapTmdbTvResultToSeries>[0]))
      .filter((s): s is AnimeSeries => Boolean(s));
    tmdbSearchCache.set(norm, { items: mapped, fetchedAt: Date.now() });
    return mapped;
  } catch {
    return [];
  }
}

async function buildMergedCatalog(pagesCount = 3, searchQuery = ''): Promise<{
  items: AnimeSeries[];
  hasMoreTmdb: boolean;
}> {
  const seed = buildSeedCatalog();
  const safePages = Math.max(1, Math.min(10, pagesCount));
  const tmdbPages: AnimeSeries[][] = process.env.TMDB_API_KEY?.trim()
    ? await Promise.all(
        Array.from({ length: safePages }, (_, idx) => fetchTmdbDiscoverPage(idx + 1))
      )
    : [];
  const tmdbSearchItems = searchQuery.trim() ? await searchTmdbAnime(searchQuery) : [];

  const combined = groupAnimeSeasons([...seed, ...tmdbPages.flat(), ...tmdbSearchItems]);
  const withOverrides = mergeOverridesIntoCatalog(combined, memoryStore.getOverrides());
  const fp = getSourcesFingerprint();

  const annotated = withOverrides.map((series) => {
    const avail = memoryStore.getAvailability(series.id, undefined, fp);
    const rememberedLabel =
      memoryStore.getRememberedSeriesPlayerLabel(series.id, series.defaultLang, 1) ||
      series.rememberedPlayerLabel;

    if (!avail) {
      return {
        ...series,
        rememberedPlayerLabel: rememberedLabel,
      };
    }

    const vfCount = Math.max(series.vfEpisodesCount, avail.vfEpisodesCount || 0);
    const vostfrCount = Math.max(series.vostfrEpisodesCount, avail.vostfrEpisodesCount || 0);
    const hasOverrideLinks = Boolean(memoryStore.getOverride(series.id));

    return {
      ...series,
      hasVf: series.hasVf || vfCount > 0,
      hasVostfr: series.hasVostfr || vostfrCount > 0,
      vfEpisodesCount: vfCount,
      vostfrEpisodesCount: vostfrCount,
      isAvailable: hasOverrideLinks ? true : avail.available,
      availabilityMessage:
        avail.available || hasOverrideLinks
          ? undefined
          : sanitizeVisitorMessage(avail.reason),
      rememberedPlayerLabel: rememberedLabel,
    };
  });

  return {
    items: annotated,
    hasMoreTmdb: Boolean(process.env.TMDB_API_KEY?.trim()) && safePages < 10,
  };
}

// --- Stealth Fetch for Configured Sources ---
async function fetchHtmlWithStealth(
  url: string,
  options?: {
    referer?: string;
    cookie?: string;
    userAgent?: string;
    seedIndex?: number;
    timeoutMs?: number;
  }
): Promise<{
  ok: boolean;
  status: number;
  html: string;
  antiBot: boolean;
  latencyMs: number;
}> {
  if (!isSafePublicHttpUrl(url)) {
    return { ok: false, status: 400, html: '', antiBot: false, latencyMs: 0 };
  }
  const started = Date.now();
  const stealth = pickStealthHeaders(options?.seedIndex ?? 0, options?.referer);
  const headers: Record<string, string> = {
    ...stealth,
    ...(options?.userAgent ? { 'User-Agent': options.userAgent } : {}),
    ...(options?.cookie ? { Cookie: options.cookie } : {}),
  };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), options?.timeoutMs ?? 6500);
  try {
    const res = await fetch(url, {
      headers,
      redirect: 'follow',
      signal: ac.signal,
    });
    const html = await res.text();
    const latencyMs = Date.now() - started;
    const antiBot = detectAntiBotChallenge(res.status, html);
    return { ok: res.ok && !antiBot, status: res.status, html, antiBot, latencyMs };
  } catch {
    return {
      ok: false,
      status: 0,
      html: '',
      antiBot: false,
      latencyMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function resolveFromLiveSources(opts: {
  series: AnimeSeries;
  seasonNumber: number;
  episodeNumber: number;
  lang: LanguageMode;
  intent: 'watch' | 'download';
  hostIndex?: number;
  excludePlayerLabel?: string;
}): Promise<{
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  url: string;
  referer?: string;
  playerLabel: string;
  quality: string;
  nativeHeight?: number;
  durationSec?: number;
  sourceOrigin: 'source1' | 'source2' | 'source3';
  qualities: Array<{ quality: string; url: string; referer?: string }>;
  allWorkingIframes: Array<{
    url: string;
    playerLabel: string;
    hostIndex: number;
    format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
    quality: string;
    source: 'source1' | 'source2' | 'source3';
    lastWorkedAt: string;
  }>;
} | null> {
  const effectiveSlots = getEffectiveSources();
  if (effectiveSlots.length === 0) return null;

  const scoped = scopeSeriesToSeason(opts.series, opts.seasonNumber);
  const watchOnlyExclusions =
    opts.intent === 'download'
      ? memoryStore.getWatchOnlyHostsForEpisode(
          opts.series.id,
          opts.lang,
          opts.episodeNumber,
          opts.seasonNumber
        )
      : [];

  const candidates: Array<{
    source: 'source1' | 'source2' | 'source3';
    sourceStatus: 'live_mp4' | 'live_embed';
    format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
    url: string;
    referer?: string;
    playerLabel: string;
    quality: string;
    nativeHeight?: number;
    durationSec?: number;
    qualitiesCount: number;
    hostsCount: number;
    hasDirectDownload: boolean;
    qualities: Array<{ quality: string; url: string; referer?: string }>;
  }> = [];

  const collectedIframes: Array<{
    url: string;
    playerLabel: string;
    hostIndex: number;
    format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
    quality: string;
    source: 'source1' | 'source2' | 'source3';
    lastWorkedAt: string;
  }> = [];

  for (const slot of effectiveSlots) {
    const slotKey = slot.slotKey;
    const engine = slot.effectiveEngine;
    const baseUrl = slot.baseUrl;
    const health = sourceHealthState[slotKey];

    try {
      if (engine === 'source1') {
        const seriesPath =
          opts.lang === 'VF'
            ? scoped.vfPath || `/anime/${scoped.slug}-vf/`
            : scoped.vostfrPath || `/anime/${scoped.slug}/`;
        const pageUrl = `${baseUrl}${seriesPath.startsWith('/') ? '' : '/'}${seriesPath}`;
        const pageRes = await fetchHtmlWithStealth(pageUrl, {
          cookie: slot.cookie,
          userAgent: slot.userAgent,
          referer: `${baseUrl}/`,
        });
        health.lastCheckedAt = new Date().toISOString();
        health.lastHttpStatus = pageRes.status;
        health.latencyMs = pageRes.latencyMs;
        if (pageRes.antiBot) {
          health.status = 'antibot';
          continue;
        }
        if (!pageRes.ok) continue;
        health.status = 'active';
        health.lastOkAt = new Date().toISOString();
        health.hitsCount++;

        const eps = parseMadaraEpisodesHtml(pageRes.html);
        const epMatch = eps.find((e) => e.number === opts.episodeNumber);
        const epUrl =
          epMatch?.href ||
          `${pageUrl.replace(/\/+$/, '')}/episode-${String(opts.episodeNumber).padStart(2, '0')}/`;
        const epRes = await fetchHtmlWithStealth(epUrl, {
          cookie: slot.cookie,
          userAgent: slot.userAgent,
          referer: pageUrl,
        });
        if (!epRes.ok) continue;

        const hosts = parseMadaraHostsHtml(epRes.html);
        const embedUrls = extractKnownEmbedUrlsFromHtml(epRes.html, epUrl);
        for (let i = 0; i < embedUrls.length; i++) {
          const emb = embedUrls[i];
          const label = hosts[i]?.label || `Lecteur ${i + 1}`;
          if (opts.excludePlayerLabel && label === opts.excludePlayerLabel) continue;
          if (isHostExcludedForEpisode(label, watchOnlyExclusions)) continue;
          if (isHostExcludedForEpisode(emb, watchOnlyExclusions)) continue;

          const embRes = await fetchHtmlWithStealth(emb, {
            referer: epUrl,
            userAgent: slot.userAgent,
          });
          const extracted = embRes.ok ? extractEmbedMediaStreams(emb, embRes.html) : null;
          if (extracted && extracted.options.length > 0) {
            const top = extracted.options[0];
            collectedIframes.push({
              url: emb,
              playerLabel: label,
              hostIndex: i,
              format: extracted.format,
              quality: top.quality,
              source: slotKey,
              lastWorkedAt: new Date().toISOString(),
            });
            candidates.push({
              source: slotKey,
              sourceStatus: 'live_mp4',
              format: extracted.format,
              url: top.url,
              referer: emb,
              playerLabel: label,
              quality: top.quality,
              qualitiesCount: extracted.options.length,
              hostsCount: embedUrls.length,
              hasDirectDownload: true,
              qualities: extracted.options.map((o) => ({
                quality: o.quality,
                url: o.url,
                referer: emb,
              })),
            });
          } else {
            collectedIframes.push({
              url: emb,
              playerLabel: label,
              hostIndex: i,
              format: 'EMBED',
              quality: 'HD',
              source: slotKey,
              lastWorkedAt: new Date().toISOString(),
            });
            candidates.push({
              source: slotKey,
              sourceStatus: 'live_embed',
              format: 'EMBED',
              url: emb,
              referer: epUrl,
              playerLabel: label,
              quality: 'HD',
              qualitiesCount: 1,
              hostsCount: embedUrls.length,
              hasDirectDownload: false,
              qualities: [],
            });
          }
        }
      } else if (engine === 'source2') {
        const s2Path =
          opts.lang === 'VF'
            ? scoped.source2VfPath || `/catalogue/${scoped.slug}/saison${opts.seasonNumber}/vf/`
            : scoped.source2VostfrPath ||
              `/catalogue/${scoped.slug}/saison${opts.seasonNumber}/vostfr/`;
        const seasonUrl = `${baseUrl}${s2Path.startsWith('/') ? '' : '/'}${s2Path}`;
        const seasonRes = await fetchHtmlWithStealth(seasonUrl, {
          cookie: slot.cookie,
          userAgent: slot.userAgent,
          referer: `${baseUrl}/`,
        });
        health.lastCheckedAt = new Date().toISOString();
        health.lastHttpStatus = seasonRes.status;
        if (seasonRes.antiBot) {
          health.status = 'antibot';
          continue;
        }
        if (!seasonRes.ok) continue;
        health.status = 'active';
        health.lastOkAt = new Date().toISOString();
        health.hitsCount++;

        const epsUrl = `${seasonUrl.replace(/\/+$/, '')}/episodes.js`;
        const epsJsRes = await fetchHtmlWithStealth(epsUrl, {
          cookie: slot.cookie,
          userAgent: slot.userAgent,
          referer: seasonUrl,
        });
        const embedUrls = Source2Parser.extractEpisodeEmbeds(
          `${seasonRes.html}\n${epsJsRes.ok ? epsJsRes.html : ''}`,
          opts.episodeNumber,
          seasonUrl
        );
        for (let i = 0; i < embedUrls.length; i++) {
          const emb = embedUrls[i];
          const label = `Lecteur ${i + 1}`;
          if (opts.excludePlayerLabel && label === opts.excludePlayerLabel) continue;
          if (isHostExcludedForEpisode(emb, watchOnlyExclusions)) continue;
          const embRes = await fetchHtmlWithStealth(emb, {
            referer: seasonUrl,
            userAgent: slot.userAgent,
          });
          const extracted = embRes.ok ? extractEmbedMediaStreams(emb, embRes.html) : null;
          if (extracted && extracted.options.length > 0) {
            const top = extracted.options[0];
            collectedIframes.push({
              url: emb,
              playerLabel: label,
              hostIndex: i,
              format: extracted.format,
              quality: top.quality,
              source: slotKey,
              lastWorkedAt: new Date().toISOString(),
            });
            candidates.push({
              source: slotKey,
              sourceStatus: 'live_mp4',
              format: extracted.format,
              url: top.url,
              referer: emb,
              playerLabel: label,
              quality: top.quality,
              qualitiesCount: extracted.options.length,
              hostsCount: embedUrls.length,
              hasDirectDownload: true,
              qualities: extracted.options.map((o) => ({
                quality: o.quality,
                url: o.url,
                referer: emb,
              })),
            });
          } else {
            collectedIframes.push({
              url: emb,
              playerLabel: label,
              hostIndex: i,
              format: 'EMBED',
              quality: 'HD',
              source: slotKey,
              lastWorkedAt: new Date().toISOString(),
            });
            candidates.push({
              source: slotKey,
              sourceStatus: 'live_embed',
              format: 'EMBED',
              url: emb,
              referer: seasonUrl,
              playerLabel: label,
              quality: 'HD',
              qualitiesCount: 1,
              hostsCount: embedUrls.length,
              hasDirectDownload: false,
              qualities: [],
            });
          }
        }
      } else if (engine === 'source3') {
        const s3Path =
          opts.lang === 'VF'
            ? scoped.source3VfPath || `/anime/${scoped.slug}/`
            : scoped.source3VostfrPath || `/anime/${scoped.slug}/`;
        const pageUrl = `${baseUrl}${s3Path.startsWith('/') ? '' : '/'}${s3Path}`;
        const pageRes = await fetchHtmlWithStealth(pageUrl, {
          cookie: slot.cookie,
          userAgent: slot.userAgent,
          referer: `${baseUrl}/`,
        });
        health.lastCheckedAt = new Date().toISOString();
        health.lastHttpStatus = pageRes.status;
        if (pageRes.antiBot) {
          health.status = 'antibot';
          continue;
        }
        if (!pageRes.ok) continue;
        health.status = 'active';
        health.lastOkAt = new Date().toISOString();
        health.hitsCount++;

        const eps = Source3Parser.parseEpisodes(pageRes.html, baseUrl);
        const epMatch = eps.find(
          (e) =>
            e.number === opts.episodeNumber &&
            (e.seasonNumber || 1) === opts.seasonNumber
        );
        if (!epMatch) continue;
        const epRes = await fetchHtmlWithStealth(epMatch.url, {
          cookie: slot.cookie,
          userAgent: slot.userAgent,
          referer: pageUrl,
        });
        if (!epRes.ok) continue;

        const streams = Source3Parser.extractStreams(epRes.html, epMatch.url);
        for (let i = 0; i < streams.length; i++) {
          const st = streams[i];
          if (opts.excludePlayerLabel && st.label === opts.excludePlayerLabel) continue;
          if (isHostExcludedForEpisode(st.url, watchOnlyExclusions)) continue;
          collectedIframes.push({
            url: st.url,
            playerLabel: st.label,
            hostIndex: i,
            format: st.format,
            quality: st.quality || '720P',
            source: slotKey,
            lastWorkedAt: new Date().toISOString(),
          });
          candidates.push({
            source: slotKey,
            sourceStatus: st.format === 'EMBED' ? 'live_embed' : 'live_mp4',
            format: st.format,
            url: st.url,
            referer: epMatch.url,
            playerLabel: st.label,
            quality: st.quality || '720P',
            nativeHeight: st.nativeHeight,
            qualitiesCount: 1,
            hostsCount: streams.length,
            hasDirectDownload: st.isDirectDownload || st.format === 'HLS',
            qualities: [{ quality: st.quality || '720P', url: st.url, referer: epMatch.url }],
          });
        }
      }
    } catch {
      health.status = 'error';
    }
  }

  if (candidates.length === 0) return null;

  const filtered =
    opts.intent === 'download'
      ? candidates.filter((c) => c.format !== 'EMBED')
      : candidates;
  const pool = filtered.length > 0 ? filtered : candidates;
  const winner = selectBestSourceResolution(pool);
  if (!winner) return null;

  sourceHealthState[winner.source].episodesResolvedCount++;

  return {
    format: winner.format,
    url: winner.url,
    referer: winner.referer,
    playerLabel: winner.playerLabel,
    quality: winner.quality,
    nativeHeight: winner.nativeHeight,
    durationSec: winner.durationSec,
    sourceOrigin: winner.source,
    qualities: winner.qualities,
    allWorkingIframes: collectedIframes,
  };
}

function createDemoResolvedResponse(
  series: AnimeSeries,
  seasonNumber: number,
  episodeNumber: number,
  lang: LanguageMode
): ResolveResponse {
  pruneExpiredTokens();
  const token = crypto.randomBytes(12).toString('hex');
  const streamUrl = `/api/stream-proxy/${token}`;
  const downloadUrl = `/api/stream-proxy/${token}?download=1`;
  const qualities: QualityOption[] = [
    {
      quality: '720P',
      label: '720P · MP4',
      streamUrl,
      downloadUrl,
      isAutoConverted: false,
    },
  ];
  streamTokens.set(token, {
    token,
    animeId: series.id,
    animeTitle: series.title,
    seasonNumber,
    episodeNumber,
    lang,
    format: 'MP4',
    quality: '720P',
    isLocalDemo: true,
    targetUrl: DEMO_VIDEO_PATH,
    qualities: [{ quality: '720P', url: DEMO_VIDEO_PATH }],
    createdAt: Date.now(),
  });
  return {
    token,
    animeId: series.id,
    animeTitle: series.title,
    seasonNumber,
    episodeNumber,
    lang,
    playerLabel: 'LECTEUR HD',
    format: 'MP4',
    quality: '720P',
    streamUrl,
    downloadUrl,
    hasDirectDownload: true,
    availableHosts: [{ index: 0, label: 'LECTEUR HD' }],
    selectedHostIndex: 0,
    fallbackHostIndices: [],
    availableQualities: qualities,
    selectedQuality: '720P',
    isLiveSource: false,
    isAvailable: true,
    sourceOrigin: 'demo',
    durationSec: 15,
    sourceStatus: 'fallback_demo',
  };
}

async function resolveEpisodeForPlayback(params: {
  series: AnimeSeries;
  seasonNumber: number;
  episodeNumber: number;
  lang: LanguageMode;
  intent: 'watch' | 'download';
  hostIndex?: number;
  excludePlayerLabel?: string;
  forceReverify?: boolean;
}): Promise<ResolveResponse> {
  const { series, seasonNumber, episodeNumber, lang, intent } = params;
  pruneExpiredTokens();

  // 1. Check Admin Manual Override link for (seasonNumber, episodeNumber, lang)
  const override = memoryStore.getOverride(series.id);
  const overrideLinks = lang === 'VF' ? override?.vfEpisodes : override?.vostfrEpisodes;
  const matchedOverride = overrideLinks?.find(
    (ep) => (ep.seasonNumber || 1) === seasonNumber && ep.episodeNumber === episodeNumber
  );
  if (matchedOverride && isSafePublicHttpUrl(matchedOverride.url)) {
    const isHls = isHlsStreamUrl(matchedOverride.url);
    const format = isHls
      ? 'HLS'
      : /\.(mp4|webm|mkv|mov)(?:\?|$)/i.test(matchedOverride.url)
      ? 'MP4'
      : 'EMBED';
    const token = crypto.randomBytes(12).toString('hex');
    const streamUrl =
      format === 'HLS'
        ? `/api/hls-proxy/${token}`
        : format === 'MP4'
        ? `/api/stream-proxy/${token}`
        : matchedOverride.url;
    const downloadUrl = `/api/stream-proxy/${token}?download=1`;

    streamTokens.set(token, {
      token,
      animeId: series.id,
      animeTitle: series.title,
      seasonNumber,
      episodeNumber,
      lang,
      format,
      quality: '720P',
      isLocalDemo: false,
      targetUrl: matchedOverride.url,
      qualities: [{ quality: '720P', url: matchedOverride.url }],
      createdAt: Date.now(),
    });

    memoryStore.saveWorkingPlayer({
      animeId: series.id,
      seasonNumber,
      lang,
      episodeNumber,
      hostIndex: 0,
      playerLabel: matchedOverride.label || 'Lien Admin',
      format,
      quality: '720P',
      source: 'source1',
    });

    return {
      token,
      animeId: series.id,
      animeTitle: series.title,
      seasonNumber,
      episodeNumber,
      lang,
      playerLabel: matchedOverride.label || 'Lien Admin',
      format,
      quality: '720P',
      streamUrl,
      downloadUrl,
      directUrl: format !== 'EMBED' ? matchedOverride.url : undefined,
      embedUrl: format === 'EMBED' ? matchedOverride.url : undefined,
      hasDirectDownload: format !== 'EMBED',
      availableHosts: [{ index: 0, label: matchedOverride.label || 'Lien Admin' }],
      selectedHostIndex: 0,
      availableQualities:
        format === 'EMBED'
          ? []
          : [
              {
                quality: '720P',
                label: `720P · ${format}`,
                streamUrl,
                downloadUrl,
                directUrl: matchedOverride.url,
                isAutoConverted: false,
              },
            ],
      selectedQuality: '720P',
      isLiveSource: true,
      isAvailable: true,
      sourceOrigin: 'admin',
      sourceStatus: format === 'EMBED' ? 'live_embed' : 'live_mp4',
    };
  }

  // 2. Anti-doublon DB-first : retourner immédiatement si un flux valide existe déjà en base
  // (sauf demande forcée, exclusion explicite de lecteur, ou signalement utilisateur en attente)
  const sourceCfg = memoryStore.getSourceConfig();
  const hasPendingBrokenReport = memoryStore.hasPendingBrokenReportForEpisode(
    series.id,
    lang,
    episodeNumber
  );
  const storedIframes = memoryStore.getRememberedWorkingIframes(
    series.id,
    lang,
    episodeNumber,
    seasonNumber
  );

  if (
    !params.forceReverify &&
    !params.excludePlayerLabel &&
    !hasPendingBrokenReport &&
    sourceCfg.storedIframesMode !== 'off' &&
    storedIframes.length > 0
  ) {
    const validStored = storedIframes.filter(
      (m) => isSafePublicHttpUrl(m.url) && !isIgnoredVideoHost(m.url)
    );
    const chosenStored =
      params.hostIndex !== undefined && validStored[params.hostIndex]
        ? validStored[params.hostIndex]
        : intent === 'download'
        ? validStored.find((m) => m.format === 'MP4' || m.format === 'HLS' || m.format === 'VIDEO')
        : validStored.find((m) => m.format === 'MP4' || m.format === 'HLS' || m.format === 'VIDEO') ||
          (sourceCfg.storedIframesMode === 'prefer' ? validStored[0] : undefined);

    if (chosenStored) {
      const token = crypto.randomBytes(12).toString('hex');
      const detectedFmt: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED' =
        chosenStored.format === 'HLS' || isHlsStreamUrl(chosenStored.url)
          ? 'HLS'
          : chosenStored.format === 'MP4' || chosenStored.format === 'VIDEO'
          ? chosenStored.format
          : 'EMBED';
      const quality = chosenStored.quality || '720P';
      const availableHosts = validStored.map((m, idx) => ({
        index: idx,
        label: m.playerLabel,
        source: m.source,
      }));
      const selectedHostIdx = Math.max(0, validStored.indexOf(chosenStored));

      if (detectedFmt !== 'EMBED') {
        const streamUrl =
          detectedFmt === 'HLS' ? `/api/hls-proxy/${token}` : `/api/stream-proxy/${token}`;
        const downloadUrl = `/api/stream-proxy/${token}?download=1`;
        streamTokens.set(token, {
          token,
          animeId: series.id,
          animeTitle: series.title,
          seasonNumber,
          episodeNumber,
          lang,
          format: detectedFmt,
          quality,
          isLocalDemo: false,
          targetUrl: chosenStored.url,
          qualities: [{ quality, url: chosenStored.url }],
          createdAt: Date.now(),
        });

        return {
          token,
          animeId: series.id,
          animeTitle: series.title,
          seasonNumber,
          episodeNumber,
          lang,
          playerLabel: chosenStored.playerLabel,
          format: detectedFmt,
          quality,
          streamUrl,
          downloadUrl,
          directUrl: chosenStored.url,
          hasDirectDownload: true,
          availableHosts,
          selectedHostIndex: selectedHostIdx,
          availableQualities: [
            {
              quality,
              label: `${quality} · ${detectedFmt}`,
              streamUrl,
              downloadUrl,
              directUrl: chosenStored.url,
              isAutoConverted: false,
            },
          ],
          selectedQuality: quality,
          isLiveSource: true,
          isAvailable: true,
          fromMemory: true,
          sourceOrigin: chosenStored.source || 'source1',
          sourceStatus: 'live_mp4',
        };
      }

      if (intent === 'watch') {
        return {
          token,
          animeId: series.id,
          animeTitle: series.title,
          seasonNumber,
          episodeNumber,
          lang,
          playerLabel: chosenStored.playerLabel,
          format: 'EMBED',
          quality: quality || 'HD',
          streamUrl: chosenStored.url,
          downloadUrl: '',
          embedUrl: chosenStored.url,
          hasDirectDownload: false,
          availableHosts,
          selectedHostIndex: selectedHostIdx,
          availableQualities: [],
          isLiveSource: true,
          isAvailable: true,
          fromMemory: true,
          sourceOrigin: chosenStored.source || 'source1',
          sourceStatus: 'live_embed',
        };
      }
    }
  }

  // 3. Query live configured sources
  const liveResolved = await resolveFromLiveSources({
    series,
    seasonNumber,
    episodeNumber,
    lang,
    intent,
    hostIndex: params.hostIndex,
    excludePlayerLabel: params.excludePlayerLabel,
  });

  if (liveResolved) {
    const token = crypto.randomBytes(12).toString('hex');
    const qualityChoices = buildDownloadQualityChoices(
      liveResolved.qualities.map((q) => ({ quality: q.quality })),
      liveResolved.nativeHeight
    );
    const availableQualities: QualityOption[] =
      liveResolved.format === 'EMBED'
        ? []
        : (qualityChoices.length > 0 ? qualityChoices : [{ quality: liveResolved.quality || '720P', label: liveResolved.quality || '720P', isAutoConverted: false }]).map(
            (q) => {
              const matchingLive = liveResolved.qualities.find(
                (lq) => lq.quality.toUpperCase() === q.quality.toUpperCase()
              );
              const candidateDirect = matchingLive?.url || liveResolved.url;
              return {
                quality: q.quality,
                label: `${q.quality} · ${liveResolved.format}`,
                streamUrl:
                  liveResolved.format === 'HLS'
                    ? `/api/hls-proxy/${token}?q=${encodeURIComponent(q.quality)}`
                    : `/api/stream-proxy/${token}?q=${encodeURIComponent(q.quality)}`,
                downloadUrl: `/api/stream-proxy/${token}?download=1&q=${encodeURIComponent(q.quality)}`,
                directUrl: isSafePublicHttpUrl(candidateDirect) ? candidateDirect : undefined,
                isAutoConverted: false,
              };
            }
          );

    const streamUrl =
      liveResolved.format === 'EMBED'
        ? liveResolved.url
        : availableQualities[0]?.streamUrl || `/api/stream-proxy/${token}`;
    const downloadUrl =
      availableQualities[0]?.downloadUrl || `/api/stream-proxy/${token}?download=1`;
    const directUrl =
      liveResolved.format !== 'EMBED'
        ? availableQualities[0]?.directUrl ||
          (isSafePublicHttpUrl(liveResolved.url) ? liveResolved.url : undefined)
        : undefined;

    streamTokens.set(token, {
      token,
      animeId: series.id,
      animeTitle: series.title,
      seasonNumber,
      episodeNumber,
      lang,
      format: liveResolved.format,
      quality: liveResolved.quality,
      isLocalDemo: false,
      targetUrl: liveResolved.url,
      referer: liveResolved.referer,
      qualities:
        liveResolved.qualities.length > 0
          ? liveResolved.qualities
          : [{ quality: liveResolved.quality, url: liveResolved.url, referer: liveResolved.referer }],
      createdAt: Date.now(),
    });

    memoryStore.saveWorkingPlayer({
      animeId: series.id,
      seasonNumber,
      lang,
      episodeNumber,
      hostIndex: 0,
      playerLabel: liveResolved.playerLabel,
      format: liveResolved.format,
      quality: liveResolved.quality,
      source: liveResolved.sourceOrigin,
      workingIframes:
        sourceCfg.storeIframesEnabled !== false ? liveResolved.allWorkingIframes : undefined,
    });

    if (liveResolved.format === 'EMBED') {
      memoryStore.saveWatchOnlyHostForEpisode({
        animeId: series.id,
        seasonNumber,
        lang,
        episodeNumber,
        playerLabel: liveResolved.playerLabel,
        embedUrl: liveResolved.url,
      });
    }

    return {
      token,
      animeId: series.id,
      animeTitle: series.title,
      seasonNumber,
      episodeNumber,
      lang,
      playerLabel: liveResolved.playerLabel,
      format: liveResolved.format,
      quality: liveResolved.quality,
      streamUrl,
      downloadUrl,
      directUrl,
      embedUrl: liveResolved.format === 'EMBED' ? liveResolved.url : undefined,
      hasDirectDownload: liveResolved.format !== 'EMBED',
      availableHosts: liveResolved.allWorkingIframes.map((w, idx) => ({
        index: idx,
        label: w.playerLabel,
        source: w.source,
      })),
      selectedHostIndex: 0,
      availableQualities,
      selectedQuality: availableQualities[0]?.quality || liveResolved.quality,
      isLiveSource: true,
      isAvailable: true,
      sourceOrigin: liveResolved.sourceOrigin,
      durationSec: liveResolved.durationSec,
      sourceStatus: liveResolved.format === 'EMBED' ? 'live_embed' : 'live_mp4',
    };
  }

  // 4. Fallback to Stored Iframes when external sources failed or were unavailable
  if (sourceCfg.storedIframesMode !== 'off' && storedIframes.length > 0) {
    const iframe = storedIframes[0];
    const token = crypto.randomBytes(12).toString('hex');
    return {
      token,
      animeId: series.id,
      animeTitle: series.title,
      seasonNumber,
      episodeNumber,
      lang,
      playerLabel: iframe.playerLabel,
      format: 'EMBED',
      quality: iframe.quality || 'HD',
      streamUrl: iframe.url,
      downloadUrl: '',
      embedUrl: iframe.url,
      hasDirectDownload: false,
      availableHosts: storedIframes.map((m, idx) => ({
        index: idx,
        label: m.playerLabel,
        source: m.source,
      })),
      selectedHostIndex: 0,
      availableQualities: [],
      isLiveSource: true,
      isAvailable: true,
      fromMemory: true,
      sourceOrigin: iframe.source || 'source1',
      sourceStatus: 'live_embed',
    };
  }

  // 5. Demo fallback for seeded / available catalog series when external sources are not configured
  if (series.isAvailable !== false) {
    return createDemoResolvedResponse(series, seasonNumber, episodeNumber, lang);
  }

  return {
    token: '',
    animeId: series.id,
    animeTitle: series.title,
    seasonNumber,
    episodeNumber,
    lang,
    playerLabel: '',
    format: 'EMBED',
    quality: '',
    streamUrl: '',
    downloadUrl: '',
    hasDirectDownload: false,
    isLiveSource: false,
    isAvailable: false,
    sourceStatus: 'unavailable',
    sourceMessage: sanitizeVisitorMessage(series.availabilityMessage),
  };
}

function serveLocalFileWithRange(
  filePath: string,
  req: Request,
  res: Response,
  downloadFilename?: string
): void {
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Média introuvable.' });
    return;
  }
  const stat = fs.statSync(filePath);
  const total = stat.size;
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Accept-Ranges', 'bytes');
  if (downloadFilename) {
    const safeName = downloadFilename.replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  }

  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d+)-(\d*)/);
    if (match) {
      const start = Number.parseInt(match[1], 10);
      const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
      if (start < total && start <= end) {
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
  }

  res.status(200);
  res.setHeader('Content-Length', String(total));
  fs.createReadStream(filePath).pipe(res);
}

// --- Background Swarm Worker ---
const catalogWorker = new BackgroundCatalogWorker({
  getSourcesFingerprint,
  isConfigured: () => getEffectiveSources().length > 0,
  shouldRequireStoredIframes: () =>
    memoryStore.getSourceConfig().storeIframesEnabled !== false,
  getCatalog: async () => (await buildMergedCatalog(3)).items,
  verifySeries: async (series, _botId, reportProgress) => {
    const hasPendingReport = memoryStore.hasAnyPendingBrokenReportForAnime(series.id);
    const alreadyValidInDb = memoryStore.hasValidEpisodeStreamInDb(
      series.id,
      series.defaultLang,
      1,
      1
    );
    const avail = memoryStore.getState().availability[series.id.trim().toLowerCase()];

    // Règle anti-doublon stricte : si un flux valide existe déjà en base et qu'aucun signalement
    // utilisateur n'est en attente, sauter immédiatement sans requête HTTP ni réécriture DB.
    if ((alreadyValidInDb || avail?.available) && !hasPendingReport) {
      reportProgress('Déjà présent en base (ignoré)', 1, 1);
      return {
        status: 'available',
        vfEpisodesCount: avail?.vfEpisodesCount ?? series.vfEpisodesCount,
        vostfrEpisodesCount: avail?.vostfrEpisodesCount ?? series.vostfrEpisodesCount,
        scannedEpisodesCount: avail?.scannedEpisodesCount ?? 1,
        downloadableEpisodesCount: 1,
      };
    }

    reportProgress('Vérification des épisodes', 1, 1);
    const resolved = await resolveEpisodeForPlayback({
      series,
      seasonNumber: 1,
      episodeNumber: 1,
      lang: series.defaultLang,
      intent: 'watch',
      forceReverify: hasPendingReport,
    });
    if (resolved.isLiveSource) {
      memoryStore.saveAvailability({
        animeId: series.id,
        title: series.title,
        available: true,
        vfEpisodesCount: series.vfEpisodesCount,
        vostfrEpisodesCount: series.vostfrEpisodesCount,
        sourcesFingerprint: getSourcesFingerprint(),
        checkedBy: 'worker',
        scanComplete: true,
      });
      return {
        status: 'available',
        vfEpisodesCount: series.vfEpisodesCount,
        vostfrEpisodesCount: series.vostfrEpisodesCount,
        scannedEpisodesCount: 1,
        downloadableEpisodesCount: resolved.hasDirectDownload ? 1 : 0,
        bestPlayerLabel: resolved.playerLabel,
        bestSource:
          resolved.sourceOrigin === 'source1' ||
          resolved.sourceOrigin === 'source2' ||
          resolved.sourceOrigin === 'source3'
            ? resolved.sourceOrigin
            : undefined,
        durationSec: resolved.durationSec,
      };
    }
    return {
      status: 'unavailable',
      vfEpisodesCount: 0,
      vostfrEpisodesCount: 0,
    };
  },
});

async function startServer() {
  await memoryStore.waitForInitialSync();
  syncHealthConfiguredFlags();

  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Healthcheck
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, status: 'ok', timestamp: new Date().toISOString() });
  });

  // Public Ad Config
  app.get('/api/ads/config', (_req, res) => {
    res.json(getDefaultAdConfig());
  });

  // Public Ad Media (demo video MP4)
  app.get('/api/ad-media', (req, res) => {
    serveLocalFileWithRange(DEMO_VIDEO_PATH, req, res);
  });

  // Public Site Highlights
  app.get('/api/site-highlights', async (_req, res) => {
    const { items: catalog } = await buildMergedCatalog(3);
    const announcements = memoryStore.getAnnouncements(true);
    const staffPicksData = memoryStore.getStaffPicks();
    const picksWithSeries = staffPicksData.items.map((pick) => ({
      ...pick,
      series: catalog.find((s) => s.id.toLowerCase() === pick.animeId.toLowerCase()),
    }));
    res.json({
      announcements,
      staffPicksTitle: staffPicksData.title,
      staffPicks: picksWithSeries,
    });
  });

  // Public Catalog
  app.get('/api/catalog', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const lang = typeof req.query.lang === 'string' ? req.query.lang.trim().toUpperCase() : 'ALL';
    const genre = typeof req.query.genre === 'string' ? req.query.genre.trim() : 'Tous';
    const sort = typeof req.query.sort === 'string' ? req.query.sort.trim() : 'default';
    const section = typeof req.query.section === 'string' ? req.query.section.trim() : '';
    const pages = Number.parseInt(String(req.query.pages || '3'), 10) || 3;

    const { items: allItems, hasMoreTmdb } = await buildMergedCatalog(pages, q);
    let filtered = allItems;

    if (q) {
      const normQ = normalizeSearchText(q);
      filtered = filtered.filter((item) => {
        const hay = normalizeSearchText(
          `${item.title} ${item.originalTitle || ''} ${item.slug.replace(/-/g, ' ')} ${item.genres.join(' ')}`
        );
        return hay.includes(normQ);
      });
    }

    if (lang === 'VF') {
      filtered = filtered.filter((item) => item.hasVf);
    } else if (lang === 'VOSTFR') {
      filtered = filtered.filter((item) => item.hasVostfr);
    }

    if (genre && genre !== 'Tous') {
      const normG = normalizeSearchText(genre);
      filtered = filtered.filter((item) =>
        item.genres.some((g) => normalizeSearchText(g) === normG)
      );
    }

    if (section === 'latest') {
      filtered = filtered
        .filter((item) => item.isLatest || item.year >= 2022)
        .sort((a, b) => b.year - a.year || b.rating - a.rating);
    } else if (sort === 'rating') {
      filtered = [...filtered].sort((a, b) => b.rating - a.rating || b.year - a.year);
    } else if (sort === 'recent') {
      filtered = [...filtered].sort((a, b) => b.year - a.year || b.rating - a.rating);
    } else if (sort === 'title') {
      filtered = [...filtered].sort((a, b) => a.title.localeCompare(b.title, 'fr'));
    }

    res.json({ items: filtered, hasMoreTmdb });
  });

  // Public Anime Detail
  app.get('/api/anime/:id', async (req, res) => {
    const idParam = decodeURIComponent(req.params.id).trim().toLowerCase();
    const { items } = await buildMergedCatalog(5);
    const series = items.find(
      (s) => s.id.toLowerCase() === idParam || s.slug.toLowerCase() === idParam
    );

    if (!series) {
      res.status(404).json({ error: "Cet animé n'est pas disponible." });
      return;
    }

    const baseDetail = buildSeedDetail(series);
    const override = memoryStore.getOverride(series.id);
    const storedSeasons = memoryStore.getStoredSeasonsDetailForAnime(series);

    // Ensure every season has episodes for VF/VOSTFR (merging stored, generated, and manual admin overrides)
    const seasonsMap = new Map<number, AnimeSeasonDetail>();
    for (const s of baseDetail.seasons || []) {
      seasonsMap.set(s.seasonNumber, s);
    }
    for (const ss of storedSeasons) {
      if (!seasonsMap.has(ss.seasonNumber)) {
        seasonsMap.set(ss.seasonNumber, ss);
      }
    }
    if (seasonsMap.size === 0) {
      seasonsMap.set(1, {
        seasonNumber: 1,
        label: 'Saison 1',
        slug: series.slug,
        hasVf: series.hasVf,
        hasVostfr: series.hasVostfr,
        vfEpisodesCount: series.vfEpisodesCount,
        vostfrEpisodesCount: series.vostfrEpisodesCount,
        episodesByLang: baseDetail.episodesByLang,
      });
    }

    const mergedSeasons: AnimeSeasonDetail[] = Array.from(seasonsMap.values())
      .sort((a, b) => a.seasonNumber - b.seasonNumber)
      .map((season) => {
        const baseVf =
          season.episodesByLang.VF.length > 0
            ? season.episodesByLang.VF
            : generateEpisodeList(season.slug || series.slug, 'VF', season.vfEpisodesCount || 12);
        const baseVost =
          season.episodesByLang.VOSTFR.length > 0
            ? season.episodesByLang.VOSTFR
            : generateEpisodeList(
                season.slug || series.slug,
                'VOSTFR',
                season.vostfrEpisodesCount || 12
              );
        const vfWithManual = mergeManualEpisodes(
          season.hasVf ? baseVf : [],
          override?.vfEpisodes || [],
          'VF',
          season.seasonNumber
        );
        const vostWithManual = mergeManualEpisodes(
          season.hasVostfr ? baseVost : [],
          override?.vostfrEpisodes || [],
          'VOSTFR',
          season.seasonNumber
        );
        return {
          ...season,
          hasVf: season.hasVf || vfWithManual.length > 0,
          hasVostfr: season.hasVostfr || vostWithManual.length > 0,
          vfEpisodesCount: vfWithManual.length,
          vostfrEpisodesCount: vostWithManual.length,
          episodesByLang: {
            VF: vfWithManual,
            VOSTFR: vostWithManual,
          },
        };
      });

    const detail: AnimeDetail = {
      ...baseDetail,
      seasons: mergedSeasons,
      seasonsCount: mergedSeasons.length,
      episodesByLang: mergedSeasons[0].episodesByLang,
    };
    res.json(detail);
  });

  // Resolve Single Episode
  app.post('/api/resolve', async (req, res) => {
    const body = (req.body || {}) as {
      animeId?: string;
      seasonNumber?: number;
      episodeNumber?: number;
      lang?: LanguageMode;
      hostIndex?: number;
      intent?: 'watch' | 'download';
      excludePlayerLabel?: string;
    };
    const animeId = String(body.animeId || '').trim().toLowerCase();
    const seasonNumber = Math.max(1, Number(body.seasonNumber) || 1);
    const episodeNumber = Math.max(1, Number(body.episodeNumber) || 1);
    const lang: LanguageMode = body.lang === 'VOSTFR' ? 'VOSTFR' : 'VF';
    const intent = body.intent === 'download' ? 'download' : 'watch';

    const { items } = await buildMergedCatalog(5);
    const series = items.find((s) => s.id.toLowerCase() === animeId || s.slug.toLowerCase() === animeId);
    if (!series) {
      res.status(404).json({
        token: '',
        animeId,
        animeTitle: animeId,
        episodeNumber,
        lang,
        playerLabel: '',
        format: 'EMBED',
        quality: '',
        streamUrl: '',
        downloadUrl: '',
        isLiveSource: false,
        isAvailable: false,
        sourceStatus: 'unavailable',
      });
      return;
    }

    const resolved = await resolveEpisodeForPlayback({
      series,
      seasonNumber,
      episodeNumber,
      lang,
      intent,
      hostIndex: body.hostIndex,
      excludePlayerLabel: body.excludePlayerLabel,
    });
    if (resolved.isAvailable === false) {
      res.status(404).json(resolved);
      return;
    }
    res.json(resolved);
  });

  // Batch Resolve (Multi-Bot Pool)
  app.post('/api/batch-resolve', async (req, res) => {
    const body = (req.body || {}) as {
      animeId?: string;
      seasonNumber?: number;
      lang?: LanguageMode;
      episodeNumbers?: number[];
    };
    const animeId = String(body.animeId || '').trim().toLowerCase();
    const seasonNumber = Math.max(1, Number(body.seasonNumber) || 1);
    const lang: LanguageMode = body.lang === 'VOSTFR' ? 'VOSTFR' : 'VF';
    const rawEpisodes = Array.isArray(body.episodeNumbers) ? body.episodeNumbers : [];
    const episodeNumbers = Array.from(
      new Set(
        rawEpisodes
          .map((n) => Math.floor(Number(n)))
          .filter((n) => Number.isFinite(n) && n >= 1 && n <= 5000)
      )
    ).slice(0, 24);

    const { items } = await buildMergedCatalog(5);
    const series = items.find((s) => s.id.toLowerCase() === animeId);
    if (!series || episodeNumbers.length === 0) {
      res.status(404).json({ error: 'Série ou épisodes introuvables.' });
      return;
    }

    const poolResult = await runDownloadBotPool({
      episodeNumbers,
      lang,
      maxLanes: 3,
      probeEpisode: async (epNum): Promise<BatchResolveEpisodeResult> => {
        const resolved = await resolveEpisodeForPlayback({
          series,
          seasonNumber,
          episodeNumber: epNum,
          lang,
          intent: 'download',
        });
        const downloadable = Boolean(
          resolved.isAvailable !== false &&
            resolved.hasDirectDownload !== false &&
            resolved.format !== 'EMBED' &&
            resolved.token
        );
        return {
          episodeNumber: epNum,
          lang,
          downloadable,
          token: resolved.token || undefined,
          downloadUrl: downloadable ? resolved.downloadUrl : undefined,
          streamUrl: resolved.streamUrl || undefined,
          playerLabel: resolved.playerLabel,
          quality: resolved.quality,
          format: resolved.format,
          sourceOrigin: resolved.sourceOrigin,
          reason: downloadable ? undefined : 'Lecture en ligne uniquement',
        };
      },
    });

    const downloadableCount = poolResult.results.filter((r) => r.downloadable).length;
    res.json({
      animeId: series.id,
      animeTitle: series.title,
      seasonNumber,
      lang,
      botsUsed: poolResult.botsUsed,
      downloadableCount,
      totalRequested: episodeNumbers.length,
      results: poolResult.results,
    });
  });

  // Download Preflight Check
  app.get('/api/download-check/:token', async (req, res) => {
    const token = req.params.token;
    const entry = streamTokens.get(token);
    if (!entry) {
      res.status(404).json({ error: 'Session de téléchargement expirée.' });
      return;
    }
    if (entry.isLocalDemo) {
      if (!fs.existsSync(DEMO_VIDEO_PATH)) {
        res.status(404).json({ error: 'Fichier média introuvable.' });
        return;
      }
      res.json({ ok: true });
      return;
    }

    const qParam = typeof req.query.q === 'string' ? req.query.q.toUpperCase() : '';
    const chosen = entry.qualities.find((q) => q.quality === qParam) || entry.qualities[0];
    const targetUrl = chosen?.url || entry.targetUrl;

    if (isHlsStreamUrl(targetUrl, entry.format)) {
      const check = await probeHlsStream(targetUrl, chosen?.referer || entry.referer);
      if (!check.ok) {
        res.status(422).json({ error: check.reason || 'Flux HLS indisponible.' });
        return;
      }
      res.json({ ok: true });
      return;
    }

    const check = await probeRemoteVideoStream(targetUrl, chosen?.referer || entry.referer);
    if (!check.ok) {
      res.status(422).json({ error: check.reason || 'Flux MP4 indisponible.' });
      return;
    }
    res.json({ ok: true });
  });

  // Stream / Download Proxy
  app.get('/api/stream-proxy/:token', async (req, res) => {
    const entry = streamTokens.get(req.params.token);
    if (!entry) {
      res.status(404).json({ error: 'Lien expiré.' });
      return;
    }
    const isDownload = req.query.download === '1';
    const qParam = typeof req.query.q === 'string' ? req.query.q.toUpperCase() : entry.quality;
    const seasonTag = entry.seasonNumber > 1 ? `-s${entry.seasonNumber}` : '';
    const filename = `${entry.animeId}${seasonTag}-ep-${String(entry.episodeNumber).padStart(
      3,
      '0'
    )}-${entry.lang.toLowerCase()}-${qParam.toLowerCase()}.mp4`;

    if (entry.isLocalDemo) {
      serveLocalFileWithRange(DEMO_VIDEO_PATH, req, res, isDownload ? filename : undefined);
      return;
    }

    const chosen = entry.qualities.find((q) => q.quality === qParam) || entry.qualities[0];
    const targetUrl = chosen?.url || entry.targetUrl;
    const referer = chosen?.referer || entry.referer;

    if (isDownload && isHlsStreamUrl(targetUrl, entry.format)) {
      const ok = await streamHlsAsMergedDownload(targetUrl, req, res, {
        referer,
        downloadFilename: filename,
        isDownload: true,
      });
      if (!ok && !res.headersSent) {
        res.status(502).json({ error: 'Impossible de fusionner le flux HLS.' });
      }
      return;
    }

    const streamed = await streamRemoteVideoResilient(targetUrl, req, res, {
      referer,
      downloadFilename: isDownload ? filename : undefined,
      isDownload,
    });
    if (!streamed && !res.headersSent) {
      res.status(502).json({ error: 'Flux vidéo indisponible.' });
    }
  });

  // HLS Proxy
  app.get('/api/hls-proxy/:token', async (req, res) => {
    const entry = streamTokens.get(req.params.token);
    if (!entry) {
      res.status(404).send('Token expiré');
      return;
    }
    const uParam = typeof req.query.u === 'string' ? req.query.u : '';
    const targetUrl = uParam || entry.targetUrl;
    if (!isSafePublicHttpUrl(targetUrl)) {
      res.status(400).send('URL invalide');
      return;
    }

    try {
      const upstream = await fetch(targetUrl, {
        headers: {
          ...pickStealthHeaders(0, entry.referer),
        },
      });
      if (!upstream.ok) {
        res.status(upstream.status).send('Erreur source HLS');
        return;
      }
      const ct = upstream.headers.get('content-type') || '';
      if (isHlsStreamUrl(targetUrl, undefined, ct)) {
        const text = await upstream.text();
        const rewritten = rewriteHlsPlaylistUrls(
          text,
          targetUrl,
          `/api/hls-proxy/${encodeURIComponent(entry.token)}`
        );
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.send(rewritten);
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (ct) res.setHeader('Content-Type', ct);
      res.send(buf);
    } catch {
      res.status(502).send('Erreur HLS');
    }
  });

  // Player Confirmation Memory
  app.post('/api/memory/player', (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const animeId = typeof body.animeId === 'string' ? body.animeId.trim() : '';
    const lang: LanguageMode = body.lang === 'VOSTFR' ? 'VOSTFR' : 'VF';
    const episodeNumber = Math.max(1, Number(body.episodeNumber) || 1);
    const seasonNumber = Math.max(1, Number(body.seasonNumber) || 1);
    if (!animeId) {
      res.status(400).json({ error: 'animeId requis' });
      return;
    }
    memoryStore.saveWorkingPlayer({
      animeId,
      seasonNumber,
      lang,
      episodeNumber,
      hostIndex: Number(body.hostIndex) || 0,
      playerLabel: String(body.playerLabel || 'Lecteur HD'),
      format:
        body.format === 'MP4' || body.format === 'HLS' || body.format === 'VIDEO'
          ? body.format
          : 'EMBED',
      quality: String(body.quality || '720P'),
      source:
        body.source === 'source1' || body.source === 'source2' || body.source === 'source3'
          ? body.source
          : undefined,
    });
    res.json({ ok: true });
  });

  // Extracteur média léger (fetch natif + parsing HTML uniquement, sans Puppeteer ni Chromium)
  app.post('/api/extract-media', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!isSafePublicHttpUrl(rawUrl)) {
      res.status(400).json({ error: 'URL HTTP/HTTPS publique invalide.' });
      return;
    }

    if (isIgnoredVideoHost(rawUrl)) {
      res.status(422).json({ error: 'Hébergeur non supporté pour l’extraction directe.' });
      return;
    }

    if (isHlsStreamUrl(rawUrl) || /\.(mp4|webm|mkv|mov)(?:\?|$)/i.test(rawUrl)) {
      const format = isHlsStreamUrl(rawUrl) ? 'HLS' : 'MP4';
      res.json({
        ok: true,
        streams: [
          {
            url: rawUrl,
            format,
            quality: '720P',
            label: `Flux direct (${format})`,
            isDirectDownload: true,
          },
        ],
      });
      return;
    }

    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 7000);
      const upstream = await fetch(rawUrl, {
        headers: pickStealthHeaders(0, rawUrl),
        redirect: 'follow',
        signal: ac.signal,
      }).finally(() => clearTimeout(timer));

      if (!upstream.ok) {
        res.status(422).json({ error: `Page inaccessible (HTTP ${upstream.status}).` });
        return;
      }

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('video/') || contentType.includes('mpegurl')) {
        const format = contentType.includes('mpegurl') ? 'HLS' : 'MP4';
        res.json({
          ok: true,
          streams: [
            {
              url: rawUrl,
              format,
              quality: '720P',
              label: `Flux média (${format})`,
              isDirectDownload: true,
            },
          ],
        });
        return;
      }

      const text = (await upstream.text()).slice(0, 2 * 1024 * 1024);
      const collected: Array<{
        url: string;
        format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
        quality: string;
        label: string;
        isDirectDownload: boolean;
      }> = [];
      const seenUrls = new Set<string>();
      const pushStream = (item: {
        url: string;
        format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
        quality: string;
        label: string;
        isDirectDownload: boolean;
      }) => {
        if (!isSafePublicHttpUrl(item.url) || isIgnoredVideoHost(item.url) || seenUrls.has(item.url)) {
          return;
        }
        seenUrls.add(item.url);
        collected.push(item);
      };

      const direct = extractDirectMediaUrlsFromHtml(text);
      for (const d of direct) {
        pushStream({
          url: d.url,
          format: d.format,
          quality: d.quality || '720P',
          label: `${d.format} · ${d.quality || '720P'}`,
          isDirectDownload: true,
        });
      }

      const embedExtracted = extractEmbedMediaStreams(rawUrl, text);
      if (embedExtracted) {
        for (const opt of embedExtracted.options) {
          pushStream({
            url: opt.url,
            format: embedExtracted.format,
            quality: opt.quality || '720P',
            label: `${embedExtracted.format} · ${opt.quality || '720P'}`,
            isDirectDownload: true,
          });
        }
      }

      const s3Streams = Source3Parser.extractStreams(text, rawUrl);
      for (const st of s3Streams) {
        pushStream({
          url: st.url,
          format: st.format,
          quality: st.quality || '720P',
          label: st.label,
          isDirectDownload: st.isDirectDownload || st.format === 'HLS' || st.format === 'MP4',
        });
      }

      const embeds = extractKnownEmbedUrlsFromHtml(text, rawUrl).slice(0, 3);
      for (let i = 0; i < embeds.length; i++) {
        const embUrl = embeds[i];
        if (!isSafePublicHttpUrl(embUrl) || isIgnoredVideoHost(embUrl)) continue;
        const embHtml = await fetchHtmlWithStealth(embUrl, { referer: rawUrl, timeoutMs: 4500 });
        if (embHtml.ok) {
          const parsedEmb = extractEmbedMediaStreams(embUrl, embHtml.html);
          if (parsedEmb) {
            for (const opt of parsedEmb.options) {
              pushStream({
                url: opt.url,
                format: parsedEmb.format,
                quality: opt.quality || '720P',
                label: `Lecteur ${i + 1} · ${parsedEmb.format} ${opt.quality || ''}`.trim(),
                isDirectDownload: true,
              });
            }
          }
        }
      }

      if (collected.length === 0) {
        res.status(404).json({ error: 'Aucun flux MP4 ou HLS détecté sur cette page.' });
        return;
      }

      res.json({ ok: true, streams: collected.slice(0, 10) });
    } catch {
      res.status(502).json({ error: 'Erreur lors de l’analyse du lien média.' });
    }
  });

  // Contribution collaborative client (épisode absent de la base uniquement)
  const contributeRateLimitMap = new Map<string, number[]>();
  app.post('/api/streams/contribute', (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
    const now = Date.now();
    if (contributeRateLimitMap.size > 500) {
      contributeRateLimitMap.clear();
    }
    const hits = (contributeRateLimitMap.get(clientIp) || []).filter((ts) => now - ts < 60_000);
    if (hits.length >= 20) {
      res.status(429).json({ error: 'Trop de soumissions récentes. Patientez une minute.' });
      return;
    }
    hits.push(now);
    contributeRateLimitMap.set(clientIp, hits);

    const body = (req.body || {}) as {
      animeId?: string;
      animeTitle?: string;
      seasonNumber?: number;
      episodeNumber?: number;
      lang?: LanguageMode;
      streams?: Array<{
        url?: string;
        playerLabel?: string;
        format?: string;
        quality?: string;
      }>;
    };

    const animeId = typeof body.animeId === 'string' ? body.animeId.trim().toLowerCase() : '';
    const seasonNumber = Math.max(1, Math.floor(Number(body.seasonNumber) || 1));
    const episodeNumber = Math.max(1, Math.floor(Number(body.episodeNumber) || 1));
    const lang: LanguageMode = body.lang === 'VOSTFR' ? 'VOSTFR' : 'VF';
    if (!animeId || !Array.isArray(body.streams) || body.streams.length === 0) {
      res.status(400).json({ error: 'Paramètres de flux invalides.' });
      return;
    }

    const hasPendingReport = memoryStore.hasPendingBrokenReportForEpisode(
      animeId,
      lang,
      episodeNumber
    );
    if (
      memoryStore.hasValidEpisodeStreamInDb(animeId, lang, episodeNumber, seasonNumber) &&
      !hasPendingReport
    ) {
      res.json({ ok: true, skipped: true, reason: 'already_present' });
      return;
    }

    const validMirrors = body.streams
      .filter(
        (s) =>
          typeof s?.url === 'string' &&
          isSafePublicHttpUrl(s.url.trim()) &&
          !isIgnoredVideoHost(s.url.trim())
      )
      .slice(0, 6)
      .map((s, idx) => {
        const cleanUrl = s.url!.trim();
        const fmt: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED' =
          s.format === 'HLS' || isHlsStreamUrl(cleanUrl)
            ? 'HLS'
            : s.format === 'MP4' || /\.(mp4|webm|mkv|mov)(?:\?|$)/i.test(cleanUrl)
            ? 'MP4'
            : s.format === 'VIDEO'
            ? 'VIDEO'
            : 'EMBED';
        return {
          url: cleanUrl,
          playerLabel:
            typeof s.playerLabel === 'string' && s.playerLabel.trim()
              ? s.playerLabel.trim().slice(0, 60)
              : `Lecteur ${idx + 1}`,
          hostIndex: idx,
          format: fmt,
          quality:
            typeof s.quality === 'string' && s.quality.trim()
              ? s.quality.trim().toUpperCase().slice(0, 12)
              : '720P',
          source: 'source1' as const,
          lastWorkedAt: new Date().toISOString(),
        };
      });

    if (validMirrors.length === 0) {
      res.status(400).json({ error: 'Aucun flux valide soumis.' });
      return;
    }

    const primary =
      validMirrors.find((m) => m.format === 'MP4' || m.format === 'HLS' || m.format === 'VIDEO') ||
      validMirrors[0];

    memoryStore.saveWorkingPlayer({
      animeId,
      seasonNumber,
      lang,
      episodeNumber,
      hostIndex: primary.hostIndex,
      playerLabel: primary.playerLabel,
      format: primary.format,
      quality: primary.quality,
      source: 'source1',
      workingIframes: validMirrors,
      forceWrite: hasPendingReport,
    });

    const existingAvail = memoryStore.getState().availability[animeId];
    if (!existingAvail || !existingAvail.available) {
      memoryStore.saveAvailability({
        animeId,
        title: typeof body.animeTitle === 'string' && body.animeTitle.trim() ? body.animeTitle.trim().slice(0, 140) : animeId,
        available: true,
        vfEpisodesCount: lang === 'VF' ? Math.max(episodeNumber, existingAvail?.vfEpisodesCount || 0) : existingAvail?.vfEpisodesCount || 0,
        vostfrEpisodesCount: lang === 'VOSTFR' ? Math.max(episodeNumber, existingAvail?.vostfrEpisodesCount || 0) : existingAvail?.vostfrEpisodesCount || 0,
        checkedBy: 'user',
        scanComplete: false,
      });
    }

    res.json({ ok: true, saved: true, count: validMirrors.length });
  });

  // Public Reports
  app.post('/api/reports', (req, res) => {
    const body = (req.body || {}) as {
      kind?: ReportKind;
      animeId?: string;
      title?: string;
      lang?: LanguageMode;
      episodeNumber?: number;
      note?: string;
    };
    const cleanTitle = typeof body.title === 'string' ? body.title.trim() : '';
    if (cleanTitle.length < 2) {
      res.status(400).json({ error: 'Indiquez le titre complet de l’animé.' });
      return;
    }
    const kind: ReportKind =
      body.kind === 'unavailable_anime' || body.kind === 'broken_episode'
        ? body.kind
        : 'missing_anime';
    memoryStore.submitReport({
      id: `rep-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind,
      animeId: body.animeId,
      title: cleanTitle,
      lang: body.lang === 'VF' || body.lang === 'VOSTFR' ? body.lang : undefined,
      episodeNumber: body.episodeNumber,
      note: body.note,
    });
    res.json({ ok: true, message: 'Signalement transmis à l’administrateur.' });
  });

  // Public Watch Progress (Cross-Device)
  app.post('/api/user/watch-progress', async (req, res) => {
    const body = (req.body || {}) as Partial<WatchProgressRecord>;
    if (!body.userId || !body.animeId || !body.episodeNumber) {
      res.status(400).json({ error: 'Paramètres manquants.' });
      return;
    }
    const ok = await memoryStore.saveWatchProgress({
      userId: String(body.userId).slice(0, 64),
      animeId: String(body.animeId).slice(0, 80),
      episodeNumber: Math.max(1, Number(body.episodeNumber) || 1),
      seasonNumber: Math.max(1, Number(body.seasonNumber) || 1),
      positionSec: Math.max(0, Number(body.positionSec) || 0),
      durationSec: Math.max(0, Number(body.durationSec) || 0),
      completed: Boolean(body.completed),
      updatedAt: new Date().toISOString(),
    });
    res.json({ ok });
  });

  app.get('/api/user/watch-progress', async (req, res) => {
    const userId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
    if (!userId) {
      res.json({});
      return;
    }
    const progress = await memoryStore.getWatchProgress(userId);
    res.json(progress);
  });

  // Public Memory Summary (including live bot swarm)
  app.get('/api/memory', (_req, res) => {
    const snap = memoryStore.getSnapshot();
    const swarm = catalogWorker.getSwarmStatus();
    res.json({
      ...snap,
      summary: {
        ...snap.summary,
        ...swarm,
      },
    });
  });

  // --- Admin Auth Endpoints ---
  app.get('/api/admin/status', (req, res) => {
    const token = extractBearerToken(req);
    const hasEnvPasscode = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const claimed = Boolean(memoryStore.getAdminCredentialHash());
    res.json({
      authenticated: verifyAdminToken(token),
      claimed,
      hasEnvPasscode,
    });
  });

  app.post('/api/admin/claim', (req, res) => {
    if (process.env.ADMIN_PASSCODE?.trim() || memoryStore.getAdminCredentialHash()) {
      res.status(409).json({ error: 'Code administrateur déjà configuré.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 4) {
      res.status(400).json({ error: 'Le code doit contenir au moins 4 caractères.' });
      return;
    }
    const ok = memoryStore.claimAdminCredentialHash(hashPasscode(passcode));
    if (!ok) {
      res.status(409).json({ error: 'Code administrateur déjà configuré.' });
      return;
    }
    res.json({ token: createAdminToken() });
  });

  app.post('/api/admin/login', (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (!passcode || !verifyAdminPasscode(passcode)) {
      res.status(401).json({ error: 'Code administrateur invalide.' });
      return;
    }
    res.json({ token: createAdminToken() });
  });

  // --- Protected Admin Endpoints ---
  app.get('/api/admin/catalog-options', requireAdmin, async (_req, res) => {
    const { items } = await buildMergedCatalog(5);
    res.json({
      items: items.map((s) => ({
        id: s.id,
        title: s.title,
        year: s.year,
        seasonsCount: s.seasonsCount || s.seasons?.length || 1,
        vfEpisodesCount: s.vfEpisodesCount,
        vostfrEpisodesCount: s.vostfrEpisodesCount,
        isAvailable: s.isAvailable !== false,
      })),
    });
  });

  app.get('/api/admin/overrides', requireAdmin, (_req, res) => {
    res.json({ items: Object.values(memoryStore.getOverrides()) });
  });

  app.post('/api/admin/overrides', requireAdmin, (req, res) => {
    const saved = memoryStore.saveOverride(req.body);
    if (!saved) {
      res.status(400).json({ error: 'Données invalides.' });
      return;
    }
    res.json({ ok: true, item: saved });
  });

  app.delete('/api/admin/overrides/:animeId', requireAdmin, (req, res) => {
    const deleted = memoryStore.deleteOverride(req.params.animeId);
    res.json({ ok: deleted });
  });

  app.post('/api/admin/probe-link', requireAdmin, async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!isSafePublicHttpUrl(url)) {
      res.status(400).json({
        ok: false,
        detected: false,
        kind: 'unreachable',
        downloadable: false,
        episodesCount: 0,
        reason: 'URL non autorisée ou invalide',
      });
      return;
    }

    if (isHlsStreamUrl(url)) {
      const hls = await probeHlsStream(url);
      res.json({
        ok: hls.ok,
        detected: hls.ok,
        kind: hls.ok ? 'hls' : 'unreachable',
        format: 'HLS',
        downloadable: hls.ok,
        episodesCount: hls.ok ? 1 : 0,
        httpStatus: hls.status,
        reason: hls.reason,
      });
      return;
    }

    const mp4 = await probeRemoteVideoStream(url);
    if (mp4.ok) {
      const meta = await probeVideoMetadata(url);
      res.json({
        ok: true,
        detected: true,
        kind: 'mp4',
        format: 'MP4',
        quality: meta?.label || 'HD',
        durationSec: meta?.durationSec,
        downloadable: true,
        episodesCount: 1,
        httpStatus: mp4.status,
      });
      return;
    }

    const page = await fetchHtmlWithStealth(url, { timeoutMs: 6000 });
    if (page.antiBot) {
      res.json({
        ok: false,
        detected: false,
        kind: 'antibot',
        downloadable: false,
        episodesCount: 0,
        httpStatus: page.status,
      });
      return;
    }
    if (!page.ok) {
      res.json({
        ok: false,
        detected: false,
        kind: 'unreachable',
        downloadable: false,
        episodesCount: 0,
        httpStatus: page.status,
      });
      return;
    }

    const eps1 = parseMadaraEpisodesHtml(page.html);
    const eps2 = Source2Parser.parseEpisodes(page.html, url);
    const eps3 = Source3Parser.parseEpisodes(page.html, url);
    const maxEps = Math.max(eps1.length, eps2.length, eps3.length);
    if (maxEps > 0) {
      const sample = (eps1.length ? eps1 : eps2.length ? eps2 : eps3)
        .slice(0, 5)
        .map((e) => e.number);
      res.json({
        ok: true,
        detected: true,
        kind: 'page_episodes',
        downloadable: false,
        episodesCount: maxEps,
        sampleEpisodeNumbers: sample,
        httpStatus: page.status,
      });
      return;
    }

    const directMedia = extractDirectMediaUrlsFromHtml(page.html);
    if (directMedia.length > 0) {
      res.json({
        ok: true,
        detected: true,
        kind: directMedia[0].format === 'HLS' ? 'hls' : 'mp4',
        format: directMedia[0].format,
        downloadable: true,
        episodesCount: 1,
        httpStatus: page.status,
      });
      return;
    }

    res.json({
      ok: true,
      detected: true,
      kind: 'embed',
      format: 'EMBED',
      downloadable: false,
      episodesCount: 1,
      httpStatus: page.status,
    });
  });

  app.get('/api/admin/reports', requireAdmin, (_req, res) => {
    res.json({ items: memoryStore.getReports() });
  });

  app.patch('/api/admin/reports/:id', requireAdmin, (req, res) => {
    const rawStatus = req.body?.status;
    const status: ReportStatus =
      rawStatus === 'resolved' || rawStatus === 'dismissed' ? rawStatus : 'pending';
    const updated = memoryStore.updateReportStatus(req.params.id, status);
    if (!updated) {
      res.status(404).json({ error: 'Signalement introuvable.' });
      return;
    }
    res.json({ ok: true, item: updated });
  });

  app.delete('/api/admin/reports/:id', requireAdmin, (req, res) => {
    res.json({ ok: memoryStore.deleteReport(req.params.id) });
  });

  app.get('/api/admin/announcements', requireAdmin, (_req, res) => {
    res.json({
      items: memoryStore.getAnnouncements(false),
      staffPicks: memoryStore.getStaffPicks(),
    });
  });

  app.post('/api/admin/announcements', requireAdmin, (req, res) => {
    const saved = memoryStore.saveAnnouncement(req.body);
    if (!saved) {
      res.status(400).json({ error: 'Annonce invalide.' });
      return;
    }
    res.json({ ok: true, item: saved });
  });

  app.delete('/api/admin/announcements/:id', requireAdmin, (req, res) => {
    res.json({ ok: memoryStore.deleteAnnouncement(req.params.id) });
  });

  app.post('/api/admin/staff-picks', requireAdmin, (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title : 'Suggestions de la semaine';
    const saved = memoryStore.saveStaffPicks(title, req.body?.items);
    res.json({ ok: true, ...saved });
  });

  app.post('/api/admin/ads', requireAdmin, (req, res) => {
    const body = (req.body || {}) as Partial<AdSlotConfig>;
    const current = getDefaultAdConfig();
    const updated: AdSlotConfig = {
      enabled: body.enabled !== false,
      durationSeconds: clampAdSeconds(body.durationSeconds ?? current.durationSeconds),
      sponsorName:
        typeof body.sponsorName === 'string' && body.sponsorName.trim()
          ? body.sponsorName.trim().slice(0, 80)
          : current.sponsorName,
      headline:
        typeof body.headline === 'string' && body.headline.trim()
          ? body.headline.trim().slice(0, 180)
          : current.headline,
      ctaLabel:
        typeof body.ctaLabel === 'string' && body.ctaLabel.trim()
          ? body.ctaLabel.trim().slice(0, 60)
          : current.ctaLabel,
      targetUrl:
        typeof body.targetUrl === 'string' && isSafePublicHttpUrl(body.targetUrl.trim())
          ? body.targetUrl.trim()
          : current.targetUrl,
      updatedAt: new Date().toISOString(),
    };
    memoryStore.saveStoredAdConfig(updated);
    res.json(updated);
  });

  app.get('/api/admin/sources', requireAdmin, (_req, res) => {
    res.json(memoryStore.getSourceConfig());
  });

  app.post('/api/admin/sources', requireAdmin, (req, res) => {
    const saved = memoryStore.saveSourceConfig(req.body);
    syncHealthConfiguredFlags();
    if (getEffectiveSources().length > 0) {
      catalogWorker.start();
    }
    res.json(saved);
  });

  app.get('/api/admin/sources/health', requireAdmin, (_req, res) => {
    syncHealthConfiguredFlags();
    res.json(sourceHealthState);
  });

  app.post('/api/admin/sources/test', requireAdmin, async (_req, res) => {
    syncHealthConfiguredFlags();
    const effective = getEffectiveSources();
    for (const slot of effective) {
      const check = await fetchHtmlWithStealth(slot.baseUrl, {
        cookie: slot.cookie,
        userAgent: slot.userAgent,
        timeoutMs: 5000,
      });
      const entry = sourceHealthState[slot.slotKey];
      entry.lastCheckedAt = new Date().toISOString();
      entry.lastHttpStatus = check.status;
      entry.latencyMs = check.latencyMs;
      entry.status = check.antiBot ? 'antibot' : check.ok ? 'active' : 'error';
      if (check.ok) entry.lastOkAt = entry.lastCheckedAt;
    }
    res.json(sourceHealthState);
  });

  app.get('/api/admin/coverage', requireAdmin, async (_req, res) => {
    const { items } = await buildMergedCatalog(5);
    res.json({ items: memoryStore.getAnalyzedCoverageSummaries(items) });
  });

  app.get('/api/admin/coverage/:animeId', requireAdmin, async (req, res) => {
    const { items } = await buildMergedCatalog(5);
    const id = req.params.animeId.trim().toLowerCase();
    const series = items.find((s) => s.id.toLowerCase() === id);
    if (!series) {
      res.status(404).json({ error: 'Série introuvable.' });
      return;
    }
    res.json(memoryStore.getAnalyzedAnimeDetail(series));
  });

  app.post('/api/admin/worker/trigger', requireAdmin, async (_req, res) => {
    const started = await catalogWorker.triggerNow();
    res.json({ ok: true, started });
  });

  app.post('/api/admin/worker/requeue-incomplete', requireAdmin, async (_req, res) => {
    const { items } = await buildMergedCatalog(5);
    const ids = memoryStore.requeueIncompleteAnimes(items);
    const started = await catalogWorker.triggerIncompleteNow();
    res.json({ ok: true, requeuedCount: ids.length, started });
  });

  app.post('/api/admin/worker/requeue-missing-iframes', requireAdmin, async (_req, res) => {
    const { items } = await buildMergedCatalog(5);
    const ids = memoryStore.requeueAnimesMissingIframes(items);
    const started = await catalogWorker.triggerIncompleteNow();
    res.json({ ok: true, requeuedCount: ids.length, started });
  });

  app.post('/api/admin/worker/reset-antibot', requireAdmin, (_req, res) => {
    const cleared = catalogWorker.resetAntiBotPauses();
    res.json({ ok: true, cleared });
  });

  app.post('/api/admin/memory/clear', requireAdmin, (_req, res) => {
    memoryStore.clearAll();
    res.json({ ok: true });
  });

  app.get('/api/admin/memory/export', requireAdmin, (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.send(memoryStore.exportSnapshot());
  });

  app.post('/api/admin/memory/import', requireAdmin, (req, res) => {
    const raw =
      typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    const ok = memoryStore.importSnapshot(raw);
    res.status(ok ? 200 : 400).json({ ok });
  });

  app.get('/api/admin/supabase/status', requireAdmin, (_req, res) => {
    res.json(memoryStore.getSupabaseStatus());
  });

  app.post('/api/admin/supabase/config', requireAdmin, (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    const ok = memoryStore.updateSupabaseConfig(url, key);
    res.status(ok ? 200 : 400).json({ ok });
  });

  app.post('/api/admin/supabase/test', requireAdmin, async (_req, res) => {
    const sb = await memoryStore.testSupabaseConnection();
    res.json({ sb });
  });

  app.post('/api/admin/supabase/sync', requireAdmin, async (_req, res) => {
    const result = await memoryStore.syncWithSupabase();
    res.json(result);
  });

  // Dev vs Production Frontend Serving
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Anime App server listening on http://0.0.0.0:${PORT}`);
    if (getEffectiveSources().length > 0) {
      catalogWorker.start();
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start Anime App server:', err);
  process.exit(1);
});
