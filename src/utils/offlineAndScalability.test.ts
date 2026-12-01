import test from 'node:test';
import assert from 'node:assert/strict';
import { clampBotCount, BackgroundCatalogWorker } from '../../server/backgroundWorker.ts';
import type { AnimeReportItem, AnimeSeries } from '../types/stream.ts';
import { contributeMissingEpisodeStreams } from './clientExtractor.ts';
import {
  contributeStreamsSmart,
  initDynamicSourceUrls,
  isDirectSupabaseEnabled,
  prepareStreamsForSafeInsert,
} from './directSupabase.ts';
import { DOWNLOAD_QUEUE_STORAGE_KEY, DownloadQueueManager } from './downloadQueue.ts';
import {
  deleteOfflineVideo,
  downloadInBatches,
  formatDownloadSpeed,
  formatOfflineBytes,
  getOfflineHlsSegment,
  getOfflinePlaybackSource,
  getOfflineVideoUrl,
  listOfflineVideos,
  makeOfflineEpisodeId,
  OFFLINE_META_STORAGE_KEY,
  parseHlsMediaPlaylist,
  saveVideoOffline,
  type CapacitorFilesystemLike,
} from './offlineStorage.ts';
import {
  createEmptyMemoryState,
  hasAnyPendingBrokenReportForAnime,
  hasPendingBrokenReportForEpisode,
  hasValidEpisodeStreamInDb,
  recordAnimeAvailability,
  recordWorkingPlayer,
} from './playbackMemory.ts';
import { getSource1BaseUrl, SOURCE_URLS_STORAGE_KEY } from './source1Parser.ts';
import { Source2Parser } from './source2Parser.ts';
import { Source3Parser } from './source3Parser.ts';
import { pickNextAnimeForWorker } from './workerQueue.ts';

function createMockIdbFactory(): IDBFactory {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();

  class MockRequest<T = unknown> {
    result!: T;
    error: DOMException | null = null;
    onsuccess: ((this: IDBRequest<T>, ev: Event) => unknown) | null = null;
    onerror: ((this: IDBRequest<T>, ev: Event) => unknown) | null = null;
    onupgradeneeded: ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null = null;
  }

  function makeDb(dbStores: Map<string, Map<string, unknown>>): IDBDatabase {
    const storeNamesList = {
      contains: (name: string) => dbStores.has(name),
    } as DOMStringList;

    const dbObj = {
      objectStoreNames: storeNamesList,
      createObjectStore: (name: string) => {
        if (!dbStores.has(name)) {
          dbStores.set(name, new Map());
        }
        return {
          createIndex: () => ({}),
        } as unknown as IDBObjectStore;
      },
      transaction: (storeName: string) => {
        const map = dbStores.get(storeName) || new Map<string, unknown>();
        dbStores.set(storeName, map);

        const tx = {
          oncomplete: null as ((ev: Event) => unknown) | null,
          onerror: null as ((ev: Event) => unknown) | null,
          error: null as DOMException | null,
          objectStore: () => ({
            indexNames: { contains: () => false },
            put: (value: Record<string, unknown>) => {
              const key = String(value.id ?? value.key ?? '');
              map.set(key, value);
              const req = new MockRequest();
              req.result = key;
              queueMicrotask(() => {
                req.onsuccess?.call(req as unknown as IDBRequest, new Event('success'));
                tx.oncomplete?.(new Event('complete'));
              });
              return req as unknown as IDBRequest;
            },
            get: (key: IDBValidKey) => {
              const req = new MockRequest();
              req.result = map.get(String(key));
              queueMicrotask(() => {
                req.onsuccess?.call(req as unknown as IDBRequest, new Event('success'));
              });
              return req as unknown as IDBRequest;
            },
            getAll: () => {
              const req = new MockRequest();
              req.result = Array.from(map.values());
              queueMicrotask(() => {
                req.onsuccess?.call(req as unknown as IDBRequest, new Event('success'));
              });
              return req as unknown as IDBRequest;
            },
            getAllKeys: () => {
              const req = new MockRequest();
              req.result = Array.from(map.keys());
              queueMicrotask(() => {
                req.onsuccess?.call(req as unknown as IDBRequest, new Event('success'));
                queueMicrotask(() => tx.oncomplete?.(new Event('complete')));
              });
              return req as unknown as IDBRequest;
            },
            delete: (key: IDBValidKey) => {
              map.delete(String(key));
              const req = new MockRequest();
              queueMicrotask(() => {
                req.onsuccess?.call(req as unknown as IDBRequest, new Event('success'));
                tx.oncomplete?.(new Event('complete'));
              });
              return req as unknown as IDBRequest;
            },
          }),
        };
        return tx as unknown as IDBTransaction;
      },
      close: () => {},
    };
    return dbObj as unknown as IDBDatabase;
  }

  return {
    open: (name: string) => {
      const req = new MockRequest<IDBDatabase>();
      const existed = databases.has(name);
      const stores = databases.get(name) || new Map<string, Map<string, unknown>>();
      databases.set(name, stores);
      const db = makeDb(stores);
      req.result = db;
      queueMicrotask(() => {
        if (!existed) {
          req.onupgradeneeded?.call(
            req as unknown as IDBOpenDBRequest,
            new Event('upgradeneeded') as IDBVersionChangeEvent
          );
        }
        req.onsuccess?.call(req as unknown as IDBRequest<IDBDatabase>, new Event('success'));
      });
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

function makeSampleSeries(id: string, title = id): AnimeSeries {
  return {
    id,
    slug: id,
    title,
    synopsis: 'Synopsis',
    year: 2024,
    rating: 8.6,
    genres: ['Action'],
    posterUrl: '/poster.jpg',
    backdropUrl: '/bg.jpg',
    accentHue: '#F97316',
    hasVf: true,
    hasVostfr: true,
    defaultLang: 'VF',
    vfEpisodesCount: 12,
    vostfrEpisodesCount: 12,
    isLatest: false,
    latestEpisodeLabel: '12 ép.',
    sourceSynced: true,
  };
}

test('clampBotCount defaults to 2 and caps at 4 unless explicitly overridden', () => {
  assert.equal(clampBotCount(undefined), 2);
  assert.equal(clampBotCount(''), 2);
  assert.equal(clampBotCount('0'), 2);
  assert.equal(clampBotCount(3), 3);
  assert.equal(clampBotCount(8, false), 4);
  assert.equal(clampBotCount(8, true), 8);
  assert.equal(clampBotCount(20, true), 10);
});

test('BackgroundCatalogWorker defaults to maxBotsCount 2 and skips unconfigured catalog scans', async () => {
  const prevEnv = process.env.BACKGROUND_BOT_COUNT;
  delete process.env.BACKGROUND_BOT_COUNT;
  let verifyCalls = 0;

  try {
    const worker = new BackgroundCatalogWorker({
      getSourcesFingerprint: () => 'fp',
      isConfigured: () => false,
      getCatalog: async () => [makeSampleSeries('bleach', 'Bleach')],
      verifySeries: async () => {
        verifyCalls += 1;
        return {
          status: 'available',
          vfEpisodesCount: 12,
          vostfrEpisodesCount: 12,
        };
      },
    });
    const snap = worker.getSwarmStatus();
    assert.equal(snap.maxBotsCount, 2);

    const ran = await worker.triggerNow();
    assert.equal(ran, false);
    assert.equal(verifyCalls, 0);
  } finally {
    if (prevEnv !== undefined) {
      process.env.BACKGROUND_BOT_COUNT = prevEnv;
    }
  }
});

test('Anti-duplicate helpers detect valid DB streams and prioritize pending broken reports', () => {
  let mem = createEmptyMemoryState();
  assert.equal(hasValidEpisodeStreamInDb(mem, 'naruto', 'VF', 1, 1), false);

  mem = recordWorkingPlayer(mem, {
    animeId: 'naruto',
    seasonNumber: 1,
    lang: 'VF',
    episodeNumber: 1,
    hostIndex: 0,
    playerLabel: 'LECTEUR myTV',
    format: 'MP4',
    quality: '1080P',
    source: 'source1',
  });
  assert.equal(hasValidEpisodeStreamInDb(mem, 'naruto', 'VF', 1, 1), true);
  assert.equal(hasValidEpisodeStreamInDb(mem, 'naruto', 'VF', 2, 1), false);

  const reports: AnimeReportItem[] = [
    {
      id: 'r1',
      kind: 'broken_episode',
      animeId: 'naruto',
      title: 'Naruto',
      lang: 'VF',
      episodeNumber: 1,
      count: 1,
      status: 'pending',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  ];
  assert.equal(hasPendingBrokenReportForEpisode(reports, 'naruto', 'VF', 1), true);
  assert.equal(hasPendingBrokenReportForEpisode(reports, 'naruto', 'VOSTFR', 1), false);
  assert.equal(hasAnyPendingBrokenReportForAnime(reports, 'naruto'), true);

  mem = recordAnimeAvailability(mem, {
    animeId: 'naruto',
    title: 'Naruto',
    available: true,
    vfEpisodesCount: 1,
    vostfrEpisodesCount: 0,
    sourcesFingerprint: 'fp',
    scanComplete: true,
  });

  const completeNarutoSeries = {
    ...makeSampleSeries('naruto', 'Naruto'),
    hasVostfr: false,
    vfEpisodesCount: 1,
    vostfrEpisodesCount: 0,
  };

  // Without pending reports, already-available series with analyzed streams is NOT picked
  const skipped = pickNextAnimeForWorker(
    [completeNarutoSeries],
    mem,
    'fp',
    Date.now(),
    new Set(),
    new Set(),
    false,
    false,
    new Set()
  );
  assert.equal(skipped, null);

  // With a pending user broken report, worker re-picks it immediately
  const prioritized = pickNextAnimeForWorker(
    [completeNarutoSeries],
    mem,
    'fp',
    Date.now(),
    new Set(),
    new Set(),
    false,
    false,
    new Set(['naruto'])
  );
  assert.equal(prioritized?.id, 'naruto');
});

test('parseHlsMediaPlaylist resolves variants & rewrites segments to idb-seg:// and downloadInBatches caps concurrency at 3', async () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480',
    'low/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3200000,RESOLUTION=1920x1080',
    'high/index.m3u8',
  ].join('\n');

  const parsedMaster = parseHlsMediaPlaylist(master, 'https://cdn.example.com/v/master.m3u8', 'ep1');
  assert.equal(parsedMaster.isMaster, true);
  assert.equal(parsedMaster.variants.length, 2);
  assert.equal(parsedMaster.variants[0].url, 'https://cdn.example.com/v/high/index.m3u8');

  const media = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXTINF:6.0,',
    'seg0.ts',
    '#EXTINF:6.0,',
    'seg1.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');

  const parsedMedia = parseHlsMediaPlaylist(media, 'https://cdn.example.com/v/high/index.m3u8', 'bleach-VF-1');
  assert.equal(parsedMedia.isMaster, false);
  assert.deepEqual(parsedMedia.segmentUrls, [
    'https://cdn.example.com/v/high/seg0.ts',
    'https://cdn.example.com/v/high/seg1.ts',
  ]);
  assert.ok(parsedMedia.rewrittenOfflineText.includes('idb-seg://bleach-VF-1/0'));
  assert.ok(parsedMedia.rewrittenOfflineText.includes('idb-seg://bleach-VF-1/1'));

  let inFlight = 0;
  let maxConcurrent = 0;
  const items = [0, 1, 2, 3, 4, 5, 6];
  const out = await downloadInBatches(items, 3, async (item) => {
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    await new Promise((r) => setTimeout(r, 15));
    inFlight -= 1;
    return item * 2;
  });
  assert.equal(maxConcurrent <= 3, true);
  assert.deepEqual(out, [0, 2, 4, 6, 8, 10, 12]);
  assert.equal(formatDownloadSpeed(2.5 * 1024 * 1024), '2.5 Mo/s');
});

test('IndexedDB offlineStorage saves MP4 ReadableStream & HLS segments (batch of 3) with proxy fallback and deletes cleanly', async () => {
  assert.equal(makeOfflineEpisodeId('Bleach', 1, 'VF', 1), 'bleach-VF-1');
  assert.equal(makeOfflineEpisodeId('Jujutsu Kaisen', 5, 'VOSTFR', 2), 'jujutsu kaisen-s2-VOSTFR-5');
  assert.equal(formatOfflineBytes(512 * 1024), '512 Ko');
  assert.equal(formatOfflineBytes(12.5 * 1024 * 1024), '12.5 Mo');

  const storageMap = new Map<string, string>();
  const mockIdb = createMockIdbFactory();
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevCreateObjectURL = URL.createObjectURL;

  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => storageMap.set(k, v),
  };
  URL.createObjectURL = () => 'blob:https://animeapp.local/mock-offline-video';

  const mp4Bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
  const mockFetchMp4 = (async (url: RequestInfo | URL) => {
    const str = String(url);
    if (str.startsWith('https://blocked-cors.example/')) {
      throw new TypeError('Failed to fetch (CORS)');
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(mp4Bytes.slice(0, 6));
        controller.enqueue(mp4Bytes.slice(6));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(mp4Bytes.byteLength),
      },
    });
  }) as typeof fetch;

  try {
    let lastPct = 0;
    const savedMp4 = await saveVideoOffline(
      {
        id: 'bleach-VF-1',
        animeId: 'bleach',
        animeTitle: 'Bleach',
        episodeNumber: 1,
        seasonNumber: 1,
        lang: 'VF',
        quality: '1080P',
      },
      'https://blocked-cors.example/ep1.mp4',
      {
        idb: mockIdb,
        fetchFn: mockFetchMp4,
        fallbackProxyUrl: '/api/stream-proxy/token123?download=1',
        onProgress: (p) => {
          lastPct = p.percent;
        },
      }
    );

    assert.equal(savedMp4.id, 'bleach-VF-1');
    assert.equal(savedMp4.format, 'MP4');
    assert.equal(savedMp4.sizeBytes, mp4Bytes.byteLength);
    assert.equal(lastPct, 100);
    assert.ok(storageMap.get(OFFLINE_META_STORAGE_KEY)?.includes('bleach-VF-1'));

    const listed = await listOfflineVideos(mockIdb);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].animeTitle, 'Bleach');

    const blobUrl = await getOfflineVideoUrl('bleach-VF-1', mockIdb);
    assert.equal(blobUrl, 'blob:https://animeapp.local/mock-offline-video');

    // Now test HLS offline download (4 segments in batches of 3)
    const segBytes = new Uint8Array([0x47, 0x40, 0x11, 0x10]);
    const mockFetchHls = (async (url: RequestInfo | URL) => {
      const str = String(url);
      if (str.endsWith('master.m3u8')) {
        return new Response(
          [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:BANDWIDTH=1500000',
            'playlist.m3u8',
            '#EXT-X-ENDLIST',
          ].join('\n'),
          { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }
        );
      }
      if (str.endsWith('playlist.m3u8')) {
        return new Response(
          [
            '#EXTM3U',
            '#EXTINF:4.0,',
            'seg0.ts',
            '#EXTINF:4.0,',
            'seg1.ts',
            '#EXTINF:4.0,',
            'seg2.ts',
            '#EXTINF:4.0,',
            'seg3.ts',
            '#EXT-X-ENDLIST',
          ].join('\n'),
          { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }
        );
      }
      return new Response(segBytes, { status: 200, headers: { 'Content-Type': 'video/mp2t' } });
    }) as typeof fetch;

    const savedHls = await saveVideoOffline(
      {
        id: 'frieren-VOSTFR-1',
        animeId: 'frieren',
        animeTitle: 'Frieren',
        episodeNumber: 1,
        seasonNumber: 1,
        lang: 'VOSTFR',
        quality: '1080P',
        format: 'HLS',
      },
      'https://cdn.example.com/frieren/master.m3u8',
      { idb: mockIdb, fetchFn: mockFetchHls }
    );

    assert.equal(savedHls.format, 'HLS');
    assert.equal(savedHls.segmentsCount, 4);
    assert.equal(savedHls.sizeBytes, 16);

    const hlsSource = await getOfflinePlaybackSource('frieren-VOSTFR-1', mockIdb);
    assert.equal(hlsSource?.kind, 'hls');
    if (hlsSource?.kind === 'hls') {
      assert.ok(hlsSource.manifestText.includes('idb-seg://frieren-VOSTFR-1/3'));
    }

    const seg0 = await getOfflineHlsSegment('frieren-VOSTFR-1', 0, mockIdb);
    assert.equal(seg0?.byteLength, 4);

    await deleteOfflineVideo('bleach-VF-1', mockIdb);
    await deleteOfflineVideo('frieren-VOSTFR-1', mockIdb);
    assert.equal((await listOfflineVideos(mockIdb)).length, 0);
    assert.equal(await getOfflineVideoUrl('bleach-VF-1', mockIdb), null);
  } finally {
    (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
    URL.createObjectURL = prevCreateObjectURL;
  }
});

test('DownloadQueueManager executes strictly 1 download sequentially and supports pause, resume, cancel, and persistence', async () => {
  const store = new Map<string, string>();
  let concurrent = 0;
  let maxConcurrent = 0;
  let deletedIds: string[] = [];

  const queue = new DownloadQueueManager({
    storage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    },
    deleteFn: async (id) => {
      deletedIds.push(id);
    },
    saveFn: async (meta, _url, opts) => {
      const options = typeof opts === 'function' ? { onProgress: opts } : opts || {};
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      try {
        for (let step = 1; step <= 4; step++) {
          if (options.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          options.onProgress?.({
            loaded: step * 1024,
            total: 4096,
            percent: step * 25,
            speedBytesPerSec: 2048,
          });
          await new Promise((r) => setTimeout(r, 15));
        }
        return {
          ...meta,
          sizeBytes: 4096,
          savedAt: new Date().toISOString(),
        };
      } finally {
        concurrent -= 1;
      }
    },
  });

  const t1 = queue.enqueue({
    animeId: 'one-piece',
    animeTitle: 'One Piece',
    episodeNumber: 1,
    lang: 'VF',
    sourceUrl: 'https://cdn.example.com/op1.mp4',
  });
  const t2 = queue.enqueue({
    animeId: 'one-piece',
    animeTitle: 'One Piece',
    episodeNumber: 2,
    lang: 'VF',
    sourceUrl: 'https://cdn.example.com/op2.mp4',
  });

  // Pause second task, wait for first to complete
  queue.pause(t2.id);
  await new Promise((r) => setTimeout(r, 120));

  let tasks = queue.getTasks();
  assert.equal(maxConcurrent, 1);
  assert.equal(tasks.find((t) => t.id === t1.id)?.status, 'completed');
  assert.equal(tasks.find((t) => t.id === t2.id)?.status, 'paused');

  // Resume second task and let it complete
  queue.resume(t2.id);
  await new Promise((r) => setTimeout(r, 120));
  tasks = queue.getTasks();
  assert.equal(tasks.find((t) => t.id === t2.id)?.status, 'completed');

  // Persisted JSON exists in storage
  const rawSaved = store.get(DOWNLOAD_QUEUE_STORAGE_KEY);
  assert.ok(rawSaved && rawSaved.includes(t1.id));

  // Enqueue a third and cancel immediately
  const t3 = queue.enqueue({
    animeId: 'bleach',
    animeTitle: 'Bleach',
    episodeNumber: 3,
    lang: 'VOSTFR',
    sourceUrl: 'https://cdn.example.com/bleach3.mp4',
  });
  await queue.cancel(t3.id);
  assert.ok(deletedIds.includes(t3.id));
  assert.equal(
    queue.getTasks().some((t) => t.id === t3.id),
    false
  );
});

test('contributeMissingEpisodeStreams does not call server when episode is already in DB', async () => {
  let fetchCalled = false;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  try {
    const res = await contributeMissingEpisodeStreams({
      animeId: 'naruto',
      animeTitle: 'Naruto',
      episodeNumber: 1,
      lang: 'VF',
      isAlreadyInDb: true,
      streams: [{ url: 'https://cdn.example.com/naruto1.mp4', format: 'MP4', quality: '1080P' }],
    });
    assert.equal(res, false);
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('initDynamicSourceUrls loads app_config from Supabase, updates parsers, and caches in localStorage', async () => {
  const storageMap = new Map<string, string>();
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;

  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => storageMap.set(k, v),
  };

  const mockClient = {
    from: (table: string) => {
      assert.equal(table, 'app_config');
      return {
        select: () => ({
          in: async () => ({
            data: [
              { key: 'source1_base_url', value: 'https://source1.updated.example/' },
              { key: 'source2_base_url', value: 'https://source2.updated.example/' },
              { key: 'source3_base_url', value: 'https://source3.updated.example' },
            ],
            error: null,
          }),
        }),
      };
    },
  };

  try {
    assert.equal(isDirectSupabaseEnabled(), false);
    const urls = await initDynamicSourceUrls(mockClient);
    assert.equal(urls.source1BaseUrl, 'https://source1.updated.example');
    assert.equal(urls.source2BaseUrl, 'https://source2.updated.example');
    assert.equal(urls.source3BaseUrl, 'https://source3.updated.example');
    assert.equal(getSource1BaseUrl(), 'https://source1.updated.example');
    assert.equal(Source2Parser.getBaseUrl(), 'https://source2.updated.example');
    assert.equal(Source3Parser.getBaseUrl(), 'https://source3.updated.example');

    const cachedRaw = storageMap.get(SOURCE_URLS_STORAGE_KEY);
    assert.ok(cachedRaw);
    const cached = JSON.parse(cachedRaw);
    assert.equal(cached.source1_base_url, 'https://source1.updated.example');
    assert.equal(cached.source2_base_url, 'https://source2.updated.example');
    assert.equal(cached.source3_base_url, 'https://source3.updated.example');
  } finally {
    (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
  }
});

test('prepareStreamsForSafeInsert & contributeStreamsSmart enforce anti-duplicate and INSERT-only RLS', async () => {
  const skipped = prepareStreamsForSafeInsert({
    animeId: 'frieren',
    seasonNumber: 1,
    episodeNumber: 1,
    lang: 'VOSTFR',
    existingRows: [{ source_name: 'worker', stream_url: 'https://cdn.example.com/ok.mp4', is_working: true }],
    candidates: [{ url: 'https://cdn.example.com/new.mp4', format: 'MP4', quality: '1080P' }],
  });
  assert.equal(skipped.length, 0);

  const prepared = prepareStreamsForSafeInsert({
    animeId: 'frieren',
    seasonNumber: 1,
    episodeNumber: 1,
    lang: 'VOSTFR',
    existingRows: [],
    candidates: [
      { url: 'javascript:alert(1)', format: 'MP4', quality: '1080P' },
      { url: 'https://cdn.example.com/valid-ep1.mp4', playerLabel: 'Lecteur CDN', format: 'MP4', quality: '1080P' },
    ],
  });
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0].stream_url, 'https://cdn.example.com/valid-ep1.mp4');
  assert.equal(prepared[0].is_working, true);

  let upsertCalled = false;
  let updateCalled = false;
  const insertedTables: string[] = [];

  const createQueryBuilder = (table: string, initialData: unknown) => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: initialData, error: null }),
      then: (resolve: (val: unknown) => void) =>
        Promise.resolve({ data: initialData, error: null }).then(resolve),
      insert: async () => {
        insertedTables.push(table);
        return { error: null };
      },
      upsert: async () => {
        upsertCalled = true;
        return { error: new Error('RLS forbids upsert') };
      },
      update: async () => {
        updateCalled = true;
        return { error: new Error('RLS forbids update') };
      },
    };
    return chain;
  };

  const mockSupabase = {
    from: (table: string) =>
      createQueryBuilder(table, table === 'episode_streams' ? [] : null),
  };

  const inserted = await contributeStreamsSmart(
    {
      animeId: 'frieren',
      animeTitle: 'Frieren',
      seasonNumber: 1,
      episodeNumber: 1,
      lang: 'VOSTFR',
      isAlreadyInDb: false,
      streams: [{ url: 'https://cdn.example.com/valid-ep1.mp4', playerLabel: 'CDN', format: 'MP4', quality: '1080P' }],
    },
    mockSupabase
  );

  assert.equal(inserted, true);
  assert.equal(upsertCalled, false);
  assert.equal(updateCalled, false);
  assert.deepEqual(insertedTables, ['episode_streams', 'anime_availability']);
});

test('Capacitor native Filesystem offlineStorage saves MP4 (appendFile) & HLS (seg_*.ts + playlist.m3u8), lists, plays, and deletes cleanly', async () => {
  const files = new Map<string, string>();
  const ops: string[] = [];
  const storageMap = new Map<string, string>();
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;

  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => storageMap.set(k, v),
  };

  const mockFs: CapacitorFilesystemLike = {
    mkdir: async ({ path }) => {
      ops.push(`mkdir:${path}`);
    },
    rmdir: async ({ path }) => {
      ops.push(`rmdir:${path}`);
      const prefix = `${path}/`;
      for (const k of Array.from(files.keys())) {
        if (k === path || k.startsWith(prefix)) {
          files.delete(k);
        }
      }
    },
    readdir: async ({ path }) => {
      const prefix = `${path}/`;
      const names = new Set<string>();
      for (const k of files.keys()) {
        if (k.startsWith(prefix)) {
          const rest = k.slice(prefix.length).split('/')[0];
          if (rest) names.add(rest);
        }
      }
      return { files: Array.from(names).map((name) => ({ name, type: 'directory' })) };
    },
    writeFile: async ({ path, data }) => {
      ops.push(`writeFile:${path}`);
      files.set(path, data);
      return { uri: `file:///data/user/0/com.animeapp.mobile/files/${path}` };
    },
    appendFile: async ({ path, data }) => {
      ops.push(`appendFile:${path}`);
      files.set(path, (files.get(path) || '') + data);
    },
    readFile: async ({ path }) => {
      const val = files.get(path);
      if (val === undefined) throw new Error('ENOENT');
      return { data: val };
    },
    getUri: async ({ path }) => ({
      uri: `file:///data/user/0/com.animeapp.mobile/files/${path}`,
    }),
  };

  const convertSrc = (uri: string) =>
    uri.replace('file://', 'http://localhost/_capacitor_file_');

  const bigChunk = new Uint8Array(1600 * 1024).fill(1);
  const secondChunk = new Uint8Array(128).fill(2);

  const mockFetchMp4 = (async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bigChunk);
        controller.enqueue(secondChunk);
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(bigChunk.byteLength + secondChunk.byteLength),
      },
    });
  }) as typeof fetch;

  try {
    const savedMp4 = await saveVideoOffline(
      {
        id: 'solo-leveling-VF-1',
        animeId: 'solo-leveling',
        animeTitle: 'Solo Leveling',
        episodeNumber: 1,
        seasonNumber: 1,
        lang: 'VF',
        quality: '1080P',
      },
      'https://cdn.example.com/sl1.mp4',
      {
        nativeOverride: true,
        filesystemOverride: mockFs,
        convertFileSrcOverride: convertSrc,
        fetchFn: mockFetchMp4,
      }
    );

    assert.equal(savedMp4.format, 'MP4');
    assert.equal(savedMp4.chunksCount, 2);
    assert.ok(ops.includes('writeFile:offline_videos/solo-leveling-VF-1/video.mp4'));
    assert.ok(ops.includes('appendFile:offline_videos/solo-leveling-VF-1/video.mp4'));

    const mp4Source = await getOfflinePlaybackSource('solo-leveling-VF-1', {
      nativeOverride: true,
      filesystemOverride: mockFs,
      convertFileSrcOverride: convertSrc,
    });
    assert.equal(mp4Source?.kind, 'blob');
    if (mp4Source?.kind === 'blob') {
      assert.equal(
        mp4Source.url,
        'http://localhost/_capacitor_file_/data/user/0/com.animeapp.mobile/files/offline_videos/solo-leveling-VF-1/video.mp4'
      );
    }

    const segBytes = new Uint8Array([0x47, 0x40, 0x11, 0x10]);
    const mockFetchHls = (async (url: RequestInfo | URL) => {
      if (String(url).endsWith('.m3u8')) {
        return new Response(
          ['#EXTM3U', '#EXTINF:5.0,', 'seg0.ts', '#EXTINF:5.0,', 'seg1.ts', '#EXT-X-ENDLIST'].join('\n'),
          { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }
        );
      }
      return new Response(segBytes, { status: 200, headers: { 'Content-Type': 'video/mp2t' } });
    }) as typeof fetch;

    const savedHls = await saveVideoOffline(
      {
        id: 'dandadan-VOSTFR-1',
        animeId: 'dandadan',
        animeTitle: 'Dandadan',
        episodeNumber: 1,
        seasonNumber: 1,
        lang: 'VOSTFR',
        quality: '1080P',
        format: 'HLS',
      },
      'https://cdn.example.com/dandadan/index.m3u8',
      {
        nativeOverride: true,
        filesystemOverride: mockFs,
        convertFileSrcOverride: convertSrc,
        fetchFn: mockFetchHls,
      }
    );

    assert.equal(savedHls.format, 'HLS');
    assert.equal(savedHls.segmentsCount, 2);

    const hlsSource = await getOfflinePlaybackSource('dandadan-VOSTFR-1', {
      nativeOverride: true,
      filesystemOverride: mockFs,
      convertFileSrcOverride: convertSrc,
    });
    assert.equal(hlsSource?.kind, 'hls');
    if (hlsSource?.kind === 'hls') {
      assert.equal(
        hlsSource.manifestUrl,
        'http://localhost/_capacitor_file_/data/user/0/com.animeapp.mobile/files/offline_videos/dandadan-VOSTFR-1/playlist.m3u8'
      );
      assert.ok(
        hlsSource.manifestText.includes(
          'http://localhost/_capacitor_file_/data/user/0/com.animeapp.mobile/files/offline_videos/dandadan-VOSTFR-1/seg_1.ts'
        )
      );
    }

    const listed = await listOfflineVideos({
      nativeOverride: true,
      filesystemOverride: mockFs,
    });
    assert.equal(listed.length, 2);

    await deleteOfflineVideo('solo-leveling-VF-1', {
      nativeOverride: true,
      filesystemOverride: mockFs,
    });
    await deleteOfflineVideo('dandadan-VOSTFR-1', {
      nativeOverride: true,
      filesystemOverride: mockFs,
    });

    const afterDelete = await listOfflineVideos({
      nativeOverride: true,
      filesystemOverride: mockFs,
    });
    assert.equal(afterDelete.length, 0);
  } finally {
    (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
  }
});
