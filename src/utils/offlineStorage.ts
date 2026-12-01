import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import type { LanguageMode } from '../types/stream';

export const OFFLINE_CACHE_NAME = 'streamapp-offline-v1';
export const OFFLINE_META_STORAGE_KEY = 'streamapp_offline_videos_v1';
export const OFFLINE_DB_NAME = 'animeapp_offline_db';
export const OFFLINE_DB_VERSION = 1;
export const HLS_SEGMENT_BATCH_SIZE = 3;
export const NATIVE_OFFLINE_ROOT = 'offline_videos';

export const STORE_META = 'videos_meta';
export const STORE_CHUNKS = 'video_chunks';
export const STORE_HLS_SEGMENTS = 'hls_segments';

export interface OfflineVideoMeta {
  id: string;
  animeId: string;
  animeTitle: string;
  episodeNumber: number;
  seasonNumber?: number;
  lang: LanguageMode;
  quality?: string;
  posterUrl?: string;
  mimeType?: string;
  format?: 'MP4' | 'HLS' | 'VIDEO';
  sizeBytes?: number;
  chunksCount?: number;
  segmentsCount?: number;
  playlistManifest?: string;
  nativeDir?: string;
  sourceUrl?: string;
  savedAt: string;
}

export type SaveOfflineVideoInput = Omit<
  OfflineVideoMeta,
  'savedAt' | 'sizeBytes' | 'mimeType' | 'chunksCount' | 'segmentsCount' | 'playlistManifest'
>;

export interface OfflineSaveProgress {
  loaded: number;
  total: number;
  percent: number;
  speedBytesPerSec?: number;
}

export interface CapacitorFilesystemLike {
  mkdir: (opts: { path: string; directory?: Directory; recursive?: boolean }) => Promise<unknown>;
  rmdir: (opts: { path: string; directory?: Directory; recursive?: boolean }) => Promise<unknown>;
  readdir: (opts: {
    path: string;
    directory?: Directory;
  }) => Promise<{ files: Array<{ name: string; type?: string }> }>;
  writeFile: (opts: {
    path: string;
    data: string;
    directory?: Directory;
    encoding?: Encoding;
    recursive?: boolean;
  }) => Promise<{ uri: string }>;
  appendFile: (opts: {
    path: string;
    data: string;
    directory?: Directory;
    encoding?: Encoding;
  }) => Promise<unknown>;
  readFile: (opts: {
    path: string;
    directory?: Directory;
    encoding?: Encoding;
  }) => Promise<{ data: string | Blob }>;
  getUri: (opts: { path: string; directory: Directory }) => Promise<{ uri: string }>;
}

export interface OfflineStorageOverrides {
  idb?: IDBFactory;
  nativeOverride?: boolean;
  filesystemOverride?: CapacitorFilesystemLike;
  convertFileSrcOverride?: (uri: string) => string;
}

export interface SaveVideoOfflineOptions extends OfflineStorageOverrides {
  onProgress?: (progress: OfflineSaveProgress) => void;
  signal?: AbortSignal;
  fallbackProxyUrl?: string;
  fetchFn?: typeof fetch;
}

export type OfflinePlaybackSource =
  | { kind: 'blob'; url: string; meta: OfflineVideoMeta }
  | { kind: 'hls'; id: string; manifestText: string; manifestUrl?: string; meta: OfflineVideoMeta };

export function makeOfflineEpisodeId(
  animeId: string,
  episodeNumber: number,
  lang: LanguageMode,
  seasonNumber = 1
): string {
  const cleanId = String(animeId || '').trim().toLowerCase();
  const cleanSeason = Math.max(1, Number(seasonNumber) || 1);
  const seasonTag = cleanSeason > 1 ? `-s${cleanSeason}` : '';
  return `${cleanId}${seasonTag}-${lang}-${Math.max(1, Number(episodeNumber) || 1)}`;
}

export function sanitizeOfflineFolderId(id: string): string {
  const clean = String(id || '')
    .trim()
    .replace(/[^a-z0-9._-]+/gi, '_')
    .replace(/^_+|_+$/g, '');
  return clean || 'video';
}

export function isCapacitorNative(nativeOverride?: boolean): boolean {
  if (typeof nativeOverride === 'boolean') return nativeOverride;
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  const CHUNK = 0x4000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function resolveOverrides(
  idbOrOpts?: IDBFactory | OfflineStorageOverrides
): OfflineStorageOverrides {
  if (!idbOrOpts) return {};
  if (
    typeof idbOrOpts === 'object' &&
    ('idb' in idbOrOpts ||
      'nativeOverride' in idbOrOpts ||
      'filesystemOverride' in idbOrOpts ||
      'convertFileSrcOverride' in idbOrOpts)
  ) {
    return idbOrOpts;
  }
  return { idb: idbOrOpts as IDBFactory };
}

function getFilesystem(override?: CapacitorFilesystemLike): CapacitorFilesystemLike {
  return override || (Filesystem as unknown as CapacitorFilesystemLike);
}

function convertNativeUri(uri: string, override?: (uri: string) => string): string {
  if (override) return override(uri);
  return Capacitor.convertFileSrc(uri);
}

export function getOfflineCacheRequestUrl(id: string): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : 'https://animeapp.local';
  return `${origin}/__offline_video__/${encodeURIComponent(id)}`;
}

export function formatOfflineBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 Mo';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
  }
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} Go`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

export function formatDownloadSpeed(bytesPerSec?: number): string {
  if (!bytesPerSec || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return '0.0 Mo/s';
  }
  if (bytesPerSec < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytesPerSec / 1024))} Ko/s`;
  }
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} Mo/s`;
}

function isAllowedFetchUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isHlsSourceHint(url: string, format?: string, contentType?: string): boolean {
  if (format === 'HLS') return true;
  if (contentType && /mpegurl|x-mpegurl/i.test(contentType)) return true;
  return /\.m3u8(?:$|\?)|\/api\/hls-proxy\//i.test(url);
}

export interface ParsedHlsPlaylist {
  isMaster: boolean;
  variants: Array<{ bandwidth: number; url: string }>;
  segmentUrls: string[];
  rewrittenOfflineText: string;
}

export function parseHlsMediaPlaylist(
  m3u8Text: string,
  baseUrl: string,
  offlineVideoId = 'offline'
): ParsedHlsPlaylist {
  const lines = m3u8Text.split(/\r?\n/);
  const variants: Array<{ bandwidth: number; url: string }> = [];
  const segmentUrls: string[] = [];
  const rewrittenLines: string[] = [];

  let isMaster = false;
  let pendingBandwidth = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    if (line.startsWith('#EXT-X-STREAM-INF')) {
      isMaster = true;
      const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
      pendingBandwidth = bwMatch ? Number.parseInt(bwMatch[1], 10) : 0;
      rewrittenLines.push(rawLine);
      continue;
    }

    if (!line || line.startsWith('#')) {
      rewrittenLines.push(rawLine);
      continue;
    }

    let resolvedUrl = line;
    try {
      resolvedUrl = new URL(line, baseUrl).toString();
    } catch {
      resolvedUrl = line;
    }

    if (isMaster && pendingBandwidth >= 0) {
      variants.push({ bandwidth: pendingBandwidth, url: resolvedUrl });
      pendingBandwidth = 0;
      rewrittenLines.push(resolvedUrl);
      continue;
    }

    const segIndex = segmentUrls.length;
    segmentUrls.push(resolvedUrl);
    rewrittenLines.push(`idb-seg://${encodeURIComponent(offlineVideoId)}/${segIndex}`);
  }

  variants.sort((a, b) => b.bandwidth - a.bandwidth);

  return {
    isMaster,
    variants,
    segmentUrls,
    rewrittenOfflineText: rewrittenLines.join('\n'),
  };
}

function rewriteHlsTextWithNativeUris(
  rewrittenIdbText: string,
  offlineVideoId: string,
  segmentPlaybackUris: string[]
): string {
  const prefix = `idb-seg://${encodeURIComponent(offlineVideoId)}/`;
  return rewrittenIdbText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith(prefix)) {
        const idx = Number.parseInt(trimmed.slice(prefix.length), 10);
        if (Number.isFinite(idx) && segmentPlaybackUris[idx]) {
          return segmentPlaybackUris[idx];
        }
      }
      return line;
    })
    .join('\n');
}

/**
 * Télécharge une liste de tâches par lots concurrents bornés (3 segments HLS simultanés).
 */
export async function downloadInBatches<T, R>(
  items: T[],
  batchSize: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<R[]> {
  const safeBatch = Math.max(1, Math.floor(batchSize));
  const results: R[] = new Array(items.length);

  for (let start = 0; start < items.length; start += safeBatch) {
    if (signal?.aborted) {
      throw new DOMException('Téléchargement interrompu', 'AbortError');
    }
    const slice = items.slice(start, start + safeBatch);
    const batchOut = await Promise.all(
      slice.map((item, offset) => worker(item, start + offset))
    );
    for (let offset = 0; offset < batchOut.length; offset++) {
      results[start + offset] = batchOut[offset];
    }
  }

  return results;
}

function getIdbFactory(override?: IDBFactory): IDBFactory | null {
  if (override) return override;
  if (typeof indexedDB !== 'undefined') return indexedDB;
  return null;
}

function openOfflineDatabase(factoryOverride?: IDBFactory): Promise<IDBDatabase> {
  const idb = getIdbFactory(factoryOverride);
  if (!idb) {
    return Promise.reject(
      new Error('Le stockage IndexedDB n’est pas disponible sur ce navigateur.')
    );
  }

  return new Promise((resolve, reject) => {
    const req = idb.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        const chunkStore = db.createObjectStore(STORE_CHUNKS, { keyPath: 'key' });
        chunkStore.createIndex('by_video', 'videoId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_HLS_SEGMENTS)) {
        const segStore = db.createObjectStore(STORE_HLS_SEGMENTS, { keyPath: 'key' });
        segStore.createIndex('by_video', 'videoId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Impossible d’ouvrir IndexedDB.'));
  });
}

function idbPut(db: IDBDatabase, storeName: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error(`Erreur écriture ${storeName}`));
  });
}

function idbGet<T>(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error || new Error(`Erreur lecture ${storeName}`));
  });
}

function idbGetAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error || new Error(`Erreur liste ${storeName}`));
  });
}

function idbDelete(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error(`Erreur suppression ${storeName}`));
  });
}

async function deleteVideoRecordsFromStore(
  db: IDBDatabase,
  storeName: string,
  videoId: string
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    if (store.indexNames.contains('by_video')) {
      const idx = store.index('by_video');
      const req = idx.openKeyCursor(IDBKeyRange.only(videoId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          store.delete(cursor.primaryKey);
          cursor.continue();
        }
      };
    } else {
      const allReq = store.getAllKeys();
      allReq.onsuccess = () => {
        const prefix = `${videoId}::`;
        for (const k of allReq.result) {
          if (typeof k === 'string' && k.startsWith(prefix)) {
            store.delete(k);
          }
        }
      };
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error(`Erreur purge ${storeName}`));
  });
}

async function fetchWithDirectFirstFallback(
  primaryUrl: string,
  fallbackProxyUrl: string | undefined,
  signal: AbortSignal | undefined,
  fetchFn: typeof fetch
): Promise<{ response: Response; resolvedUrl: string }> {
  try {
    const res = await fetchFn(primaryUrl, { signal });
    if (res.ok) {
      return { response: res, resolvedUrl: primaryUrl };
    }
    if (fallbackProxyUrl && fallbackProxyUrl !== primaryUrl && isAllowedFetchUrl(fallbackProxyUrl)) {
      const fallbackRes = await fetchFn(fallbackProxyUrl, { signal });
      if (fallbackRes.ok) {
        return { response: fallbackRes, resolvedUrl: fallbackProxyUrl };
      }
    }
    throw new Error(`Impossible de récupérer le média (HTTP ${res.status}).`);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw err;
    if (fallbackProxyUrl && fallbackProxyUrl !== primaryUrl && isAllowedFetchUrl(fallbackProxyUrl)) {
      const fallbackRes = await fetchFn(fallbackProxyUrl, { signal });
      if (!fallbackRes.ok) {
        throw new Error(`Impossible de récupérer le média (HTTP ${fallbackRes.status}).`);
      }
      return { response: fallbackRes, resolvedUrl: fallbackProxyUrl };
    }
    throw err;
  }
}

async function saveVideoOfflineNative(
  meta: SaveOfflineVideoInput,
  streamUrl: string,
  opts: SaveVideoOfflineOptions,
  fetchFn: typeof fetch
): Promise<OfflineVideoMeta> {
  const fs = getFilesystem(opts.filesystemOverride);
  const safeDir = sanitizeOfflineFolderId(meta.id);
  const folderPath = `${NATIVE_OFFLINE_ROOT}/${safeDir}`;
  const startedAtMs = Date.now();
  const signal = opts.signal;

  await fs.rmdir({ path: folderPath, directory: Directory.Data, recursive: true }).catch(() => {});
  await fs.mkdir({ path: folderPath, directory: Directory.Data, recursive: true });

  const { response, resolvedUrl } = await fetchWithDirectFirstFallback(
    streamUrl,
    opts.fallbackProxyUrl,
    signal,
    fetchFn
  );

  const rawContentType = (response.headers.get('content-type') || 'video/mp4')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const isHls = isHlsSourceHint(resolvedUrl, meta.format, rawContentType);

  if (isHls) {
    let manifestUrl = resolvedUrl;
    let manifestText = await response.text();
    const absBase = manifestUrl.startsWith('/')
      ? `https://animeapp.local${manifestUrl}`
      : manifestUrl;
    let parsed = parseHlsMediaPlaylist(manifestText, absBase, meta.id);

    if (parsed.isMaster && parsed.variants.length > 0) {
      const bestVariantUrl = parsed.variants[0].url;
      const varFetch = await fetchFn(bestVariantUrl, { signal });
      if (!varFetch.ok) {
        throw new Error(`Playlist HLS variante inaccessible (HTTP ${varFetch.status}).`);
      }
      manifestUrl = bestVariantUrl;
      manifestText = await varFetch.text();
      parsed = parseHlsMediaPlaylist(manifestText, manifestUrl, meta.id);
    }

    if (parsed.segmentUrls.length === 0) {
      throw new Error('Aucun segment HLS (.ts) détecté dans la playlist.');
    }

    let loadedBytes = 0;
    let completedSegs = 0;
    const totalSegs = parsed.segmentUrls.length;
    const segPlaybackUrls: string[] = new Array(totalSegs);

    await downloadInBatches(
      parsed.segmentUrls,
      HLS_SEGMENT_BATCH_SIZE,
      async (segUrl, index) => {
        const segRes = await fetchFn(segUrl, { signal });
        if (!segRes.ok) {
          throw new Error(`Segment HLS #${index + 1} indisponible (HTTP ${segRes.status}).`);
        }
        const buffer = await segRes.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        loadedBytes += bytes.byteLength;
        completedSegs += 1;

        const segWrite = await fs.writeFile({
          path: `${folderPath}/seg_${index}.ts`,
          data: uint8ArrayToBase64(bytes),
          directory: Directory.Data,
          recursive: true,
        });
        segPlaybackUrls[index] = convertNativeUri(segWrite.uri, opts.convertFileSrcOverride);

        const elapsedSec = Math.max(0.2, (Date.now() - startedAtMs) / 1000);
        const avgSegSize = loadedBytes / Math.max(1, completedSegs);
        const estTotal = Math.round(avgSegSize * totalSegs);
        const percent = Math.min(99, Math.round((completedSegs / totalSegs) * 100));

        opts.onProgress?.({
          loaded: loadedBytes,
          total: Math.max(loadedBytes, estTotal),
          percent,
          speedBytesPerSec: loadedBytes / elapsedSec,
        });
      },
      signal
    );

    const nativeManifest = rewriteHlsTextWithNativeUris(
      parsed.rewrittenOfflineText,
      meta.id,
      segPlaybackUrls
    );
    await fs.writeFile({
      path: `${folderPath}/playlist.m3u8`,
      data: nativeManifest,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });

    const record: OfflineVideoMeta = {
      ...meta,
      seasonNumber: Math.max(1, meta.seasonNumber || 1),
      format: 'HLS',
      mimeType: 'application/vnd.apple.mpegurl',
      sizeBytes: loadedBytes,
      segmentsCount: totalSegs,
      nativeDir: safeDir,
      playlistManifest: nativeManifest,
      sourceUrl: streamUrl,
      savedAt: new Date().toISOString(),
    };

    await fs.writeFile({
      path: `${folderPath}/meta.json`,
      data: JSON.stringify(record),
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    syncMetaSnapshotToLocalStorage(record);
    opts.onProgress?.({ loaded: loadedBytes, total: loadedBytes, percent: 100, speedBytesPerSec: 0 });
    return record;
  }

  // MP4 / WebM natif Android : écriture séquentielle chunk par chunk dans Directory.Data
  const mimeType = rawContentType.startsWith('video/') ? rawContentType : 'video/mp4';
  const totalHeader = Number.parseInt(response.headers.get('content-length') || '0', 10);
  const totalBytes = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : 0;
  const videoFilePath = `${folderPath}/video.mp4`;

  let loaded = 0;
  let chunkIndex = 0;

  const writeNativeChunk = async (bytes: Uint8Array) => {
    const b64 = uint8ArrayToBase64(bytes);
    if (chunkIndex === 0) {
      await fs.writeFile({
        path: videoFilePath,
        data: b64,
        directory: Directory.Data,
        recursive: true,
      });
    } else {
      await fs.appendFile({
        path: videoFilePath,
        data: b64,
        directory: Directory.Data,
      });
    }
    chunkIndex += 1;
  };

  if (response.body) {
    const reader = response.body.getReader();
    const FLUSH_THRESHOLD = 1536 * 1024;
    let pendingParts: Uint8Array[] = [];
    let pendingSize = 0;

    const flushPending = async () => {
      if (pendingSize === 0) return;
      const merged = new Uint8Array(pendingSize);
      let offset = 0;
      for (const p of pendingParts) {
        merged.set(p, offset);
        offset += p.byteLength;
      }
      pendingParts = [];
      pendingSize = 0;
      await writeNativeChunk(merged);
    };

    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        await fs.rmdir({ path: folderPath, directory: Directory.Data, recursive: true }).catch(() => {});
        throw new DOMException('Téléchargement interrompu', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const copy = new Uint8Array(value.byteLength);
        copy.set(value);
        pendingParts.push(copy);
        pendingSize += copy.byteLength;
        loaded += copy.byteLength;

        if (pendingSize >= FLUSH_THRESHOLD) {
          await flushPending();
        }

        const elapsedSec = Math.max(0.2, (Date.now() - startedAtMs) / 1000);
        const percent =
          totalBytes > 0
            ? Math.min(99, Math.round((loaded / totalBytes) * 100))
            : Math.min(95, Math.max(5, Math.round(loaded / (512 * 1024))));
        opts.onProgress?.({
          loaded,
          total: totalBytes || loaded,
          percent,
          speedBytesPerSec: loaded / elapsedSec,
        });
      }
    }

    await flushPending();
  } else {
    const buf = await response.arrayBuffer();
    loaded = buf.byteLength;
    if (loaded > 0) {
      await writeNativeChunk(new Uint8Array(buf));
    }
  }

  if (loaded === 0) {
    throw new Error('Le flux vidéo récupéré est vide.');
  }

  const record: OfflineVideoMeta = {
    ...meta,
    seasonNumber: Math.max(1, meta.seasonNumber || 1),
    format: 'MP4',
    mimeType,
    sizeBytes: loaded,
    chunksCount: chunkIndex,
    nativeDir: safeDir,
    sourceUrl: streamUrl,
    savedAt: new Date().toISOString(),
  };

  await fs.writeFile({
    path: `${folderPath}/meta.json`,
    data: JSON.stringify(record),
    directory: Directory.Data,
    encoding: Encoding.UTF8,
    recursive: true,
  });
  syncMetaSnapshotToLocalStorage(record);
  opts.onProgress?.({ loaded, total: totalBytes || loaded, percent: 100, speedBytesPerSec: 0 });
  return record;
}

export async function saveVideoOffline(
  meta: SaveOfflineVideoInput,
  streamUrl: string,
  onProgressOrOptions?: ((progress: OfflineSaveProgress) => void) | SaveVideoOfflineOptions
): Promise<OfflineVideoMeta> {
  const opts: SaveVideoOfflineOptions =
    typeof onProgressOrOptions === 'function'
      ? { onProgress: onProgressOrOptions }
      : onProgressOrOptions || {};
  const fetchFn = opts.fetchFn || fetch;
  const signal = opts.signal;

  if (!isAllowedFetchUrl(streamUrl)) {
    throw new Error('URL vidéo invalide pour la mise en cache.');
  }

  // Plateforme native Android (Capacitor Filesystem Directory.Data)
  if (isCapacitorNative(opts.nativeOverride)) {
    return saveVideoOfflineNative(meta, streamUrl, opts, fetchFn);
  }

  const db = await openOfflineDatabase(opts.idb);
  const startedAtMs = Date.now();

  try {
    const { response, resolvedUrl } = await fetchWithDirectFirstFallback(
      streamUrl,
      opts.fallbackProxyUrl,
      signal,
      fetchFn
    );

    const rawContentType = (response.headers.get('content-type') || 'video/mp4')
      .split(';')[0]
      .trim()
      .toLowerCase();

    const isHls = isHlsSourceHint(resolvedUrl, meta.format, rawContentType);

    if (isHls) {
      let manifestUrl = resolvedUrl;
      let manifestText = await response.text();
      const absBase = manifestUrl.startsWith('/')
        ? `https://animeapp.local${manifestUrl}`
        : manifestUrl;
      let parsed = parseHlsMediaPlaylist(manifestText, absBase, meta.id);

      if (parsed.isMaster && parsed.variants.length > 0) {
        const bestVariantUrl = parsed.variants[0].url;
        const varFetch = await fetchFn(bestVariantUrl, { signal });
        if (!varFetch.ok) {
          throw new Error(`Playlist HLS variante inaccessible (HTTP ${varFetch.status}).`);
        }
        manifestUrl = bestVariantUrl;
        manifestText = await varFetch.text();
        parsed = parseHlsMediaPlaylist(manifestText, manifestUrl, meta.id);
      }

      if (parsed.segmentUrls.length === 0) {
        throw new Error('Aucun segment HLS (.ts) détecté dans la playlist.');
      }

      await deleteVideoRecordsFromStore(db, STORE_HLS_SEGMENTS, meta.id);
      await deleteVideoRecordsFromStore(db, STORE_CHUNKS, meta.id);

      let loadedBytes = 0;
      let completedSegs = 0;
      const totalSegs = parsed.segmentUrls.length;

      await downloadInBatches(
        parsed.segmentUrls,
        HLS_SEGMENT_BATCH_SIZE,
        async (segUrl, index) => {
          const segRes = await fetchFn(segUrl, { signal });
          if (!segRes.ok) {
            throw new Error(`Segment HLS #${index + 1} indisponible (HTTP ${segRes.status}).`);
          }
          const buffer = await segRes.arrayBuffer();
          loadedBytes += buffer.byteLength;
          completedSegs += 1;

          await idbPut(db, STORE_HLS_SEGMENTS, {
            key: `${meta.id}::${index}`,
            videoId: meta.id,
            index,
            uri: segUrl,
            buffer,
            contentType: segRes.headers.get('content-type') || 'video/mp2t',
          });

          const elapsedSec = Math.max(0.2, (Date.now() - startedAtMs) / 1000);
          const avgSegSize = loadedBytes / Math.max(1, completedSegs);
          const estTotal = Math.round(avgSegSize * totalSegs);
          const percent = Math.min(99, Math.round((completedSegs / totalSegs) * 100));

          opts.onProgress?.({
            loaded: loadedBytes,
            total: Math.max(loadedBytes, estTotal),
            percent,
            speedBytesPerSec: loadedBytes / elapsedSec,
          });
        },
        signal
      );

      const record: OfflineVideoMeta = {
        ...meta,
        seasonNumber: Math.max(1, meta.seasonNumber || 1),
        format: 'HLS',
        mimeType: 'application/vnd.apple.mpegurl',
        sizeBytes: loadedBytes,
        segmentsCount: parsed.segmentUrls.length,
        playlistManifest: parsed.rewrittenOfflineText,
        sourceUrl: streamUrl,
        savedAt: new Date().toISOString(),
      };

      await idbPut(db, STORE_META, record);
      syncMetaSnapshotToLocalStorage(record);
      opts.onProgress?.({ loaded: loadedBytes, total: loadedBytes, percent: 100, speedBytesPerSec: 0 });
      return record;
    }

    // Flux MP4 / WebM direct via ReadableStream -> écriture disque chunk-by-chunk dans IndexedDB
    const mimeType = rawContentType.startsWith('video/') ? rawContentType : 'video/mp4';
    const totalHeader = Number.parseInt(response.headers.get('content-length') || '0', 10);
    const totalBytes = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : 0;

    await deleteVideoRecordsFromStore(db, STORE_CHUNKS, meta.id);
    await deleteVideoRecordsFromStore(db, STORE_HLS_SEGMENTS, meta.id);

    let loaded = 0;
    let chunkIndex = 0;

    if (response.body) {
      const reader = response.body.getReader();
      const FLUSH_THRESHOLD = 1536 * 1024;
      let pendingParts: Uint8Array[] = [];
      let pendingSize = 0;

      const flushPending = async () => {
        if (pendingSize === 0) return;
        const merged = new Uint8Array(pendingSize);
        let offset = 0;
        for (const p of pendingParts) {
          merged.set(p, offset);
          offset += p.byteLength;
        }
        pendingParts = [];
        pendingSize = 0;
        const buffer = merged.buffer;
        await idbPut(db, STORE_CHUNKS, {
          key: `${meta.id}::${chunkIndex}`,
          videoId: meta.id,
          index: chunkIndex,
          buffer,
        });
        chunkIndex += 1;
      };

      while (true) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => {});
          throw new DOMException('Téléchargement interrompu', 'AbortError');
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const copy = new Uint8Array(value.byteLength);
          copy.set(value);
          pendingParts.push(copy);
          pendingSize += copy.byteLength;
          loaded += copy.byteLength;

          if (pendingSize >= FLUSH_THRESHOLD) {
            await flushPending();
          }

          const elapsedSec = Math.max(0.2, (Date.now() - startedAtMs) / 1000);
          const percent =
            totalBytes > 0
              ? Math.min(99, Math.round((loaded / totalBytes) * 100))
              : Math.min(95, Math.max(5, Math.round(loaded / (512 * 1024))));
          opts.onProgress?.({
            loaded,
            total: totalBytes || loaded,
            percent,
            speedBytesPerSec: loaded / elapsedSec,
          });
        }
      }

      await flushPending();
    } else {
      const buf = await response.arrayBuffer();
      loaded = buf.byteLength;
      if (loaded > 0) {
        await idbPut(db, STORE_CHUNKS, {
          key: `${meta.id}::0`,
          videoId: meta.id,
          index: 0,
          buffer: buf,
        });
        chunkIndex = 1;
      }
    }

    if (loaded === 0) {
      throw new Error('Le flux vidéo récupéré est vide.');
    }

    const record: OfflineVideoMeta = {
      ...meta,
      seasonNumber: Math.max(1, meta.seasonNumber || 1),
      format: 'MP4',
      mimeType,
      sizeBytes: loaded,
      chunksCount: chunkIndex,
      sourceUrl: streamUrl,
      savedAt: new Date().toISOString(),
    };

    await idbPut(db, STORE_META, record);
    syncMetaSnapshotToLocalStorage(record);
    opts.onProgress?.({ loaded, total: totalBytes || loaded, percent: 100, speedBytesPerSec: 0 });
    return record;
  } finally {
    db.close();
  }
}

function syncMetaSnapshotToLocalStorage(record: OfflineVideoMeta): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(OFFLINE_META_STORAGE_KEY);
    const list = raw ? (JSON.parse(raw) as OfflineVideoMeta[]) : [];
    const safeList = Array.isArray(list) ? list.filter((x) => x.id !== record.id) : [];
    const lightRecord: OfflineVideoMeta = { ...record, playlistManifest: undefined };
    localStorage.setItem(OFFLINE_META_STORAGE_KEY, JSON.stringify([lightRecord, ...safeList]));
  } catch {
    // ignore
  }
}

function removeMetaSnapshotFromLocalStorage(id: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(OFFLINE_META_STORAGE_KEY);
    if (!raw) return;
    const list = JSON.parse(raw) as OfflineVideoMeta[];
    if (Array.isArray(list)) {
      localStorage.setItem(
        OFFLINE_META_STORAGE_KEY,
        JSON.stringify(list.filter((x) => x.id !== id))
      );
    }
  } catch {
    // ignore
  }
}

export async function getOfflineHlsSegment(
  videoId: string,
  index: number,
  idbOverride?: IDBFactory
): Promise<ArrayBuffer | null> {
  try {
    const db = await openOfflineDatabase(idbOverride);
    try {
      const rec = await idbGet<{ buffer?: ArrayBuffer }>(
        db,
        STORE_HLS_SEGMENTS,
        `${videoId}::${index}`
      );
      return rec?.buffer || null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function getOfflinePlaybackSource(
  id: string,
  idbOrOpts?: IDBFactory | OfflineStorageOverrides
): Promise<OfflinePlaybackSource | null> {
  if (!id) return null;
  const opts = resolveOverrides(idbOrOpts);

  if (isCapacitorNative(opts.nativeOverride)) {
    try {
      const fs = getFilesystem(opts.filesystemOverride);
      const safeDir = sanitizeOfflineFolderId(id);
      const folderPath = `${NATIVE_OFFLINE_ROOT}/${safeDir}`;
      const metaRead = await fs.readFile({
        path: `${folderPath}/meta.json`,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      const meta = JSON.parse(String(metaRead.data)) as OfflineVideoMeta;

      if (meta.format === 'HLS') {
        const playlistUriRes = await fs.getUri({
          path: `${folderPath}/playlist.m3u8`,
          directory: Directory.Data,
        });
        const manifestRead = await fs
          .readFile({
            path: `${folderPath}/playlist.m3u8`,
            directory: Directory.Data,
            encoding: Encoding.UTF8,
          })
          .catch(() => null);
        return {
          kind: 'hls',
          id: meta.id,
          manifestText: manifestRead ? String(manifestRead.data) : meta.playlistManifest || '',
          manifestUrl: convertNativeUri(playlistUriRes.uri, opts.convertFileSrcOverride),
          meta,
        };
      }

      const uriRes = await fs.getUri({
        path: `${folderPath}/video.mp4`,
        directory: Directory.Data,
      });
      return {
        kind: 'blob',
        url: convertNativeUri(uriRes.uri, opts.convertFileSrcOverride),
        meta,
      };
    } catch {
      return null;
    }
  }

  try {
    const db = await openOfflineDatabase(opts.idb);
    try {
      const meta = await idbGet<OfflineVideoMeta>(db, STORE_META, id);
      if (meta) {
        if (meta.format === 'HLS' && meta.playlistManifest) {
          return {
            kind: 'hls',
            id: meta.id,
            manifestText: meta.playlistManifest,
            meta,
          };
        }

        const chunksCount = meta.chunksCount || 0;
        const buffers: ArrayBuffer[] = [];
        for (let idx = 0; idx < chunksCount; idx++) {
          const chunk = await idbGet<{ buffer?: ArrayBuffer }>(
            db,
            STORE_CHUNKS,
            `${id}::${idx}`
          );
          if (chunk?.buffer) {
            buffers.push(chunk.buffer);
          }
        }
        if (buffers.length > 0) {
          const blob = new Blob(buffers, { type: meta.mimeType || 'video/mp4' });
          return {
            kind: 'blob',
            url: URL.createObjectURL(blob),
            meta,
          };
        }
      }
    } finally {
      db.close();
    }
  } catch {
    // Fallback to legacy Cache API if available
  }

  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      const match = await cache.match(getOfflineCacheRequestUrl(id));
      if (match) {
        const blob = await match.blob();
        if (blob && blob.size > 0) {
          return {
            kind: 'blob',
            url: URL.createObjectURL(blob),
            meta: {
              id,
              animeId: id,
              animeTitle: id,
              episodeNumber: 1,
              lang: 'VF',
              savedAt: new Date().toISOString(),
            },
          };
        }
      }
    } catch {
      // ignore
    }
  }

  return null;
}

export async function getOfflineVideoUrl(
  id: string,
  idbOrOpts?: IDBFactory | OfflineStorageOverrides
): Promise<string | null> {
  const source = await getOfflinePlaybackSource(id, idbOrOpts);
  if (source?.kind === 'blob') return source.url;
  return null;
}

export async function listOfflineVideos(
  idbOrOpts?: IDBFactory | OfflineStorageOverrides
): Promise<OfflineVideoMeta[]> {
  const opts = resolveOverrides(idbOrOpts);

  if (isCapacitorNative(opts.nativeOverride)) {
    try {
      const fs = getFilesystem(opts.filesystemOverride);
      const listing = await fs.readdir({
        path: NATIVE_OFFLINE_ROOT,
        directory: Directory.Data,
      });
      const out: OfflineVideoMeta[] = [];
      for (const entry of listing.files || []) {
        try {
          const metaRead = await fs.readFile({
            path: `${NATIVE_OFFLINE_ROOT}/${entry.name}/meta.json`,
            directory: Directory.Data,
            encoding: Encoding.UTF8,
          });
          const parsed = JSON.parse(String(metaRead.data)) as OfflineVideoMeta;
          if (parsed && parsed.id) out.push(parsed);
        } catch {
          // ignore incomplete folder
        }
      }
      return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    } catch {
      return [];
    }
  }

  try {
    const db = await openOfflineDatabase(opts.idb);
    try {
      const all = await idbGetAll<OfflineVideoMeta>(db, STORE_META);
      return all.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export async function deleteOfflineVideo(
  id: string,
  idbOrOpts?: IDBFactory | OfflineStorageOverrides
): Promise<void> {
  const opts = resolveOverrides(idbOrOpts);
  removeMetaSnapshotFromLocalStorage(id);

  if (isCapacitorNative(opts.nativeOverride)) {
    try {
      const fs = getFilesystem(opts.filesystemOverride);
      const safeDir = sanitizeOfflineFolderId(id);
      await fs.rmdir({
        path: `${NATIVE_OFFLINE_ROOT}/${safeDir}`,
        directory: Directory.Data,
        recursive: true,
      });
    } catch {
      // ignore missing directory
    }
    return;
  }

  try {
    const db = await openOfflineDatabase(opts.idb);
    try {
      await idbDelete(db, STORE_META, id);
      await deleteVideoRecordsFromStore(db, STORE_CHUNKS, id);
      await deleteVideoRecordsFromStore(db, STORE_HLS_SEGMENTS, id);
    } finally {
      db.close();
    }
  } catch {
    // ignore
  }

  if (typeof caches !== 'undefined' && id) {
    try {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      await cache.delete(getOfflineCacheRequestUrl(id));
    } catch {
      // ignore
    }
  }
}
