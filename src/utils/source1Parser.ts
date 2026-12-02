import type {
  AnimeSeries,
  LanguageMode,
  PlayerCandidate,
  SourceResolveStatus,
} from '../types/stream.ts';

export interface RawMadaraEntry {
  slug: string;
  title: string;
  path: string;
  posterUrl?: string;
  lang?: LanguageMode;
  genres?: string[];
  year?: number;
  synopsis?: string;
}

export interface MadaraEpisodeOption {
  number: number;
  slug: string;
  href?: string;
  title?: string;
}

export interface MadaraHostOptionMeta {
  index: number;
  label: string;
  value: string;
  directUrl?: string;
  normalizedType: PlayerCandidate['normalizedType'];
  priority: number;
}

export interface MyTvVideoEntry {
  key?: string;
  url: string;
  durationSec?: number;
}

export interface EmbedQualityOption {
  quality: string;
  url: string;
}

export interface EmbedMediaExtraction {
  format: 'MP4' | 'HLS' | 'VIDEO';
  options: EmbedQualityOption[];
}

export interface ParallelCandidateInput {
  originalIndex: number;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  isPreferred?: boolean;
  qualitiesCount?: number;
  maxQualityTag?: string;
  nativeHeight?: number;
  durationSec?: number;
  dead?: boolean;
}

export interface SourceResolutionCandidate {
  source: 'source1' | 'source2' | 'source3';
  sourceStatus: SourceResolveStatus;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality?: string;
  nativeHeight?: number;
  qualitiesCount?: number;
  hostsCount?: number;
  hasDirectDownload?: boolean;
  durationSec?: number;
}

const AD_OR_TRACKER_IFRAME_HINTS = [
  'doubleclick.net',
  'googlesyndication',
  'googletagmanager',
  'google-analytics',
  'facebook.com/plugins',
  'twitter.com/intent',
  'platform.twitter.com',
  'turnstile',
  'challenges.cloudflare.com',
  'recaptcha',
  'hcaptcha',
  'adservice',
  'popads',
  'popcash',
  'exoclick',
  'juicyads',
  'propellerads',
];

const KNOWN_EMBED_HOST_PATTERNS = [
  /my\.mail\.ru/i,
  /mail\.ru\/video/i,
  /ok\.ru\/videoembed/i,
  /video\.sibnet\.ru/i,
  /sibnet\.ru\/shell/i,
  /sendvid\.com/i,
  /vidmoly\./i,
  /streamtape\./i,
  /stape\./i,
  /uqload\./i,
  /dood\./i,
  /doodstream\./i,
  /ds2play\./i,
  /luluvdo\./i,
  /lulustream\./i,
  /smoothpre\./i,
  /oneupload\./i,
  /fusevideo\./i,
  /vk\.com\/video_ext/i,
  /dailymotion\.com\/embed/i,
  /streamwish\./i,
  /filelions\./i,
  /vidhide\./i,
  /mp4upload\./i,
  /yourupload\./i,
];

export function decodeHtmlEntities(input: string): string {
  if (!input) return '';
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    });
}

export function normalizeSearchText(input: string): string {
  return decodeHtmlEntities(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanAnimeTitle(rawTitle: string): string {
  let text = decodeHtmlEntities(rawTitle || '').replace(/\s+/g, ' ').trim();
  text = text.replace(/\s*[\[(]\s*(?:vf|vostfr|french|sub(?:bed)?)\s*[\])]\s*$/i, '').trim();
  text = text.replace(/\s+(?:vf|vostfr)$/i, '').trim();
  return text;
}

export function slugifyAnimeTitle(input: string): string {
  return decodeHtmlEntities(input || '')
    .replace(/×/g, 'x')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
}

export function formatEpisodeLabel(num: number): string {
  const clean = Math.max(1, Math.floor(num));
  return `Épisode ${clean < 10 ? `0${clean}` : String(clean)}`;
}

export function clampAdSeconds(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(num)) return 15;
  if (num <= 0) return 0;
  return Math.max(15, Math.min(30, Math.round(num)));
}

export function isIgnoredVideoHost(labelOrUrl: string): boolean {
  const lower = (labelOrUrl || '').toLowerCase();
  if (!lower) return false;
  return /(?:voe(?:\.sx|cdn|\b)|filemoon|moonplayer|\bmoon\b)/i.test(lower);
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }

  // IPv6 private/link-local ranges
  if (host.includes(':')) {
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
      return true;
    }
    return false;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number.parseInt(ipv4Match[1], 10);
    const b = Number.parseInt(ipv4Match[2], 10);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  return false;
}

export function isSafePublicHttpUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (/[\s\r\n<>]/.test(trimmed)) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    return false;
  }

  return true;
}

export const SOURCE_URLS_STORAGE_KEY = 'animeapp_source_urls_v1';
let runtimeSource1BaseUrl = '';

function readStoredSourceUrl(
  key: 'source1_base_url' | 'source2_base_url' | 'source3_base_url'
): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(SOURCE_URLS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const val = parsed?.[key];
        if (typeof val === 'string' && isSafePublicHttpUrl(val.trim())) {
          return val.trim().replace(/\/+$/, '');
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  return '';
}

function readViteSourceEnv(name: string): string {
  try {
    let val = '';
    if (name === 'VITE_SOURCE1_BASE_URL') val = import.meta.env.VITE_SOURCE1_BASE_URL || '';
    else if (name === 'VITE_SOURCE2_BASE_URL') val = import.meta.env.VITE_SOURCE2_BASE_URL || '';
    else if (name === 'VITE_SOURCE3_BASE_URL') val = import.meta.env.VITE_SOURCE3_BASE_URL || '';
    if (typeof val === 'string' && isSafePublicHttpUrl(val.trim())) {
      return val.trim().replace(/\/+$/, '');
    }
  } catch {
    // ignore outside Vite
  }
  return '';
}

export function setSource1BaseUrl(url?: string): void {
  const clean = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
  runtimeSource1BaseUrl = clean && isSafePublicHttpUrl(clean) ? clean : '';
}

export function getSource1BaseUrl(): string {
  return (
    runtimeSource1BaseUrl ||
    readStoredSourceUrl('source1_base_url') ||
    readViteSourceEnv('VITE_SOURCE1_BASE_URL')
  );
}

export function normalizeCandidateUrl(raw: string, baseUrl?: string): string | null {
  if (typeof raw !== 'string') return null;
  let cleaned = decodeHtmlEntities(raw.replace(/\\\//g, '/')).trim();
  if (!cleaned || cleaned === '#' || cleaned.startsWith('about:') || cleaned.startsWith('data:')) {
    return null;
  }
  if (/^(?:javascript|vbscript|file):/i.test(cleaned)) {
    return null;
  }
  if (cleaned.startsWith('//')) {
    cleaned = `https:${cleaned}`;
  } else if (!/^https?:\/\//i.test(cleaned)) {
    if (!baseUrl || !isSafePublicHttpUrl(baseUrl)) {
      return null;
    }
    try {
      cleaned = new URL(cleaned, baseUrl).toString();
    } catch {
      return null;
    }
  }
  return isSafePublicHttpUrl(cleaned) ? cleaned : null;
}

export function normalizeSourceSlug(slug: string): { baseSlug: string; lang: LanguageMode } {
  const clean = slug
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '');

  if (/-vf$/i.test(clean)) {
    return { baseSlug: clean.replace(/-vf$/i, ''), lang: 'VF' };
  }
  if (/-vostfr$/i.test(clean)) {
    return { baseSlug: clean.replace(/-vostfr$/i, ''), lang: 'VOSTFR' };
  }
  return { baseSlug: clean, lang: 'VOSTFR' };
}

export function mergeVfVostfrSeries(entries: RawMadaraEntry[]): AnimeSeries[] {
  const grouped = new Map<
    string,
    {
      baseSlug: string;
      title: string;
      posterUrl: string;
      vfPath?: string;
      vostfrPath?: string;
      genres: Set<string>;
      year?: number;
      synopsis?: string;
    }
  >();

  for (const entry of entries) {
    const cleanSlug = entry.slug.trim().toLowerCase();
    if (!cleanSlug) continue;
    const inferred = normalizeSourceSlug(cleanSlug);
    const lang: LanguageMode = entry.lang || inferred.lang;
    const baseSlug = inferred.baseSlug || slugifyAnimeTitle(entry.title);
    const cleanTitle = cleanAnimeTitle(entry.title) || baseSlug;

    let bucket = grouped.get(baseSlug);
    if (!bucket) {
      bucket = {
        baseSlug,
        title: cleanTitle,
        posterUrl: entry.posterUrl || '',
        genres: new Set(entry.genres || ['Animation']),
        year: entry.year,
        synopsis: entry.synopsis,
      };
      grouped.set(baseSlug, bucket);
    } else {
      if (!bucket.posterUrl && entry.posterUrl) bucket.posterUrl = entry.posterUrl;
      if (!bucket.year && entry.year) bucket.year = entry.year;
      if (!bucket.synopsis && entry.synopsis) bucket.synopsis = entry.synopsis;
      if (entry.genres) {
        for (const g of entry.genres) bucket.genres.add(g);
      }
      if (lang === 'VOSTFR' && cleanTitle.length > 0) {
        bucket.title = cleanTitle;
      }
    }

    if (lang === 'VF') {
      bucket.vfPath = entry.path;
    } else {
      bucket.vostfrPath = entry.path;
    }
  }

  return Array.from(grouped.values()).map((bucket) => {
    const hasVf = Boolean(bucket.vfPath);
    const hasVostfr = Boolean(bucket.vostfrPath);
    return {
      id: bucket.baseSlug,
      slug: bucket.baseSlug,
      title: bucket.title,
      synopsis:
        bucket.synopsis ||
        `Série indexée (${hasVf && hasVostfr ? 'VF & VOSTFR' : hasVf ? 'VF' : 'VOSTFR'}).`,
      year: bucket.year || 2024,
      rating: 8.4,
      genres: Array.from(bucket.genres),
      posterUrl: bucket.posterUrl,
      backdropUrl: bucket.posterUrl,
      accentHue: '#F97316',
      hasVf,
      hasVostfr,
      defaultLang: hasVf ? 'VF' : 'VOSTFR',
      vfPath: bucket.vfPath,
      vostfrPath: bucket.vostfrPath,
      vfEpisodesCount: hasVf ? 1 : 0,
      vostfrEpisodesCount: hasVostfr ? 1 : 0,
      isLatest: (bucket.year || 2024) >= 2023,
      latestEpisodeLabel: hasVf && hasVostfr ? 'VF & VOSTFR' : hasVf ? 'VF' : 'VOSTFR',
      sourceSynced: true,
    };
  });
}

export function extractEpisodeNumberFromTextAndUrl(
  rawText: string,
  rawUrl = ''
): number | null {
  const cleanText = decodeHtmlEntities(rawText || '').replace(/\s+/g, ' ').trim();
  const cleanUrl = decodeHtmlEntities(rawUrl || '').trim();

  // 1. Explicit episode keywords in text ("Épisode 24", "Episode 01", "Ep. 12", "E14")
  const explicitTextPatterns = [
    /(?:[ée]pisode|episode|ep\.?)\s*[:#\-]?\s*0*(\d{1,4})\b/i,
    /\bs\d{1,2}\s*[-_.\s]*e0*(\d{1,4})\b/i,
    /\b\d{1,2}x0*(\d{1,4})\b/i,
  ];
  for (const pat of explicitTextPatterns) {
    const m = cleanText.match(pat);
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10);
      if (n >= 1 && n <= 5000) return n;
    }
  }

  // 2. Explicit episode pattern in URL ("/episode-24/", "/ep-12/", "-003-vf", "l=102" avoided unless ep=)
  if (cleanUrl) {
    const urlPatterns = [
      /\/(?:[ée]pisode|episode|ep)[-_]?0*(\d{1,4})(?:\/|$|[?#])/i,
      /[?&](?:ep|episode)=0*(\d{1,4})\b/i,
      /-0*(\d{1,4})-(?:vf|vostfr)(?:\/|$|[?#])/i,
      /\/0*(\d{1,4})\/?(?:$|[?#])/,
    ];
    for (const pat of urlPatterns) {
      const m = cleanUrl.match(pat);
      if (m?.[1]) {
        const n = Number.parseInt(m[1], 10);
        if (n >= 1 && n <= 5000) return n;
      }
    }
  }

  // 3. Trailing number in text after separator ("Spy x Family 2 - 05", "One Piece 1080", "3")
  const trailingMatch =
    cleanText.match(/(?:[-–—:|/]\s*)0*(\d{1,4})\s*$/) ||
    cleanText.match(/\b0*(\d{1,4})\s*$/) ||
    cleanText.match(/^0*(\d{1,4})$/);
  if (trailingMatch?.[1]) {
    const n = Number.parseInt(trailingMatch[1], 10);
    if (n >= 1 && n <= 5000) return n;
  }

  return null;
}

export function parseMadaraEpisodesHtml(html: string): MadaraEpisodeOption[] {
  const byNumber = new Map<number, MadaraEpisodeOption>();

  const selectMatch = html.match(
    /<select[^>]*class=["'][^"']*(?:selectpicker_chapter|chapter-select)[^"']*["'][^>]*>([\s\S]*?)<\/select>/i
  );

  if (selectMatch?.[1]) {
    const optionRegex = /<option([^>]*)>([\s\S]*?)<\/option>/gi;
    let m: RegExpExecArray | null;
    while ((m = optionRegex.exec(selectMatch[1])) !== null) {
      const attrs = m[1];
      const text = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).trim();
      const val = attrs.match(/\bvalue=["']([^"']*)["']/i)?.[1] || '';
      const redirect = attrs.match(/\bdata-redirect=["']([^"']*)["']/i)?.[1] || '';
      const rawRef = redirect || val;
      const epNum = extractEpisodeNumberFromTextAndUrl(text, rawRef);
      if (!epNum || epNum < 1) continue;

      const href = /^https?:\/\//i.test(rawRef) ? rawRef : undefined;
      let slug = rawRef;
      if (href) {
        try {
          const segs = new URL(href).pathname.split('/').filter(Boolean);
          slug = segs[segs.length - 1] || `episode-${epNum}`;
        } catch {
          slug = `episode-${epNum}`;
        }
      } else if (!slug) {
        slug = `episode-${epNum}`;
      }

      if (!byNumber.has(epNum)) {
        byNumber.set(epNum, {
          number: epNum,
          slug,
          href,
          title: text || formatEpisodeLabel(epNum),
        });
      }
    }
  }

  if (byNumber.size === 0) {
    const liRegex =
      /<li[^>]*class=["'][^"']*wp-manga-chapter[^"']*["'][^>]*>[\s\S]*?<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = liRegex.exec(html)) !== null) {
      const href = decodeHtmlEntities(m[1]).trim();
      const text = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).trim();
      const epNum = extractEpisodeNumberFromTextAndUrl(text, href);
      if (!epNum || epNum < 1) continue;

      let slug = `episode-${epNum}`;
      try {
        const segs = new URL(href, 'https://example.com').pathname.split('/').filter(Boolean);
        slug = segs[segs.length - 1] || slug;
      } catch {
        // keep default
      }

      if (!byNumber.has(epNum)) {
        byNumber.set(epNum, {
          number: epNum,
          slug,
          href: /^https?:\/\//i.test(href) ? href : undefined,
          title: text || formatEpisodeLabel(epNum),
        });
      }
    }
  }

  return Array.from(byNumber.values()).sort((a, b) => a.number - b.number);
}

function classifyHostType(labelOrUrl: string): {
  normalizedType: PlayerCandidate['normalizedType'];
  priority: number;
} {
  const lower = labelOrUrl.toLowerCase();
  if (lower.includes('mytv') || lower.includes('my.mail.ru') || lower.includes('mail.ru')) {
    return { normalizedType: 'mytv', priority: 1 };
  }
  if (lower.includes('sb') || lower.includes('sibnet') || lower.includes('sendvid')) {
    return { normalizedType: 'sb', priority: 2 };
  }
  if (lower.includes('stape') || lower.includes('streamtape')) {
    return { normalizedType: 'stape', priority: 3 };
  }
  return { normalizedType: 'other', priority: 4 };
}

export function extractMadaraHostOptionMetas(html: string): MadaraHostOptionMeta[] {
  const selectMatch = html.match(
    /<select[^>]*class=["'][^"']*host-select[^"']*["'][^>]*>([\s\S]*?)<\/select>/i
  );
  if (!selectMatch?.[1]) return [];

  const options: MadaraHostOptionMeta[] = [];
  const optionRegex = /<option([^>]*)>([\s\S]*?)<\/option>/gi;
  let m: RegExpExecArray | null;
  let idx = 0;

  while ((m = optionRegex.exec(selectMatch[1])) !== null) {
    const attrs = m[1];
    const label = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).trim();
    const val = attrs.match(/\bvalue=["']([^"']*)["']/i)?.[1]?.trim() || '';
    const dataSrc = attrs.match(/\bdata-(?:src|url|embed)=["']([^"']*)["']/i)?.[1]?.trim() || '';
    const rawDirect = dataSrc || (/^(?:https?:)?\/\//i.test(val) ? val : '');
    const directUrl = rawDirect ? normalizeCandidateUrl(rawDirect) || undefined : undefined;

    if (!label && !directUrl) continue;
    if (isIgnoredVideoHost(label) || (rawDirect && isIgnoredVideoHost(rawDirect))) {
      continue;
    }

    const { normalizedType, priority } = classifyHostType(`${label} ${directUrl || ''}`);
    options.push({
      index: idx++,
      label: label || `Lecteur ${idx}`,
      value: val,
      directUrl,
      normalizedType,
      priority,
    });
  }

  return options;
}

export function parseMadaraHostsHtml(html: string): PlayerCandidate[] {
  const metas = extractMadaraHostOptionMetas(html);
  return metas
    .map((m) => ({
      label: m.label,
      index: m.index,
      normalizedType: m.normalizedType,
      priority: m.priority,
    }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index);
}

export function isDeadEmbedPageHtml(status: number, html: string): boolean {
  if (status === 404 || status === 410 || status === 451) return true;
  const lower = (html || '').toLowerCase();
  const deadMarkers = [
    'this video not found',
    'video not found',
    'file was deleted',
    'file is no longer available',
    'file not found',
    'video has been removed',
    'video was deleted',
    'no longer available as it expired',
    'this video has been deleted',
    '404 not found',
    'nothing found',
  ];
  return deadMarkers.some((marker) => lower.includes(marker));
}

export function extractAllIframeSrcs(html: string, baseUrl?: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const iframeRegex = /<iframe\b([^>]*)>/gi;
  let m: RegExpExecArray | null;

  while ((m = iframeRegex.exec(html)) !== null) {
    const attrs = m[1];
    const dataSrc =
      attrs.match(/\bdata-(?:lazy-src|src|url|embed)=["']([^"']+)["']/i)?.[1] || '';
    const src = attrs.match(/\bsrc=["']([^"']+)["']/i)?.[1] || '';
    const raw =
      dataSrc || (src && !src.startsWith('about:') && !src.startsWith('data:') ? src : '');
    if (!raw) continue;

    const lower = raw.toLowerCase();
    if (AD_OR_TRACKER_IFRAME_HINTS.some((hint) => lower.includes(hint))) continue;
    if (isIgnoredVideoHost(lower)) continue;

    const normalized = normalizeCandidateUrl(raw, baseUrl);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  }

  return urls;
}

export function extractPrimaryIframeSrc(html: string, baseUrl?: string): string | null {
  return extractAllIframeSrcs(html, baseUrl)[0] || null;
}

export function extractKnownEmbedUrlsFromHtml(html: string, baseUrl?: string): string[] {
  const effectiveBase = baseUrl ?? (getSource1BaseUrl() || undefined);
  const results: string[] = [];
  const seen = new Set<string>();
  const push = (candidate: string | null) => {
    if (candidate && !seen.has(candidate) && !isIgnoredVideoHost(candidate)) {
      seen.add(candidate);
      results.push(candidate);
    }
  };

  for (const iframeUrl of extractAllIframeSrcs(html, effectiveBase)) {
    push(iframeUrl);
  }

  const unescaped = decodeHtmlEntities(html.replace(/\\\//g, '/'));
  const urlRegex = /(?:https?:)?\/\/[^\s"'`<>\\]+/gi;
  let m: RegExpExecArray | null;
  while ((m = urlRegex.exec(unescaped)) !== null) {
    const raw = m[0];
    if (!KNOWN_EMBED_HOST_PATTERNS.some((pat) => pat.test(raw))) continue;
    push(normalizeCandidateUrl(raw, effectiveBase));
  }

  return results;
}

export function extractDirectMediaUrlsFromHtml(
  html: string,
  baseUrl?: string
): Array<{ url: string; format: 'MP4' | 'HLS' | 'VIDEO'; quality?: string }> {
  const results: Array<{ url: string; format: 'MP4' | 'HLS' | 'VIDEO'; quality?: string }> = [];
  const seen = new Set<string>();
  const unescaped = decodeHtmlEntities(html.replace(/\\\//g, '/'));

  const mediaRegex =
    /(?:https?:)?\/\/[^\s"'`<>\\]+\.(?:mp4|m3u8|webm|mkv|mov)(?:\?[^\s"'`<>\\]*)?/gi;
  let m: RegExpExecArray | null;
  while ((m = mediaRegex.exec(unescaped)) !== null) {
    const normalized = normalizeCandidateUrl(m[0], baseUrl);
    if (!normalized || seen.has(normalized) || isIgnoredVideoHost(normalized)) continue;
    seen.add(normalized);
    const lower = normalized.toLowerCase();
    const format: 'MP4' | 'HLS' | 'VIDEO' = /\.m3u8(?:$|\?)/i.test(lower)
      ? 'HLS'
      : /\.mp4(?:$|\?)/i.test(lower)
      ? 'MP4'
      : 'VIDEO';
    results.push({ url: normalized, format });
  }

  return results;
}

export function extractDirectMp4FromEmbedHtml(embedUrl: string, html: string): string | null {
  const unescaped = decodeHtmlEntities(html.replace(/\\\//g, '/'));
  const mp4Patterns = [
    /player\.src\s*\(\s*\[\s*\{[^}]*\bsrc\s*:\s*["']([^"']+\.mp4[^"']*)["']/i,
    /\bvideo_source\s*=\s*["']([^"']+\.mp4[^"']*)["']/i,
    /<source[^>]*\bsrc=["']([^"']+\.mp4[^"']*)["']/i,
    /["']((?:https?:)?\/\/[^"'\s<>]+\.mp4(?:\?[^"'\s<>]*)?)["']/i,
    /["'](\/[^"'\s<>]+\.mp4(?:\?[^"'\s<>]*)?)["']/i,
  ];

  for (const pat of mp4Patterns) {
    const m = unescaped.match(pat);
    if (m?.[1]) {
      const normalized = normalizeCandidateUrl(m[1], embedUrl);
      if (normalized && !isIgnoredVideoHost(normalized)) {
        return normalized;
      }
    }
  }

  return null;
}

export function qualityLabelToHeight(label: string): number {
  const upper = (label || '').toUpperCase();
  if (upper.includes('2160') || upper.includes('4K')) return 2160;
  if (upper.includes('1440')) return 1440;
  if (upper.includes('1080')) return 1080;
  if (upper.includes('720') || upper === 'HD') return 720;
  if (upper.includes('480') || upper === 'SD') return 480;
  if (upper.includes('360')) return 360;
  if (upper.includes('240')) return 240;
  const numMatch = upper.match(/(\d{3,4})P?/);
  if (numMatch?.[1]) {
    const n = Number.parseInt(numMatch[1], 10);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

export function heightToQualityLabel(width: number, height: number): string {
  if (width >= 3800 || height >= 2000) return '2160P';
  if (width >= 2500 || height >= 1400) return '1440P';
  if (width >= 1900 || height >= 1000) return '1080P';
  if (width >= 1260 || height >= 700) return '720P';
  if (width >= 800 || height >= 460) return '480P';
  if (width >= 600 || height >= 350) return '360P';
  return '240P';
}

function normalizeQualityTag(raw?: string, url = ''): string {
  const fromRaw = qualityLabelToHeight(raw || '');
  if (fromRaw > 0) return `${fromRaw}P`;
  const fromUrl = url.match(/[-_./](1080|720|480|360|240)p?(?:[-_./?]|$)/i);
  if (fromUrl?.[1]) return `${fromUrl[1]}P`;
  return '720P';
}

export function extractEmbedQualityOptions(
  embedUrl: string,
  html: string
): EmbedQualityOption[] {
  const unescaped = decodeHtmlEntities(html.replace(/\\\//g, '/'));
  const byQuality = new Map<string, EmbedQualityOption>();

  const addOpt = (rawUrl: string, rawLabel?: string) => {
    const norm = normalizeCandidateUrl(rawUrl, embedUrl);
    if (!norm || isIgnoredVideoHost(norm)) return;
    if (/\.m3u8(?:$|\?)/i.test(norm)) return;
    const quality = normalizeQualityTag(rawLabel, norm);
    if (!byQuality.has(quality)) {
      byQuality.set(quality, { quality, url: norm });
    }
  };

  // 1. JWPlayer sources: [{file: "...", label: "1080p"}]
  const jwRegex =
    /\{[^}]*\b(?:file|src)\s*:\s*["']([^"']+\.(?:mp4|webm|mkv)[^"']*)["'][^}]*\b(?:label|res|quality)\s*:\s*["']?([^"',}]+)["']?[^}]*\}/gi;
  let m: RegExpExecArray | null;
  while ((m = jwRegex.exec(unescaped)) !== null) {
    addOpt(m[1], m[2]);
  }

  // 2. <source src="..." size="720" label="720p">
  const sourceRegex = /<source\b([^>]*)>/gi;
  while ((m = sourceRegex.exec(unescaped)) !== null) {
    const attrs = m[1];
    const src = attrs.match(/\bsrc=["']([^"']+)["']/i)?.[1];
    if (!src) continue;
    const sizeOrLabel =
      attrs.match(/\b(?:size|label|res|title)=["']([^"']+)["']/i)?.[1] || '';
    addOpt(src, sizeOrLabel);
  }

  // 3. Fallback single direct MP4
  if (byQuality.size === 0) {
    const single = extractDirectMp4FromEmbedHtml(embedUrl, html);
    if (single) addOpt(single);
  }

  return Array.from(byQuality.values()).sort(
    (a, b) => qualityLabelToHeight(b.quality) - qualityLabelToHeight(a.quality)
  );
}

export function extractEmbedRedirectUrl(embedUrl: string, html: string): string | null {
  const unescaped = decodeHtmlEntities(html.replace(/\\\//g, '/'));
  const patterns = [
    /window\.location(?:\.href)?\s*=\s*["']([^"']+)["']/i,
    /location\.replace\s*\(\s*["']([^"']+)["']\s*\)/i,
    /<meta[^>]*http-equiv=["']refresh["'][^>]*content=["'][^"']*url=([^"';\s]+)/i,
  ];
  for (const pat of patterns) {
    const m = unescaped.match(pat);
    if (m?.[1]) {
      const normalized = normalizeCandidateUrl(m[1], embedUrl);
      if (normalized && normalized !== embedUrl && !isIgnoredVideoHost(normalized)) {
        return normalized;
      }
    }
  }
  return null;
}

export function extractEmbedMediaStreams(
  embedUrl: string,
  html: string
): EmbedMediaExtraction | null {
  const unescaped = decodeHtmlEntities(html.replace(/\\\//g, '/'));

  // 1. Direct quality MP4 options
  const mp4Options = extractEmbedQualityOptions(embedUrl, html).filter((opt) =>
    /\.mp4(?:$|\?)/i.test(opt.url)
  );
  if (mp4Options.length > 0) {
    return { format: 'MP4', options: mp4Options };
  }

  // 2. Direct HLS / WebM / MKV in HTML or JS
  const directMedia = extractDirectMediaUrlsFromHtml(unescaped, embedUrl);
  const hlsDirect = directMedia.filter((d) => d.format === 'HLS');
  if (hlsDirect.length > 0) {
    return {
      format: 'HLS',
      options: hlsDirect.map((d) => ({
        quality: normalizeQualityTag(d.quality, d.url),
        url: d.url,
      })),
    };
  }

  const videoDirect = directMedia.filter((d) => d.format === 'VIDEO');
  if (videoDirect.length > 0) {
    const sourceOpts = extractEmbedQualityOptions(embedUrl, html);
    return {
      format: 'VIDEO',
      options:
        sourceOpts.length > 0
          ? sourceOpts
          : videoDirect.map((d) => ({
              quality: normalizeQualityTag(d.quality, d.url),
              url: d.url,
            })),
    };
  }

  // 3. Base64-encoded media URLs embedded in JS variables
  const b64Regex = /["']([A-Za-z0-9+/]{24,}={0,2})["']/g;
  let bMatch: RegExpExecArray | null;
  while ((bMatch = b64Regex.exec(unescaped)) !== null) {
    try {
      const decoded = Buffer.from(bMatch[1], 'base64').toString('utf8').trim();
      if (/^https?:\/\/[^\s"'<>]+$/i.test(decoded) && isSafePublicHttpUrl(decoded)) {
        if (/\.m3u8(?:$|\?)/i.test(decoded)) {
          return {
            format: 'HLS',
            options: [{ quality: normalizeQualityTag(undefined, decoded), url: decoded }],
          };
        }
        if (/\.mp4(?:$|\?)/i.test(decoded)) {
          return {
            format: 'MP4',
            options: [{ quality: normalizeQualityTag(undefined, decoded), url: decoded }],
          };
        }
      }
    } catch {
      // Ignore invalid base64 strings
    }
  }

  return null;
}

export function pickMainMyTvVideoUrl(
  videos: MyTvVideoEntry[]
): { url: string; quality: string; durationSec?: number } | null {
  const valid = videos
    .filter((v) => isSafePublicHttpUrl(v.url))
    .map((v) => ({
      url: v.url,
      quality: normalizeQualityTag(v.key, v.url),
      durationSec: typeof v.durationSec === 'number' ? v.durationSec : undefined,
    }));

  if (valid.length === 0) return null;

  // Exclude short pre-roll ads (< 90s) if longer videos exist
  const nonAds = valid.filter((v) => v.durationSec === undefined || v.durationSec >= 90);
  const pool = nonAds.length > 0 ? nonAds : valid;

  // Prefer full-length (~18+ min = >= 1080s) over truncated ~13-min splits when available
  const fullLength = pool.filter((v) => v.durationSec === undefined || v.durationSec >= 1080);
  const finalPool = fullLength.length > 0 ? fullLength : pool;

  finalPool.sort(
    (a, b) =>
      (b.durationSec || 0) - (a.durationSec || 0) ||
      qualityLabelToHeight(b.quality) - qualityLabelToHeight(a.quality)
  );

  return finalPool[0];
}

export function extractMyTvQualityOptions(
  videos: MyTvVideoEntry[]
): Array<{ quality: string; url: string; durationSec?: number }> {
  const valid = videos
    .filter((v) => isSafePublicHttpUrl(v.url))
    .map((v) => ({
      quality: normalizeQualityTag(v.key, v.url),
      url: v.url,
      durationSec: typeof v.durationSec === 'number' ? v.durationSec : undefined,
    }));

  const nonAds = valid.filter((v) => v.durationSec === undefined || v.durationSec >= 90);
  const pool = nonAds.length > 0 ? nonAds : valid;

  const byQuality = new Map<string, { quality: string; url: string; durationSec?: number }>();
  for (const item of pool) {
    const prev = byQuality.get(item.quality);
    if (!prev || (item.durationSec || 0) > (prev.durationSec || 0)) {
      byQuality.set(item.quality, item);
    }
  }

  return Array.from(byQuality.values()).sort(
    (a, b) => qualityLabelToHeight(b.quality) - qualityLabelToHeight(a.quality)
  );
}

export function detectAntiBotChallenge(status: number, html: string): boolean {
  if (status === 403 || status === 429 || status === 503) {
    const sample = (html || '').slice(0, 8000).toLowerCase();
    if (
      sample.includes('just a moment') ||
      sample.includes('_cf_chl_opt') ||
      sample.includes('cloudflare') ||
      sample.includes('ddos-guard') ||
      sample.includes('attention required') ||
      sample.includes('enable javascript and cookies')
    ) {
      return true;
    }
  }
  const sample = (html || '').slice(0, 6000).toLowerCase();
  return (
    sample.includes('<title>just a moment...</title>') ||
    sample.includes('window._cf_chl_opt') ||
    sample.includes('cf-browser-verification')
  );
}

export function extractAjaxSearchProIds(html: string): string[] {
  const ids = new Set<string>();
  const regex = /ajaxsearchpro(\d+)_\d+/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(html)) !== null) {
    if (m[1]) ids.add(m[1]);
  }
  return Array.from(ids);
}

export function parseAjaxSearchProResponse(
  body: string,
  baseUrl?: string
): RawMadaraEntry[] {
  const effectiveBase = baseUrl ?? (getSource1BaseUrl() || undefined);
  const results: RawMadaraEntry[] = [];
  const seen = new Set<string>();

  const aspDataMatch = body.match(/!!ASPSTART_DATA!!([\s\S]*?)!!ASPEND_DATA!!/);
  if (aspDataMatch?.[1]) {
    try {
      const parsed = JSON.parse(aspDataMatch[1]) as {
        results?: Array<{ link?: string; url?: string; title?: string; image?: string }>;
      };
      for (const item of parsed.results || []) {
        const href = item.link || item.url || '';
        const slugMatch = href.match(/\/(?:anime|catalogue)\/([^/?#]+)/i);
        const slug = (slugMatch?.[1] || slugifyAnimeTitle(item.title || '')).toLowerCase();
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        const title = cleanAnimeTitle(item.title || slug);
        const normInfo = normalizeSourceSlug(slug);
        results.push({
          slug,
          title,
          path: `/anime/${slug}/`,
          posterUrl: item.image
            ? normalizeCandidateUrl(item.image, effectiveBase) || undefined
            : undefined,
          lang: normInfo.lang,
        });
      }
      return results;
    } catch {
      // fall through to HTML parsing
    }
  }

  const itemRegex = /<div[^>]*class=["'][^"']*item[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRegex.exec(body)) !== null) {
    const block = m[1];
    const linkMatch = block.match(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const href = linkMatch[1];
    const slugMatch = href.match(/\/(?:anime|catalogue)\/([^/?#]+)/i);
    if (!slugMatch?.[1]) continue;
    const slug = slugMatch[1].toLowerCase();
    if (seen.has(slug)) continue;
    seen.add(slug);
    const title = decodeHtmlEntities(linkMatch[2].replace(/<[^>]+>/g, '')).trim();
    const imgMatch = block.match(/<img[^>]*\b(?:data-src|src)=["']([^"']+)["']/i)?.[1];
    const normInfo = normalizeSourceSlug(slug);
    results.push({
      slug,
      title: cleanAnimeTitle(title || slug),
      path: `/anime/${slug}/`,
      posterUrl: imgMatch ? normalizeCandidateUrl(imgMatch, effectiveBase) || undefined : undefined,
      lang: normInfo.lang,
    });
  }

  if (results.length === 0) {
    return parseMadaraSearchHtml(body, effectiveBase);
  }
  return results;
}

export function parseMadaraSearchHtml(body: string, baseUrl?: string): RawMadaraEntry[] {
  const effectiveBase = baseUrl ?? (getSource1BaseUrl() || undefined);
  const results: RawMadaraEntry[] = [];
  const seen = new Set<string>();
  const trimmed = (body || '').trim();
  if (!trimmed) return results;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        data?: Array<{ url?: string; link?: string; title?: string; poster?: string }>;
      };
      const arr = Array.isArray(parsed) ? parsed : parsed.data || [];
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        const href = String((item as Record<string, unknown>).url || (item as Record<string, unknown>).link || '');
        const slugMatch = href.match(/\/(?:anime|catalogue)\/([^/?#]+)/i);
        if (!slugMatch?.[1]) continue;
        const slug = slugMatch[1].toLowerCase();
        if (seen.has(slug)) continue;
        seen.add(slug);
        const rawTitle = String((item as Record<string, unknown>).title || slug);
        const normInfo = normalizeSourceSlug(slug);
        results.push({
          slug,
          title: cleanAnimeTitle(rawTitle),
          path: `/anime/${slug}/`,
          lang: normInfo.lang,
        });
      }
      if (results.length > 0) return results;
    } catch {
      // Fall back to HTML regex
    }
  }

  const anchorRegex = /<a\b([^>]*)href=["']([^"']*\/(?:anime|catalogue)\/[^"'?#]+[^"']*)["']([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = anchorRegex.exec(trimmed)) !== null) {
    const href = m[2];
    const slugMatch = href.match(/\/(?:anime|catalogue)\/([^/?#]+)/i);
    if (!slugMatch?.[1]) continue;
    const slug = slugMatch[1].toLowerCase();
    if (seen.has(slug)) continue;
    const rawText = decodeHtmlEntities(m[4].replace(/<[^>]+>/g, '')).trim();
    const titleAttr = `${m[1]} ${m[3]}`.match(/\btitle=["']([^"']+)["']/i)?.[1] || '';
    const title = cleanAnimeTitle(rawText || titleAttr || slug);
    if (!title) continue;
    seen.add(slug);
    const snippet = trimmed.slice(Math.max(0, m.index - 250), m.index + m[0].length + 200);
    const imgMatch = snippet.match(/<img[^>]*\b(?:data-src|src)=["']([^"']+)["']/i)?.[1];
    const normInfo = normalizeSourceSlug(slug);
    results.push({
      slug,
      title,
      path: `/anime/${slug}/`,
      posterUrl: imgMatch ? normalizeCandidateUrl(imgMatch, effectiveBase) || undefined : undefined,
      lang: normInfo.lang,
    });
  }

  return results;
}

export function buildSlugCandidates(input: {
  slug?: string;
  title: string;
  originalTitle?: string;
}): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (val?: string) => {
    if (!val) return;
    const clean = slugifyAnimeTitle(val);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      candidates.push(clean);
    }
  };

  add(input.slug);
  add(cleanAnimeTitle(input.title));
  if (input.originalTitle) add(cleanAnimeTitle(input.originalTitle));
  const titleHead = input.title.split(/[:\-–—]/)[0];
  if (titleHead) add(titleHead);

  return candidates;
}

export function findBestCatalogMatch(
  entries: RawMadaraEntry[],
  query: { slug?: string; title: string; originalTitle?: string }
): RawMadaraEntry | null {
  if (entries.length === 0) return null;
  const candidateSlugs = buildSlugCandidates(query);
  const normQueries = [query.title, query.originalTitle]
    .filter((v): v is string => Boolean(v && v.trim()))
    .map((v) => normalizeSearchText(cleanAnimeTitle(v)));

  let best: { entry: RawMadaraEntry; score: number } | null = null;
  for (const entry of entries) {
    const { baseSlug } = normalizeSourceSlug(entry.slug);
    const normEntryTitle = normalizeSearchText(cleanAnimeTitle(entry.title));
    let score = 0;

    if (candidateSlugs.includes(baseSlug) || candidateSlugs.includes(entry.slug.toLowerCase())) {
      score += 100;
    }
    if (normQueries.includes(normEntryTitle)) {
      score += 90;
    } else if (normQueries.some((q) => normEntryTitle.includes(q) || q.includes(normEntryTitle))) {
      score += 35;
    }

    if (entry.lang === 'VF' || /-vf$/i.test(entry.slug)) {
      score += 2;
    }

    if (!best || score > best.score) {
      best = { entry, score };
    }
  }

  return best && best.score > 0 ? best.entry : entries[0];
}

export function parseHlsMasterPlaylist(
  m3u8Text: string,
  masterUrl: string
): Array<{ quality: string; url: string; bandwidth?: number }> {
  const lines = (m3u8Text || '').split(/\r?\n/).map((l) => l.trim());
  const variants: Array<{ quality: string; url: string; bandwidth?: number }> = [];
  const seen = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;

    const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
    const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
    const bandwidth = bwMatch ? Number.parseInt(bwMatch[1], 10) : undefined;
    const width = resMatch ? Number.parseInt(resMatch[1], 10) : 0;
    const height = resMatch ? Number.parseInt(resMatch[2], 10) : 0;

    let nextUri = '';
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j] && !lines[j].startsWith('#')) {
        nextUri = lines[j];
        break;
      }
    }
    if (!nextUri) continue;

    const resolvedUrl = normalizeCandidateUrl(nextUri, masterUrl);
    if (!resolvedUrl) continue;

    const quality =
      width > 0 && height > 0
        ? heightToQualityLabel(width, height)
        : normalizeQualityTag(undefined, resolvedUrl);

    if (!seen.has(quality)) {
      seen.add(quality);
      variants.push({ quality, url: resolvedUrl, bandwidth });
    }
  }

  return variants.sort(
    (a, b) =>
      qualityLabelToHeight(b.quality) - qualityLabelToHeight(a.quality) ||
      (b.bandwidth || 0) - (a.bandwidth || 0)
  );
}

export function isHlsStreamUrl(
  url: string,
  format?: string,
  contentType?: string
): boolean {
  if (format === 'HLS') return true;
  if (contentType && contentType.toLowerCase().includes('mpegurl')) return true;
  return /\.m3u8(?:$|\?)/i.test((url || '').trim());
}

export function isHtmlPayloadSample(contentType: string, sample: string): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
    return true;
  }
  const trimmed = (sample || '').trimStart().toLowerCase();
  return (
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body')
  );
}

export function rewriteHlsPlaylistUrls(
  m3u8Text: string,
  playlistUrl: string,
  proxyPrefix: string
): string {
  const wrapUrl = (rawUri: string): string => {
    const abs = normalizeCandidateUrl(rawUri, playlistUrl);
    if (!abs) return rawUri;
    return `${proxyPrefix}?u=${encodeURIComponent(abs)}`;
  };

  return (m3u8Text || '')
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/gi, (_m, uri) => `URI="${wrapUrl(uri)}"`);
      }
      return wrapUrl(trimmed);
    })
    .join('\n');
}

export function buildDownloadQualityChoices(
  detectedOptions: Array<{ quality: string; url?: string }>,
  probedNativeHeight?: number
): Array<{ quality: string; url?: string; isAutoConverted: boolean }> {
  const nativeCap = probedNativeHeight && probedNativeHeight > 0 ? probedNativeHeight : undefined;

  const filtered = detectedOptions.filter((opt) => {
    if (!nativeCap) return true;
    const h = qualityLabelToHeight(opt.quality);
    return h === 0 || h <= nativeCap;
  });

  if (filtered.length > 0) {
    return filtered
      .map((opt) => ({
        quality: normalizeQualityTag(opt.quality, opt.url || ''),
        url: opt.url,
        isAutoConverted: false,
      }))
      .sort((a, b) => qualityLabelToHeight(b.quality) - qualityLabelToHeight(a.quality));
  }

  if (nativeCap) {
    return [
      {
        quality: `${nativeCap}P`,
        isAutoConverted: false,
      },
    ];
  }

  return [];
}

export function selectBestParallelCandidate<T extends ParallelCandidateInput>(
  candidates: T[]
): T | null {
  const valid = candidates.filter((c) => !c.dead);
  if (valid.length === 0) return null;

  const formatScore = (fmt: ParallelCandidateInput['format']): number => {
    if (fmt === 'MP4') return 4;
    if (fmt === 'VIDEO') return 3;
    if (fmt === 'HLS') return 2;
    return 1;
  };

  const durationScore = (dur?: number): number => {
    if (dur === undefined) return 1;
    if (dur >= 1080) return 2; // Full ~18-24 min episode
    if (dur < 90) return -2; // Pre-roll ad
    return 0; // Truncated split (~13 min)
  };

  const sorted = [...valid].sort((a, b) => {
    const fDiff = formatScore(b.format) - formatScore(a.format);
    if (fDiff !== 0) return fDiff;

    const dDiff = durationScore(b.durationSec) - durationScore(a.durationSec);
    if (dDiff !== 0) return dDiff;

    const pDiff = (b.isPreferred ? 1 : 0) - (a.isPreferred ? 1 : 0);
    if (pDiff !== 0) return pDiff;

    const hA = a.nativeHeight || qualityLabelToHeight(a.maxQualityTag || '');
    const hB = b.nativeHeight || qualityLabelToHeight(b.maxQualityTag || '');
    if (hB !== hA) return hB - hA;

    const qDiff = (b.qualitiesCount || 0) - (a.qualitiesCount || 0);
    if (qDiff !== 0) return qDiff;

    return a.originalIndex - b.originalIndex;
  });

  return sorted[0];
}

export function selectBestSourceResolution<T extends SourceResolutionCandidate>(
  candidates: T[]
): T | null {
  const valid = candidates.filter(
    (c) =>
      c.sourceStatus === 'live_mp4' ||
      c.sourceStatus === 'live_embed' ||
      Boolean(c.hasDirectDownload)
  );
  if (valid.length === 0) return null;

  const formatScore = (c: SourceResolutionCandidate): number => {
    if (c.format === 'MP4') return 4;
    if (c.format === 'VIDEO') return 3;
    if (c.format === 'HLS') return 2;
    return 1;
  };

  const durationScore = (dur?: number): number => {
    if (dur === undefined) return 1;
    if (dur >= 1080) return 2;
    if (dur < 90) return -2;
    return 0;
  };

  const sorted = [...valid].sort((a, b) => {
    const dlDiff = (b.hasDirectDownload ? 1 : 0) - (a.hasDirectDownload ? 1 : 0);
    if (dlDiff !== 0) return dlDiff;

    const fDiff = formatScore(b) - formatScore(a);
    if (fDiff !== 0) return fDiff;

    const dDiff = durationScore(b.durationSec) - durationScore(a.durationSec);
    if (dDiff !== 0) return dDiff;

    const hA = a.nativeHeight || qualityLabelToHeight(a.quality || '');
    const hB = b.nativeHeight || qualityLabelToHeight(b.quality || '');
    if (hB !== hA) return hB - hA;

    const qDiff = (b.qualitiesCount || 0) - (a.qualitiesCount || 0);
    if (qDiff !== 0) return qDiff;

    return (b.hostsCount || 0) - (a.hostsCount || 0);
  });

  return sorted[0];
}

const TMDB_GENRE_MAP: Record<number, string> = {
  10759: 'Action',
  16: 'Animation',
  35: 'Comédie',
  80: 'Thriller',
  99: 'Documentaire',
  18: 'Drame',
  10751: 'Aventure',
  10762: 'Jeunesse',
  9648: 'Mystère',
  10765: 'Fantastique',
  10768: 'Drame',
  10749: 'Romance',
  27: 'Horreur',
  53: 'Thriller',
};

export function mapTmdbTvResultToSeries(raw: {
  id: number;
  name?: string;
  original_name?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  first_air_date?: string;
  vote_average?: number;
  overview?: string;
  genre_ids?: number[];
}): AnimeSeries | null {
  if (!raw || !raw.id || !raw.name) return null;
  const title = cleanAnimeTitle(raw.name);
  if (!title) return null;
  const slug = slugifyAnimeTitle(title);
  if (!slug) return null;

  const year = raw.first_air_date
    ? Number.parseInt(raw.first_air_date.slice(0, 4), 10) || 2024
    : 2024;
  const rating =
    typeof raw.vote_average === 'number' && raw.vote_average > 0
      ? Math.round(raw.vote_average * 10) / 10
      : 8.0;

  const genresSet = new Set<string>();
  const genreIds = Array.isArray(raw.genre_ids) ? raw.genre_ids : [];
  for (const gid of genreIds) {
    const mapped = TMDB_GENRE_MAP[gid];
    if (mapped) genresSet.add(mapped);
  }
  genresSet.add('Animation');

  const overviewLower = (raw.overview || '').toLowerCase();
  const titleLower = title.toLowerCase();

  if (genreIds.includes(10759)) {
    genresSet.add('Shōnen');
  }
  if (genreIds.includes(10765)) {
    genresSet.add('Science-Fiction');
  }
  if (
    overviewLower.includes('autre monde') ||
    overviewLower.includes('reincarn') ||
    overviewLower.includes('réincarn') ||
    overviewLower.includes('téléport') ||
    titleLower.includes('autre monde')
  ) {
    genresSet.add('Isekai');
  }
  if (
    overviewLower.includes('volley') ||
    overviewLower.includes('championnat') ||
    overviewLower.includes('tournoi') ||
    overviewLower.includes('match') ||
    overviewLower.includes('football') ||
    overviewLower.includes('basket') ||
    overviewLower.includes('boxe') ||
    titleLower.includes('tournoi')
  ) {
    genresSet.add('Sport');
  }
  if (genreIds.includes(80) || genreIds.includes(10768)) {
    genresSet.add('Seinen');
  }
  if (genreIds.includes(27) || overviewLower.includes('malédiction') || overviewLower.includes('sanglant')) {
    genresSet.add('Horreur');
  }

  return {
    id: slug,
    slug,
    title,
    originalTitle: raw.original_name || undefined,
    synopsis:
      raw.overview?.trim() ||
      `Série d’animation japonaise (${year}).`,
    year,
    rating,
    genres: Array.from(genresSet).slice(0, 5),
    posterUrl: raw.poster_path ? `https://image.tmdb.org/t/p/w500${raw.poster_path}` : '',
    backdropUrl: raw.backdrop_path
      ? `https://image.tmdb.org/t/p/w1280${raw.backdrop_path}`
      : raw.poster_path
      ? `https://image.tmdb.org/t/p/w780${raw.poster_path}`
      : '',
    accentHue: '#F97316',
    hasVf: true,
    hasVostfr: true,
    defaultLang: 'VF',
    vfEpisodesCount: 12,
    vostfrEpisodesCount: 12,
    isLatest: year >= 2023,
    latestEpisodeLabel: `${year} · ${rating.toFixed(1)} ★`,
    sourceSynced: false,
    tmdbId: raw.id,
  };
}
