import { contributeStreamsSmart, isNativeCapacitorApp } from './directSupabase';
import type { LanguageMode } from '../types/stream';
import {
  extractDirectMediaUrlsFromHtml,
  extractEmbedMediaStreams,
  isHlsStreamUrl,
  isIgnoredVideoHost,
  isSafePublicHttpUrl,
} from './source1Parser';
import { Source3Parser } from './source3Parser';

export interface ExtractedMediaCandidate {
  url: string;
  format: 'MP4' | 'HLS' | 'VIDEO' | 'EMBED';
  quality: string;
  label: string;
  isDirectDownload: boolean;
}

export async function extractMediaFromUrlClientFirst(
  inputUrl: string
): Promise<ExtractedMediaCandidate[]> {
  const trimmed = inputUrl.trim();
  if (!isSafePublicHttpUrl(trimmed) || isIgnoredVideoHost(trimmed)) {
    throw new Error('URL invalide ou hébergeur non supporté.');
  }

  // 1. Flux média direct (.mp4 / .webm / .m3u8) sans aucun appel serveur
  if (isHlsStreamUrl(trimmed) || /\.(mp4|webm|mkv|mov)(?:\?|$)/i.test(trimmed)) {
    const format = isHlsStreamUrl(trimmed) ? 'HLS' : 'MP4';
    return [
      {
        url: trimmed,
        format,
        quality: '720P',
        label: `Flux direct (${format})`,
        isDirectDownload: true,
      },
    ];
  }

  // 2. Extraction directe depuis le navigateur ou CapacitorHttp natif sur APK (0 charge serveur)
  try {
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), 7000);
    const clientRes = await fetch(trimmed, { signal: ac.signal }).finally(() =>
      window.clearTimeout(timer)
    );
    if (clientRes.ok) {
      const ct = (clientRes.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('video/') || ct.includes('mpegurl')) {
        const fmt = ct.includes('mpegurl') ? 'HLS' : 'MP4';
        return [
          {
            url: trimmed,
            format: fmt,
            quality: '720P',
            label: `Flux direct (${fmt})`,
            isDirectDownload: true,
          },
        ];
      }

      const html = (await clientRes.text()).slice(0, 1500 * 1024);
      const found: ExtractedMediaCandidate[] = [];
      const seen = new Set<string>();
      const push = (item: ExtractedMediaCandidate) => {
        if (!isSafePublicHttpUrl(item.url) || isIgnoredVideoHost(item.url) || seen.has(item.url)) {
          return;
        }
        seen.add(item.url);
        found.push(item);
      };

      for (const d of extractDirectMediaUrlsFromHtml(html, trimmed)) {
        push({
          url: d.url,
          format: d.format,
          quality: d.quality || '720P',
          label: `${d.format} · ${d.quality || '720P'}`,
          isDirectDownload: true,
        });
      }
      const emb = extractEmbedMediaStreams(trimmed, html);
      if (emb) {
        for (const opt of emb.options) {
          push({
            url: opt.url,
            format: emb.format,
            quality: opt.quality || '720P',
            label: `${emb.format} · ${opt.quality || '720P'}`,
            isDirectDownload: true,
          });
        }
      }
      for (const st of Source3Parser.extractStreams(html, trimmed)) {
        push({
          url: st.url,
          format: st.format,
          quality: st.quality || '720P',
          label: st.label,
          isDirectDownload: st.isDirectDownload || st.format === 'HLS' || st.format === 'MP4',
        });
      }

      if (found.length > 0) {
        return found;
      }
    }
  } catch {
    // CORS navigateur : bascule sur l'extracteur serveur si non natif
  }

  if (isNativeCapacitorApp()) {
    throw new Error('Aucun flux vidéo direct détecté sur cette URL.');
  }

  // 3. Fallback léger serveur (/api/extract-media, fetch + parsing HTML sans Chromium)
  const serverRes = await fetch('/api/extract-media', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: trimmed }),
  });
  const payload = (await serverRes.json().catch(() => ({}))) as {
    streams?: ExtractedMediaCandidate[];
    error?: string;
  };
  if (!serverRes.ok || !payload.streams || payload.streams.length === 0) {
    throw new Error(payload.error || 'Aucun flux vidéo détecté sur cette page.');
  }
  return payload.streams;
}

/**
 * Règle anti-doublon client : ne déclenche la soumission collaborative que si l'épisode
 * est absent de la base (isLiveSource === false).
 */
export async function contributeMissingEpisodeStreams(params: {
  animeId: string;
  animeTitle: string;
  seasonNumber?: number;
  episodeNumber: number;
  lang: LanguageMode;
  isAlreadyInDb: boolean;
  streams: Array<{ url: string; playerLabel?: string; format?: string; quality?: string }>;
}): Promise<boolean> {
  return contributeStreamsSmart(params);
}
