import { useEffect, useRef, useState } from 'react';
import Hls, {
  type LoaderCallbacks,
  type LoaderConfiguration,
  type LoaderContext,
} from 'hls.js';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Gauge,
  HardDrive,
  Maximize2,
  Minimize2,
  WifiOff,
  X,
} from 'lucide-react';
import type { AnimeSeries, LanguageMode, ResolveResponse } from '../types/stream';
import {
  fetchWatchProgressSmart,
  saveWatchProgressSmart,
} from '../utils/directSupabase';
import { globalDownloadQueue, useDownloadQueue } from '../utils/downloadQueue';
import {
  getOfflineHlsSegment,
  getOfflinePlaybackSource,
  makeOfflineEpisodeId,
  type OfflinePlaybackSource,
} from '../utils/offlineStorage';

const BaseHlsLoader = Hls.DefaultConfig.loader;

class OfflineIdbHlsLoader extends BaseHlsLoader {
  override load(
    context: LoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<LoaderContext>
  ): void {
    if (context.url.startsWith('idb-seg://')) {
      const raw = context.url.slice('idb-seg://'.length);
      const slashIdx = raw.lastIndexOf('/');
      const videoId = decodeURIComponent(slashIdx >= 0 ? raw.slice(0, slashIdx) : raw);
      const segIndex = Number.parseInt(slashIdx >= 0 ? raw.slice(slashIdx + 1) : '0', 10);

      this.context = context;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.stats.loading.start = now;
      this.stats.loading.first = now;

      void getOfflineHlsSegment(videoId, segIndex)
        .then((buf) => {
          if (!buf) {
            callbacks.onError(
              { code: 404, text: 'Segment hors-ligne introuvable dans IndexedDB' },
              context,
              null,
              this.stats
            );
            return;
          }
          const done = typeof performance !== 'undefined' ? performance.now() : Date.now();
          this.stats.loaded = buf.byteLength;
          this.stats.total = buf.byteLength;
          this.stats.loading.end = done;
          callbacks.onSuccess(
            { url: context.url, data: buf, code: 200 },
            this.stats,
            context,
            null
          );
        })
        .catch(() => {
          callbacks.onError(
            { code: 500, text: 'Erreur lecture segment IndexedDB' },
            context,
            null,
            this.stats
          );
        });
      return;
    }

    super.load(context, config, callbacks);
  }
}

const SPEED_OPTIONS = [0.5, 1, 1.25, 1.5, 2] as const;

interface CinemaPlayerModalProps {
  series: AnimeSeries;
  resolved: ResolveResponse;
  onClose: () => void;
  onChangeEpisode: (episodeNumber: number, lang: LanguageMode, hostIndex?: number) => void;
  onDownloadResolved: (resolved: ResolveResponse) => void;
  onConfirmPlayerWorked?: (resolved: ResolveResponse) => void;
  onNotify?: (message: string) => void;
}

export function CinemaPlayerModal({
  series,
  resolved,
  onClose,
  onChangeEpisode,
  onDownloadResolved,
  onConfirmPlayerWorked,
  onNotify,
}: CinemaPlayerModalProps) {
  const [activeQuality, setActiveQuality] = useState<string>(
    resolved.selectedQuality || resolved.quality
  );
  const [useProxyFallback, setUseProxyFallback] = useState<boolean>(false);
  const [offlineSource, setOfflineSource] = useState<OfflinePlaybackSource | null>(null);
  const [offlineCheckDone, setOfflineCheckDone] = useState<boolean>(false);
  const [offlineHlsManifestUrl, setOfflineHlsManifestUrl] = useState<string | null>(null);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  const failedHostsRef = useRef<Set<number>>(new Set());
  const episodeKeyRef = useRef<string>('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const onConfirmRef = useRef(onConfirmPlayerWorked);
  const onChangeEpisodeRef = useRef(onChangeEpisode);
  onConfirmRef.current = onConfirmPlayerWorked;
  onChangeEpisodeRef.current = onChangeEpisode;

  const [resumeNotification, setResumeNotification] = useState<string | null>(null);
  const lastProgressSaveRef = useRef<number>(0);
  const hasResumedRef = useRef<boolean>(false);
  const remoteResumeSecRef = useRef<number | null>(null);

  const queueTasks = useDownloadQueue();

  const offlineEpisodeId = makeOfflineEpisodeId(
    resolved.animeId,
    resolved.episodeNumber,
    resolved.lang,
    resolved.seasonNumber || 1
  );

  const activeQueueTask = queueTasks.find((t) => t.id === offlineEpisodeId);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Lecture prioritaire depuis IndexedDB / Filesystem natif (0 bande passante serveur / hors-ligne MP4 + HLS)
  useEffect(() => {
    let cancelled = false;
    let createdUrl: string | null = null;

    setOfflineSource(null);
    setOfflineHlsManifestUrl(null);
    setOfflineCheckDone(false);

    void getOfflinePlaybackSource(offlineEpisodeId).then((src) => {
      if (cancelled) {
        if (src?.kind === 'blob' && src.url.startsWith('blob:')) {
          URL.revokeObjectURL(src.url);
        }
        return;
      }
      if (src?.kind === 'blob') {
        if (src.url.startsWith('blob:')) {
          createdUrl = src.url;
        }
        setOfflineSource(src);
      } else if (src?.kind === 'hls') {
        setOfflineSource(src);
        if (src.manifestUrl) {
          setOfflineHlsManifestUrl(src.manifestUrl);
        } else {
          const blob = new Blob([src.manifestText], {
            type: 'application/vnd.apple.mpegurl',
          });
          createdUrl = URL.createObjectURL(blob);
          setOfflineHlsManifestUrl(createdUrl);
        }
      } else {
        setOfflineSource(null);
      }
      setOfflineCheckDone(true);
    });

    return () => {
      cancelled = true;
      if (createdUrl && createdUrl.startsWith('blob:')) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [offlineEpisodeId]);

  useEffect(() => {
    const nextKey = `${resolved.animeId}:${resolved.lang}:${resolved.episodeNumber}`;
    if (episodeKeyRef.current !== nextKey) {
      episodeKeyRef.current = nextKey;
      failedHostsRef.current.clear();
      hasResumedRef.current = false;
      remoteResumeSecRef.current = null;
    }
    setActiveQuality(resolved.selectedQuality || resolved.quality);
    setUseProxyFallback(false);
  }, [
    resolved.token,
    resolved.animeId,
    resolved.lang,
    resolved.episodeNumber,
    resolved.selectedQuality,
    resolved.quality,
  ]);

  // Reprise de lecture distante (Supabase direct ou /api/user/watch-progress) si absente de localStorage
  useEffect(() => {
    if (!isOnline) return;
    let active = true;
    try {
      const storageKey = `wp_${resolved.animeId}_s${resolved.seasonNumber || 1}_e${resolved.episodeNumber}`;
      const localSaved =
        localStorage.getItem(storageKey) ||
        localStorage.getItem(`wp_${resolved.animeId}_e${resolved.episodeNumber}`);
      if (localSaved) return;

      const userId = localStorage.getItem('streamapp_user_id');
      if (!userId) return;

      void fetchWatchProgressSmart(userId)
        .then((records) => {
          if (!active || !records) return;
          const recordKey = `${resolved.animeId}:s${resolved.seasonNumber || 1}:e${resolved.episodeNumber}`;
          const match =
            records[recordKey] ||
            Object.values(records).find(
              (r) =>
                r.animeId === resolved.animeId &&
                (r.seasonNumber || 1) === (resolved.seasonNumber || 1) &&
                r.episodeNumber === resolved.episodeNumber
            );
          if (match && !match.completed && match.positionSec > 15) {
            remoteResumeSecRef.current = match.positionSec;
            const video = videoRef.current;
            if (video && !hasResumedRef.current && video.readyState >= 1) {
              video.currentTime = match.positionSec;
              hasResumedRef.current = true;
              const mins = Math.floor(match.positionSec / 60);
              const secs = Math.floor(match.positionSec % 60);
              setResumeNotification(`Reprise de lecture à ${mins}:${secs < 10 ? '0' : ''}${secs}`);
              window.setTimeout(() => setResumeNotification(null), 3500);
            }
          }
        })
        .catch(() => {});
    } catch {
      // ignore
    }
    return () => {
      active = false;
    };
  }, [resolved.animeId, resolved.seasonNumber, resolved.episodeNumber, isOnline]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed, resolved.token, offlineSource]);

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = playbackSpeed;
    if (hasResumedRef.current) return;
    try {
      const storageKey = `wp_${resolved.animeId}_s${resolved.seasonNumber || 1}_e${resolved.episodeNumber}`;
      const saved =
        localStorage.getItem(storageKey) ||
        localStorage.getItem(`wp_${resolved.animeId}_e${resolved.episodeNumber}`);
      const sec = saved ? Number.parseFloat(saved) : remoteResumeSecRef.current ?? 0;
      if (Number.isFinite(sec) && sec > 15 && sec < (video.duration || 10000) - 30) {
        video.currentTime = sec;
        hasResumedRef.current = true;
        const mins = Math.floor(sec / 60);
        const secs = Math.floor(sec % 60);
        setResumeNotification(`Reprise de lecture à ${mins}:${secs < 10 ? '0' : ''}${secs}`);
        window.setTimeout(() => setResumeNotification(null), 3500);
      }
    } catch {
      // ignore
    }
  };

  const saveWatchProgress = (force = false) => {
    const video = videoRef.current;
    if (!video) return;
    const now = Date.now();
    if (!force && now - lastProgressSaveRef.current < 30000) return;

    const currentSec = Math.floor(video.currentTime);
    const duration = Math.floor(video.duration || 0);
    if (currentSec <= 5 && !video.ended) return;

    lastProgressSaveRef.current = now;

    try {
      const storageKey = `wp_${resolved.animeId}_s${resolved.seasonNumber || 1}_e${resolved.episodeNumber}`;
      localStorage.setItem(storageKey, String(currentSec));

      let userId = localStorage.getItem('streamapp_user_id');
      if (!userId) {
        userId = 'u_' + Math.random().toString(36).substring(2, 11);
        localStorage.setItem('streamapp_user_id', userId);
      }

      if (isOnline) {
        void saveWatchProgressSmart({
          userId,
          animeId: resolved.animeId,
          episodeNumber: resolved.episodeNumber,
          seasonNumber: resolved.seasonNumber || 1,
          positionSec: currentSec,
          durationSec: duration,
          completed: video.ended || (duration > 0 && currentSec >= duration * 0.9),
        });
      }
    } catch {
      // ignore
    }
  };

  const currentQualityOpt =
    resolved.availableQualities?.find((q) => q.quality === activeQuality) ||
    resolved.availableQualities?.[0];
  const proxyStreamUrl = currentQualityOpt?.streamUrl || resolved.streamUrl;
  const directCandidateUrl =
    currentQualityOpt?.directUrl ||
    (!activeQuality || activeQuality === resolved.quality ? resolved.directUrl : undefined);
  const effectiveDownloadUrl = currentQualityOpt?.downloadUrl || resolved.downloadUrl;
  const effectiveQuality = currentQualityOpt?.quality || resolved.quality;

  const isOfflineBlob = offlineSource?.kind === 'blob';
  const isOfflineHls = offlineSource?.kind === 'hls' && Boolean(offlineHlsManifestUrl);
  const isNativeOfflineHls = Boolean(
    isOfflineHls && offlineSource?.kind === 'hls' && offlineSource.manifestUrl
  );
  const hasOfflineReady = isOfflineBlob || isOfflineHls;
  const missingWhenOffline = offlineCheckDone && !isOnline && !hasOfflineReady;

  // Priorité : 1) IndexedDB hors-ligne, 2) URL directe côté client, 3) proxy serveur en fallback
  const canTryDirectClient = Boolean(
    !hasOfflineReady &&
      !resolved.embedUrl &&
      directCandidateUrl &&
      !useProxyFallback &&
      /^https?:\/\//i.test(directCandidateUrl)
  );
  const effectiveStreamUrl = isOfflineBlob
    ? offlineSource.url
    : isOfflineHls && offlineHlsManifestUrl
    ? offlineHlsManifestUrl
    : canTryDirectClient && directCandidateUrl
    ? directCandidateUrl
    : proxyStreamUrl;

  const isHlsSource =
    isOfflineHls ||
    (!isOfflineBlob &&
      !resolved.embedUrl &&
      (resolved.format === 'HLS' ||
        effectiveStreamUrl.includes('/api/hls-proxy/') ||
        /\.m3u8(?:$|\?)/i.test(effectiveStreamUrl)));

  const fallbackFiredForTokenRef = useRef<string>('');
  const latestResolvedRef = useRef(resolved);
  latestResolvedRef.current = resolved;

  const triggerSilentFallback = () => {
    const cur = latestResolvedRef.current;
    if (fallbackFiredForTokenRef.current === cur.token) return;
    fallbackFiredForTokenRef.current = cur.token;
    if (cur.selectedHostIndex !== undefined) {
      failedHostsRef.current.add(cur.selectedHostIndex);
    }
    const nextFallback = cur.fallbackHostIndices?.find(
      (idx) => !failedHostsRef.current.has(idx)
    );
    if (nextFallback !== undefined) {
      failedHostsRef.current.add(nextFallback);
      onChangeEpisodeRef.current(cur.episodeNumber, cur.lang, nextFallback);
    }
  };

  const handlePlaybackError = () => {
    if (hasOfflineReady) {
      setOfflineSource(null);
      setOfflineHlsManifestUrl(null);
      return;
    }
    if (canTryDirectClient && proxyStreamUrl && proxyStreamUrl !== directCandidateUrl) {
      setUseProxyFallback(true);
      return;
    }
    triggerSilentFallback();
  };

  const handlePlaybackErrorRef = useRef(handlePlaybackError);
  handlePlaybackErrorRef.current = handlePlaybackError;

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !isHlsSource || !effectiveStreamUrl || missingWhenOffline) return;

    if (Hls.isSupported()) {
      let mediaRecoverAttempts = 0;
      let networkRecoverAttempts = 0;
      const hls = new Hls({
        enableWorker: !isOfflineHls || isNativeOfflineHls,
        loader: isOfflineHls && !isNativeOfflineHls ? OfflineIdbHlsLoader : Hls.DefaultConfig.loader,
        backBufferLength: 90,
        maxBufferLength: 45,
        maxMaxBufferLength: 120,
        fragLoadingMaxRetry: canTryDirectClient ? 1 : 6,
        fragLoadingRetryDelay: 1000,
        fragLoadingMaxRetryTimeout: 20000,
        fragLoadingTimeOut: 20000,
        manifestLoadingMaxRetry: canTryDirectClient ? 1 : 4,
        levelLoadingMaxRetry: canTryDirectClient ? 1 : 4,
        appendErrorMaxRetry: 5,
      });
      hls.loadSource(effectiveStreamUrl);
      hls.attachMedia(videoEl);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (!hasOfflineReady) {
          onConfirmRef.current?.(latestResolvedRef.current);
        }
        videoEl.playbackRate = playbackSpeed;
        videoEl.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (canTryDirectClient) {
          hls.destroy();
          handlePlaybackErrorRef.current();
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoverAttempts < 2) {
          mediaRecoverAttempts++;
          hls.recoverMediaError();
          return;
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoverAttempts < 2) {
          networkRecoverAttempts++;
          hls.startLoad();
          return;
        }
        hls.destroy();
        handlePlaybackErrorRef.current();
      });
      return () => {
        hls.destroy();
      };
    }

    if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      videoEl.src = effectiveStreamUrl;
      videoEl.playbackRate = playbackSpeed;
      videoEl.play().catch(() => {});
    }
    return undefined;
  }, [
    isHlsSource,
    effectiveStreamUrl,
    resolved.token,
    canTryDirectClient,
    isOfflineHls,
    isNativeOfflineHls,
    hasOfflineReady,
    missingWhenOffline,
  ]);

  const handleToggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (stageRef.current?.requestFullscreen) {
        await stageRef.current.requestFullscreen();
      } else {
        const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
        video?.webkitEnterFullscreen?.();
      }
    } catch {
      // Ignore fullscreen denial
    }
  };

  const handleEnqueueOffline = () => {
    const primary = directCandidateUrl || effectiveDownloadUrl || proxyStreamUrl;
    if (!primary || resolved.embedUrl) {
      onNotify?.('Ce lecteur externe doit être converti ou lu en ligne.');
      return;
    }
    const format: 'MP4' | 'HLS' | 'VIDEO' = isHlsSource
      ? 'HLS'
      : resolved.format === 'VIDEO'
      ? 'VIDEO'
      : 'MP4';

    globalDownloadQueue.enqueue({
      id: offlineEpisodeId,
      animeId: resolved.animeId,
      animeTitle: resolved.animeTitle,
      seasonNumber: resolved.seasonNumber || 1,
      episodeNumber: resolved.episodeNumber,
      lang: resolved.lang,
      quality: effectiveQuality,
      posterUrl: series.posterUrl,
      sourceUrl: primary,
      fallbackProxyUrl:
        proxyStreamUrl && proxyStreamUrl !== primary ? proxyStreamUrl : effectiveDownloadUrl,
      format,
    });
    onNotify?.(
      `${resolved.animeTitle} Ép. ${String(resolved.episodeNumber).padStart(2, '0')} ajouté à la file hors-ligne.`
    );
  };

  const maxEpisodes =
    resolved.lang === 'VF' ? series.vfEpisodesCount : series.vostfrEpisodesCount;
  const hasPrev = resolved.episodeNumber > 1;
  const hasNext = resolved.episodeNumber < maxEpisodes;
  const canDownloadFile = Boolean(resolved && effectiveDownloadUrl);
  const canSaveOffline = Boolean(
    !resolved.embedUrl && (directCandidateUrl || effectiveDownloadUrl || proxyStreamUrl)
  );
  const downloadLabel =
    resolved.format === 'VIDEO'
      ? `Télécharger (${effectiveQuality})`
      : `Télécharger MP4 (${effectiveQuality})`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cinema-player-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/92 p-2.5 backdrop-blur-md sm:p-6"
    >
      <div
        ref={stageRef}
        className="flex w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#09090b] shadow-2xl"
      >
        <div
          style={{ paddingTop: 'max(env(safe-area-inset-top, 0px), 12px)' }}
          className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-zinc-950/90 px-4 pb-3 sm:px-6"
        >
          <div className="min-w-0">
            <h2
              id="cinema-player-title"
              className="truncate font-display text-base font-bold text-[#F4F5F7] sm:text-lg"
            >
              {resolved.animeTitle} · Épisode {String(resolved.episodeNumber).padStart(2, '0')}
            </h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-zinc-400 tabular-nums">
              <span className="font-semibold text-zinc-200">{resolved.lang}</span>
              <span>·</span>
              <span className="rounded bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-bold uppercase text-orange-300">
                {effectiveQuality}
              </span>
              {hasOfflineReady && (
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
                  <WifiOff className="h-3 w-3" aria-hidden="true" />
                  <span>Lecture hors-ligne ({isOfflineHls ? 'HLS' : 'MP4'})</span>
                </span>
              )}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleToggleFullscreen()}
              aria-label={isFullscreen ? 'Quitter le plein écran' : 'Plein écran'}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.1] bg-zinc-900 text-zinc-200 transition-colors hover:border-[#F97316] hover:text-white"
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Maximize2 className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer le lecteur vidéo"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.1] bg-zinc-900 text-[#F4F5F7] transition-colors hover:border-[#F97316]"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="relative bg-black">
          {resumeNotification && (
            <div className="pointer-events-none absolute left-1/2 top-4 z-30 -translate-x-1/2 rounded-full border border-[#FB923C]/40 bg-[#09090b]/90 px-4 py-1.5 text-xs font-semibold text-[#FB923C] shadow-xl backdrop-blur-md transition-all">
              {resumeNotification}
            </div>
          )}

          {missingWhenOffline ? (
            <div className="flex aspect-video max-h-[68vh] w-full flex-col items-center justify-center bg-zinc-950 p-6 text-center">
              <WifiOff className="h-10 w-10 text-[#FB923C]" aria-hidden="true" />
              <p className="mt-3 font-display text-base font-bold text-[#F4F5F7]">
                Mode hors-ligne actif
              </p>
              <p className="mt-1 max-w-md text-xs text-zinc-400">
                Cet épisode n’est pas enregistré sur votre appareil. Reconnectez-vous ou ouvrez l’onglet Hors-ligne pour lire vos épisodes téléchargés.
              </p>
            </div>
          ) : resolved.embedUrl && !hasOfflineReady ? (
            <iframe
              key={resolved.embedUrl}
              src={resolved.embedUrl}
              title={`${resolved.animeTitle} Épisode ${resolved.episodeNumber}`}
              allowFullScreen
              sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"
              referrerPolicy="origin"
              className="aspect-video max-h-[68vh] w-full border-0"
            />
          ) : (
            <video
              ref={videoRef}
              key={
                isHlsSource
                  ? `hls-${resolved.token}-${isOfflineHls ? 'idb' : useProxyFallback ? 'proxy' : 'direct'}`
                  : effectiveStreamUrl || 'pending-offline'
              }
              src={isHlsSource || !effectiveStreamUrl ? undefined : effectiveStreamUrl}
              controls
              autoPlay
              playsInline
              onLoadedData={() => {
                if (!hasOfflineReady) {
                  onConfirmPlayerWorked?.(resolved);
                }
              }}
              onLoadedMetadata={handleLoadedMetadata}
              onTimeUpdate={() => saveWatchProgress(false)}
              onPause={() => saveWatchProgress(true)}
              onEnded={() => saveWatchProgress(true)}
              onError={handlePlaybackError}
              className="aspect-video max-h-[68vh] w-full"
            />
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-zinc-900/90 px-4 py-3.5 backdrop-blur-xl sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!hasPrev}
              onClick={() => onChangeEpisode(resolved.episodeNumber - 1, resolved.lang)}
              className={`inline-flex min-h-[42px] items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                hasPrev
                  ? 'border-white/15 bg-zinc-950 text-[#F4F5F7] hover:border-[#F97316]'
                  : 'cursor-not-allowed border-white/[0.05] text-zinc-600'
              }`}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              <span>Précédent</span>
            </button>

            <button
              type="button"
              disabled={!hasNext}
              onClick={() => onChangeEpisode(resolved.episodeNumber + 1, resolved.lang)}
              className={`inline-flex min-h-[42px] items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                hasNext
                  ? 'border-white/15 bg-zinc-950 text-[#F4F5F7] hover:border-[#F97316]'
                  : 'cursor-not-allowed border-white/[0.05] text-zinc-600'
              }`}
            >
              <span>Suivant</span>
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>

            {/* Contrôle de vitesse de lecture */}
            {!resolved.embedUrl && (
              <div
                role="group"
                aria-label="Vitesse de lecture"
                className="inline-flex items-center gap-0.5 rounded-xl border border-white/[0.08] bg-[#09090b] p-1"
              >
                <Gauge className="mx-1.5 h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                {SPEED_OPTIONS.map((spd) => {
                  const active = playbackSpeed === spd;
                  return (
                    <button
                      key={`speed-${spd}`}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setPlaybackSpeed(spd)}
                      className={`min-h-[32px] rounded-lg px-2 py-1 text-[11px] font-bold tabular-nums transition-colors ${
                        active
                          ? 'bg-[#F97316] text-[#09090b]'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      {spd}x
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {series.hasVf && series.hasVostfr && (
              <div className="inline-flex rounded-xl border border-white/[0.08] bg-[#09090b] p-1">
                <button
                  type="button"
                  onClick={() => onChangeEpisode(resolved.episodeNumber, 'VF')}
                  className={`min-h-[32px] rounded-lg px-3 py-1 text-xs font-bold ${
                    resolved.lang === 'VF'
                      ? 'bg-[#F97316] text-[#09090b]'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  VF
                </button>
                <button
                  type="button"
                  onClick={() => onChangeEpisode(resolved.episodeNumber, 'VOSTFR')}
                  className={`min-h-[32px] rounded-lg px-3 py-1 text-xs font-bold ${
                    resolved.lang === 'VOSTFR'
                      ? 'bg-[#F97316] text-[#09090b]'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  VOSTFR
                </button>
              </div>
            )}

            {resolved.availableQualities && resolved.availableQualities.length > 1 && (
              <div
                role="group"
                aria-label="Qualité vidéo"
                className="inline-flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#09090b] p-1"
              >
                {resolved.availableQualities.map((q) => {
                  const active = effectiveQuality === q.quality;
                  return (
                    <button
                      key={q.quality}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setUseProxyFallback(false);
                        setActiveQuality(q.quality);
                      }}
                      className={`min-h-[32px] rounded-lg px-2.5 py-1 text-xs font-bold transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-zinc-800 text-[#FB923C]'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      {q.quality}
                    </button>
                  );
                })}
              </div>
            )}

            {canSaveOffline && (
              hasOfflineReady ? (
                <span className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-950/40 px-3 py-2 text-xs font-semibold text-emerald-300 whitespace-nowrap">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>Hors-ligne prêt</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={handleEnqueueOffline}
                  disabled={activeQueueTask?.status === 'downloading' || activeQueueTask?.status === 'queued'}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-orange-500/40 bg-zinc-950 px-3.5 py-2 text-xs font-semibold text-orange-300 transition-colors hover:border-[#F97316] hover:text-white disabled:opacity-60 whitespace-nowrap"
                >
                  <HardDrive className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {activeQueueTask?.status === 'downloading'
                      ? `En cours (${activeQueueTask.percent}%)`
                      : activeQueueTask?.status === 'queued'
                      ? 'En file'
                      : 'Hors-ligne'}
                  </span>
                </button>
              )
            )}

            <button
              type="button"
              onClick={() =>
                onDownloadResolved({
                  ...resolved,
                  quality: effectiveQuality,
                  selectedQuality: effectiveQuality,
                  streamUrl: proxyStreamUrl,
                  downloadUrl: effectiveDownloadUrl,
                })
              }
              disabled={!canDownloadFile}
              title={
                canDownloadFile
                  ? downloadLabel
                  : 'Téléchargement indisponible sur ce flux (lecture en ligne disponible)'
              }
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap shrink-0 ${
                canDownloadFile
                  ? 'bg-gradient-to-r from-[#F97316] to-[#FB923C] text-[#09090b] hover:brightness-110'
                  : 'cursor-not-allowed border border-white/10 bg-zinc-800 text-zinc-400'
              }`}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>
                {canDownloadFile ? downloadLabel : 'Téléchargement indisponible'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
