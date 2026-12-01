import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Film,
  Globe,
  HardDrive,
  Loader2,
  Pause,
  Play,
  Plus,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AnimeSeries,
  DownloadedEpisode,
  LanguageMode,
} from '../types/stream';
import {
  extractMediaFromUrlClientFirst,
  type ExtractedMediaCandidate,
} from '../utils/clientExtractor';
import { resolveEpisodeSmart } from '../utils/directSupabase';
import { globalDownloadQueue, useDownloadQueue } from '../utils/downloadQueue';
import {
  deleteOfflineVideo,
  formatDownloadSpeed,
  formatOfflineBytes,
  listOfflineVideos,
  makeOfflineEpisodeId,
  type OfflineVideoMeta,
} from '../utils/offlineStorage';

interface DownloadsViewProps {
  downloads: DownloadedEpisode[];
  catalog?: AnimeSeries[];
  onReplayDownload: (item: DownloadedEpisode) => void;
  onRemoveDownload: (key: string) => void;
  onNotify?: (message: string) => void;
}

export function DownloadsView({
  downloads,
  catalog = [],
  onReplayDownload,
  onRemoveDownload,
  onNotify,
}: DownloadsViewProps) {
  const [offlineVideos, setOfflineVideos] = useState<OfflineVideoMeta[]>([]);
  const queueTasks = useDownloadQueue();
  const prevCompletedCountRef = useRef(0);

  // Built-in URL Extractor state
  const [extractUrl, setExtractUrl] = useState('');
  const [extractTitle, setExtractTitle] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extractedCandidates, setExtractedCandidates] = useState<ExtractedMediaCandidate[]>([]);

  // Quick Catalog Episode picker state
  const [pickedAnimeId, setPickedAnimeId] = useState('');
  const [pickedEpisodeNum, setPickedEpisodeNum] = useState(1);
  const [pickedLang, setPickedLang] = useState<LanguageMode>('VF');
  const [resolvingCatalogEp, setResolvingCatalogEp] = useState(false);

  const playableCatalog = useMemo(
    () => catalog.filter((s) => s.isAvailable !== false),
    [catalog]
  );

  useEffect(() => {
    if (!pickedAnimeId && playableCatalog.length > 0) {
      setPickedAnimeId(playableCatalog[0].id);
      setPickedLang(playableCatalog[0].defaultLang);
    }
  }, [playableCatalog, pickedAnimeId]);

  async function refreshOfflineList() {
    const list = await listOfflineVideos();
    setOfflineVideos(list);
  }

  useEffect(() => {
    void refreshOfflineList();
  }, []);

  useEffect(() => {
    const completedCount = queueTasks.filter((t) => t.status === 'completed').length;
    if (completedCount !== prevCompletedCountRef.current) {
      prevCompletedCountRef.current = completedCount;
      void refreshOfflineList();
    }
  }, [queueTasks]);

  const offlineIds = useMemo(() => new Set(offlineVideos.map((v) => v.id)), [offlineVideos]);

  async function handleAnalyzeUrl(e: FormEvent) {
    e.preventDefault();
    const target = extractUrl.trim();
    if (!target) return;
    setExtracting(true);
    setExtractError(null);
    setExtractedCandidates([]);
    try {
      const results = await extractMediaFromUrlClientFirst(target);
      setExtractedCandidates(results);
      if (results.length === 0) {
        setExtractError('Aucun flux vidéo détecté sur cette page.');
      }
    } catch (err) {
      setExtractError(
        err instanceof Error ? err.message : 'Impossible d’analyser ce lien.'
      );
    } finally {
      setExtracting(false);
    }
  }

  function handleEnqueueExtracted(candidate: ExtractedMediaCandidate) {
    if (candidate.format === 'EMBED') {
      onNotify?.('Ce flux est une iframe externe : ouvrez le lien directement pour le lire.');
      return;
    }
    let cleanTitle = extractTitle.trim();
    if (!cleanTitle) {
      try {
        const u = new URL(extractUrl.trim() || candidate.url);
        const seg = u.pathname.split('/').filter(Boolean).pop() || u.hostname;
        cleanTitle = decodeURIComponent(seg).replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').slice(0, 48);
      } catch {
        cleanTitle = 'Vidéo personnalisée';
      }
    }
    const slugId = `custom-${cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'media'}-${Date.now().toString(36)}`;
    globalDownloadQueue.enqueue({
      id: slugId,
      animeId: slugId,
      animeTitle: cleanTitle,
      seasonNumber: 1,
      episodeNumber: 1,
      lang: 'VOSTFR',
      quality: candidate.quality || '720P',
      sourceUrl: candidate.url,
      format: candidate.format === 'HLS' ? 'HLS' : candidate.format === 'VIDEO' ? 'VIDEO' : 'MP4',
    });
    onNotify?.(`« ${cleanTitle} » ajouté à la file hors-ligne.`);
  }

  async function handleEnqueueFromCatalog(e: FormEvent) {
    e.preventDefault();
    const targetSeries = playableCatalog.find((s) => s.id === pickedAnimeId);
    if (!targetSeries) return;

    setResolvingCatalogEp(true);
    try {
      const resolved = await resolveEpisodeSmart({
        animeId: targetSeries.id,
        animeTitle: targetSeries.title,
        series: targetSeries,
        seasonNumber: 1,
        episodeNumber: Math.max(1, pickedEpisodeNum),
        lang: pickedLang,
        intent: 'download',
      });
      if (resolved.isAvailable === false || resolved.sourceStatus === 'unavailable') {
        onNotify?.('Épisode indisponible pour le moment.');
        return;
      }
      const primaryUrl = resolved.directUrl || resolved.downloadUrl || resolved.streamUrl;
      if (!primaryUrl || resolved.format === 'EMBED') {
        onNotify?.('Cet épisode n’a que des lecteurs externes non téléchargeables hors-ligne.');
        return;
      }
      globalDownloadQueue.enqueue({
        animeId: resolved.animeId,
        animeTitle: resolved.animeTitle,
        seasonNumber: resolved.seasonNumber || 1,
        episodeNumber: resolved.episodeNumber,
        lang: resolved.lang,
        quality: resolved.selectedQuality || resolved.quality || '720P',
        posterUrl: targetSeries.posterUrl,
        sourceUrl: primaryUrl,
        fallbackProxyUrl:
          resolved.streamUrl && resolved.streamUrl !== primaryUrl
            ? resolved.streamUrl
            : resolved.downloadUrl,
        format: resolved.format === 'HLS' ? 'HLS' : resolved.format === 'VIDEO' ? 'VIDEO' : 'MP4',
      });
      onNotify?.(
        `${resolved.animeTitle} Ép. ${String(resolved.episodeNumber).padStart(2, '0')} ajouté à la file hors-ligne.`
      );
    } catch {
      onNotify?.('Impossible de résoudre cet épisode pour la file hors-ligne.');
    } finally {
      setResolvingCatalogEp(false);
    }
  }

  function handleSaveOfflineFromHistory(item: DownloadedEpisode) {
    const offlineId = makeOfflineEpisodeId(
      item.animeId,
      item.episodeNumber,
      item.lang,
      item.seasonNumber || 1
    );
    const sourceUrl = item.downloadUrl || item.streamUrl;
    if (!sourceUrl) {
      onNotify?.('Aucun lien vidéo disponible pour la mise en cache hors-ligne.');
      return;
    }

    globalDownloadQueue.enqueue({
      id: offlineId,
      animeId: item.animeId,
      animeTitle: item.animeTitle,
      seasonNumber: item.seasonNumber || 1,
      episodeNumber: item.episodeNumber,
      lang: item.lang,
      quality: item.quality || '720P',
      posterUrl: item.posterUrl,
      sourceUrl,
      fallbackProxyUrl: item.streamUrl !== sourceUrl ? item.streamUrl : undefined,
      format:
        item.playerLabel.includes('HLS') || /\.m3u8/i.test(sourceUrl)
          ? 'HLS'
          : 'MP4',
    });
    onNotify?.(`${item.animeTitle} Ép. ${item.episodeNumber} ajouté à la file hors-ligne.`);
  }

  async function handleDeleteOffline(id: string, title: string) {
    await deleteOfflineVideo(id);
    await refreshOfflineList();
    onNotify?.(`${title} retiré du stockage hors-ligne.`);
  }

  function handlePlayOfflineMeta(meta: OfflineVideoMeta) {
    onReplayDownload({
      key: meta.id,
      animeId: meta.animeId,
      animeTitle: meta.animeTitle,
      posterUrl: meta.posterUrl || '',
      seasonNumber: meta.seasonNumber || 1,
      episodeNumber: meta.episodeNumber,
      lang: meta.lang,
      playerLabel:
        meta.format === 'HLS' ? 'Cache hors-ligne (HLS)' : 'Cache hors-ligne (MP4)',
      quality: meta.quality || '720P',
      downloadUrl: '',
      streamUrl: '',
      downloadedAt: new Date(meta.savedAt).toLocaleDateString('fr-FR', {
        day: '2-digit',
        month: 'short',
      }),
    });
  }

  const activeQueueCount = queueTasks.filter(
    (t) => t.status === 'queued' || t.status === 'downloading' || t.status === 'paused'
  ).length;

  return (
    <div className="space-y-8">
      {/* 1. Navigateur / Extracteur intégré + Sélection rapide catalogue */}
      <section
        aria-label="Extracteur de flux et ajout hors-ligne"
        className="rounded-2xl border border-white/[0.08] bg-zinc-900/75 p-5 backdrop-blur-xl sm:p-6 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Globe className="h-5 w-5 text-[#FB923C]" aria-hidden="true" />
              <h1 className="font-display text-xl font-extrabold text-[#F4F5F7] sm:text-2xl">
                Espace Hors-ligne &amp; Extracteur mobile
              </h1>
            </div>
            <p className="mt-1 text-xs text-zinc-400 sm:text-sm">
              Téléchargez directement sur votre téléphone (IndexedDB, 1 fichier à la fois) ou collez n’importe quelle URL vidéo (.mp4, .m3u8, embed ou page d’épisode).
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#09090b] px-3 py-1.5 text-xs font-semibold text-zinc-300 tabular-nums">
            <HardDrive className="h-3.5 w-3.5 text-[#FB923C]" aria-hidden="true" />
            <span>{offlineVideos.length} en mémoire locale</span>
          </span>
        </div>

        <form onSubmit={handleAnalyzeUrl} className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_220px_auto]">
          <input
            type="url"
            required
            value={extractUrl}
            onChange={(e) => setExtractUrl(e.target.value)}
            placeholder="Collez une URL (.mp4, .m3u8, lecteur externe ou page d’épisode)…"
            aria-label="URL à analyser"
            className="min-h-[44px] w-full rounded-xl border border-white/10 bg-[#09090b] px-3.5 text-sm text-[#F4F5F7] placeholder:text-zinc-500 focus:border-[#F97316] focus:outline-none"
          />
          <input
            type="text"
            value={extractTitle}
            onChange={(e) => setExtractTitle(e.target.value)}
            placeholder="Titre (optionnel)"
            aria-label="Titre personnalisé"
            className="min-h-[44px] w-full rounded-xl border border-white/10 bg-[#09090b] px-3.5 text-sm text-[#F4F5F7] placeholder:text-zinc-500 focus:border-[#F97316] focus:outline-none"
          />
          <button
            type="submit"
            disabled={extracting || !extractUrl.trim()}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#F97316] to-[#FB923C] px-5 py-2.5 text-xs font-bold text-[#09090b] transition-all hover:brightness-110 disabled:opacity-50 whitespace-nowrap"
          >
            {extracting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Globe className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{extracting ? 'Analyse…' : 'Analyser le lien'}</span>
          </button>
        </form>

        {extractError && (
          <p className="rounded-xl border border-red-500/25 bg-red-950/30 px-3.5 py-2.5 text-xs font-medium text-red-300">
            {extractError}
          </p>
        )}

        {extractedCandidates.length > 0 && (
          <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#09090b] p-3.5">
            <p className="text-xs font-bold text-zinc-200">
              {extractedCandidates.length} flux détecté(s) :
            </p>
            <ul className="divide-y divide-white/[0.06]">
              {extractedCandidates.map((cand, idx) => (
                <li
                  key={`${cand.url}-${idx}`}
                  className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-orange-500/15 px-1.5 py-0.5 text-[10px] font-bold uppercase text-orange-300">
                        {cand.format}
                      </span>
                      <span className="text-xs font-semibold text-[#F4F5F7]">
                        {cand.label}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-zinc-500">{cand.url}</p>
                  </div>
                  <button
                    type="button"
                    disabled={cand.format === 'EMBED'}
                    onClick={() => handleEnqueueExtracted(cand)}
                    className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl bg-[#F97316] px-3.5 py-1.5 text-xs font-bold text-[#09090b] hover:bg-[#FB923C] disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-400 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {cand.format === 'EMBED' ? 'Embed non téléchargeable' : 'Mettre en file hors-ligne'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {playableCatalog.length > 0 && (
          <form
            onSubmit={handleEnqueueFromCatalog}
            className="flex flex-wrap items-center gap-2.5 border-t border-white/[0.08] pt-4"
          >
            <Film className="h-4 w-4 text-zinc-400 shrink-0" aria-hidden="true" />
            <span className="text-xs font-semibold text-zinc-300">Catalogue rapide :</span>
            <select
              aria-label="Choisir un animé du catalogue"
              value={pickedAnimeId}
              onChange={(e) => setPickedAnimeId(e.target.value)}
              className="min-h-[40px] flex-1 min-w-[180px] rounded-xl border border-white/10 bg-[#09090b] px-3 text-xs font-semibold text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
            >
              {playableCatalog.slice(0, 80).map((s) => (
                <option key={`dl-pick-${s.id}`} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>

            <input
              type="number"
              min={1}
              max={2000}
              value={pickedEpisodeNum}
              onChange={(e) => setPickedEpisodeNum(Math.max(1, Number(e.target.value) || 1))}
              aria-label="Numéro d’épisode"
              className="min-h-[40px] w-20 rounded-xl border border-white/10 bg-[#09090b] px-3 text-xs font-semibold text-[#F4F5F7] tabular-nums focus:border-[#F97316] focus:outline-none"
            />

            <select
              aria-label="Langue"
              value={pickedLang}
              onChange={(e) => setPickedLang(e.target.value as LanguageMode)}
              className="min-h-[40px] rounded-xl border border-white/10 bg-[#09090b] px-3 text-xs font-semibold text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
            >
              <option value="VF">VF</option>
              <option value="VOSTFR">VOSTFR</option>
            </select>

            <button
              type="submit"
              disabled={resolvingCatalogEp || !pickedAnimeId}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-orange-500/40 bg-[#09090b] px-4 py-2 text-xs font-bold text-orange-300 transition-colors hover:border-[#F97316] hover:text-white disabled:opacity-50 whitespace-nowrap"
            >
              {resolvingCatalogEp ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Ajouter l’épisode</span>
            </button>
          </form>
        )}
      </section>

      {/* 2. File d'attente persistante séquentielle (1 téléchargement à la fois) */}
      {queueTasks.length > 0 && (
        <section aria-label="File d’attente des téléchargements hors-ligne">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-3.5">
            <div>
              <h2 className="font-display text-xl font-extrabold text-[#F4F5F7]">
                File d’attente hors-ligne (1 par 1)
              </h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                Téléchargements séquentiels persistants : aucune saturation RAM sur votre téléphone.
              </p>
            </div>
            <span className="text-xs font-semibold text-zinc-300 tabular-nums">
              {activeQueueCount} actif(s) / {queueTasks.length} tâche(s)
            </span>
          </div>

          <ul className="mt-4 divide-y divide-white/[0.08] rounded-2xl border border-white/[0.08] bg-zinc-900/75 px-4 sm:px-5">
            {queueTasks.map((task) => {
              const isDownloading = task.status === 'downloading';
              const isPaused = task.status === 'paused';
              const isError = task.status === 'error';
              const isCompleted = task.status === 'completed';

              return (
                <li
                  key={`queue-${task.id}`}
                  className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-display text-sm font-bold text-[#F4F5F7] tabular-nums">
                        {task.animeTitle}
                        {task.seasonNumber > 1 ? ` · S${task.seasonNumber}` : ''} · Ép.{' '}
                        {String(task.episodeNumber).padStart(2, '0')}
                      </p>
                      <span className="rounded bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-bold text-zinc-200">
                        {task.lang} · {task.format} · {task.quality}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                          isCompleted
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : isError
                            ? 'bg-red-500/20 text-red-300'
                            : isPaused
                            ? 'bg-amber-500/20 text-amber-300'
                            : isDownloading
                            ? 'bg-orange-500/20 text-orange-300'
                            : 'bg-zinc-800 text-zinc-300'
                        }`}
                      >
                        {isCompleted
                          ? 'Terminé'
                          : isError
                          ? 'Erreur'
                          : isPaused
                          ? 'En pause'
                          : isDownloading
                          ? 'Téléchargement'
                          : 'En file'}
                      </span>
                    </div>

                    <div className="max-w-md space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-zinc-400 tabular-nums">
                        <span>
                          {formatOfflineBytes(task.loadedBytes)}
                          {task.totalBytes > 0 ? ` / ${formatOfflineBytes(task.totalBytes)}` : ''}
                          {isDownloading && task.speedBytesPerSec > 0
                            ? ` · ${formatDownloadSpeed(task.speedBytesPerSec)}`
                            : ''}
                        </span>
                        <span className="font-bold text-zinc-200">{task.percent}%</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#09090b]">
                        <div
                          className={`h-full transition-all duration-200 ${
                            isCompleted
                              ? 'bg-emerald-400'
                              : isError
                              ? 'bg-red-400'
                              : 'bg-gradient-to-r from-[#F97316] to-[#FB923C]'
                          }`}
                          style={{ width: `${Math.max(0, Math.min(100, task.percent))}%` }}
                        />
                      </div>
                      {task.errorMessage && (
                        <p className="text-[11px] text-red-300">{task.errorMessage}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {(isDownloading || task.status === 'queued') && (
                      <button
                        type="button"
                        onClick={() => globalDownloadQueue.pause(task.id)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/15 bg-[#09090b] px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:border-[#F97316]"
                      >
                        <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Pause</span>
                      </button>
                    )}

                    {(isPaused || isError) && (
                      <button
                        type="button"
                        onClick={() => globalDownloadQueue.resume(task.id)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#F97316] px-3 py-1.5 text-xs font-bold text-[#09090b] hover:bg-[#FB923C]"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                        <span>Reprendre</span>
                      </button>
                    )}

                    {!isCompleted ? (
                      <button
                        type="button"
                        onClick={() => void globalDownloadQueue.cancel(task.id)}
                        aria-label={`Annuler ${task.animeTitle}`}
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-white/10 bg-[#09090b] px-3 py-1.5 text-xs font-semibold text-zinc-400 hover:border-red-500/60 hover:text-red-300"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Annuler</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => globalDownloadQueue.remove(task.id)}
                        aria-label={`Retirer ${task.animeTitle} de la file`}
                        className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-[#09090b] text-zinc-400 hover:border-red-500/60 hover:text-red-300"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* 3. Vidéos disponibles sans connexion (IndexedDB) */}
      <section aria-label="Vidéos disponibles hors-ligne">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-4">
          <div>
            <div className="flex items-center gap-2">
              <WifiOff className="h-5 w-5 text-[#FB923C]" aria-hidden="true" />
              <h2 className="font-display text-xl font-extrabold text-[#F4F5F7] sm:text-2xl">
                Vidéos disponibles sans connexion
              </h2>
            </div>
            <p className="mt-1 text-sm text-zinc-400">
              Stockées dans l’IndexedDB de votre appareil (MP4 &amp; HLS, 0 RAM serveur) pour une lecture instantanée sans réseau.
            </p>
          </div>
          <p className="text-sm font-semibold text-zinc-300 tabular-nums">
            {offlineVideos.length} {offlineVideos.length > 1 ? 'vidéos' : 'vidéo'} hors-ligne
          </p>
        </div>

        {offlineVideos.length === 0 ? (
          <div className="mt-4 rounded-2xl border border-white/[0.08] bg-zinc-900/70 p-6 text-center">
            <HardDrive className="mx-auto h-6 w-6 text-zinc-400" aria-hidden="true" />
            <p className="mt-2 font-display text-sm font-bold text-[#F4F5F7]">
              Aucune vidéo enregistrée hors-ligne
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              Ajoutez un épisode ci-dessus ou cliquez sur « Hors-ligne » depuis le lecteur pour le regarder sans internet.
            </p>
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-white/[0.08] rounded-2xl border border-white/[0.08] bg-zinc-900/75 px-4 sm:px-5">
            {offlineVideos.map((meta) => (
              <li
                key={meta.id}
                className="flex flex-col gap-4 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-display text-base font-bold text-[#F4F5F7] tabular-nums">
                      {meta.animeTitle}
                      {(meta.seasonNumber || 1) > 1 ? ` · S${meta.seasonNumber}` : ''} · Épisode{' '}
                      {String(meta.episodeNumber).padStart(2, '0')}
                    </p>
                    <span className="rounded bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-bold uppercase text-orange-300">
                      {meta.format || 'MP4'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-400 tabular-nums">
                    {meta.lang} · {meta.quality || '720P'} · {formatOfflineBytes(meta.sizeBytes)} · Enregistré le{' '}
                    {new Date(meta.savedAt).toLocaleDateString('fr-FR', {
                      day: '2-digit',
                      month: 'short',
                    })}
                  </p>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handlePlayOfflineMeta(meta)}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#F97316] to-[#FB923C] px-4 py-2 text-xs font-bold text-[#09090b] hover:brightness-110 whitespace-nowrap"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    <span>Lire hors-ligne</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDeleteOffline(meta.id, meta.animeTitle)}
                    aria-label={`Supprimer ${meta.animeTitle} épisode ${meta.episodeNumber} du cache hors-ligne`}
                    className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-[#09090b] text-zinc-400 hover:border-red-500/60 hover:text-red-300"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 4. Historique des téléchargements directs (MP4) */}
      <section aria-label="Épisodes téléchargés">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-4">
          <div>
            <h2 className="font-display text-xl font-extrabold text-[#F4F5F7] sm:text-2xl">
              Téléchargements MP4
            </h2>
            <p className="mt-1 text-sm text-zinc-400">
              Retrouvez les épisodes téléchargés via votre navigateur, placez-les dans la file hors-ligne ou relancez la lecture.
            </p>
          </div>
          <p className="text-sm font-semibold text-zinc-300 tabular-nums">
            {downloads.length} {downloads.length > 1 ? 'épisodes' : 'épisode'}
          </p>
        </div>

        {downloads.length === 0 ? (
          <div className="mt-4 rounded-2xl border border-white/[0.08] bg-zinc-900/70 p-8 text-center">
            <Download className="mx-auto h-7 w-7 text-zinc-400" aria-hidden="true" />
            <p className="mt-3 font-display text-base font-bold text-[#F4F5F7]">
              Aucun épisode téléchargé pour le moment
            </p>
            <p className="mt-1 text-sm text-zinc-400">
              Ouvrez une série dans Découvrir ou Catalogue puis cliquez sur Télécharger ou sélectionnez plusieurs épisodes.
            </p>
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-white/[0.08] rounded-2xl border border-white/[0.08] bg-zinc-900/75 px-4 sm:px-5">
            {downloads.map((item) => {
              const offlineId = makeOfflineEpisodeId(
                item.animeId,
                item.episodeNumber,
                item.lang,
                item.seasonNumber || 1
              );
              const isCachedOffline = offlineIds.has(offlineId);
              const queuedItem = queueTasks.find((t) => t.id === offlineId);

              return (
                <li
                  key={item.key}
                  className="flex flex-col gap-4 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-base font-bold text-[#F4F5F7] tabular-nums">
                      {item.animeTitle} · Épisode {String(item.episodeNumber).padStart(2, '0')}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-400 tabular-nums">
                      {item.lang} · {item.quality} · Enregistré le {item.downloadedAt}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onReplayDownload(item)}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#F97316] px-4 py-2 text-xs font-bold text-[#09090b] hover:bg-[#FB923C] whitespace-nowrap"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      <span>Regarder</span>
                    </button>

                    {isCachedOffline ? (
                      <span className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs font-semibold text-emerald-300 whitespace-nowrap">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Hors-ligne prêt</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={queuedItem?.status === 'downloading' || queuedItem?.status === 'queued'}
                        onClick={() => handleSaveOfflineFromHistory(item)}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#F97316]/50 bg-[#09090b] px-3.5 py-2 text-xs font-semibold text-[#FB923C] hover:bg-[#F97316]/10 disabled:opacity-50 whitespace-nowrap"
                      >
                        <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {queuedItem?.status === 'downloading'
                            ? `File ${queuedItem.percent}%`
                            : queuedItem?.status === 'queued'
                            ? 'En file'
                            : 'Enregistrer hors-ligne'}
                        </span>
                      </button>
                    )}

                    <a
                      href={item.downloadUrl}
                      download
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/15 bg-[#09090b] px-3.5 py-2 text-xs font-semibold text-[#F4F5F7] hover:border-[#F97316] whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Retélécharger</span>
                    </a>

                    <button
                      type="button"
                      onClick={() => onRemoveDownload(item.key)}
                      aria-label={`Supprimer ${item.animeTitle} épisode ${item.episodeNumber}`}
                      className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-[#09090b] text-zinc-400 hover:border-red-500/60 hover:text-red-300"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
