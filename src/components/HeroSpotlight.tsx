import { useState } from 'react';
import { Download, Info, Play } from 'lucide-react';
import type { AnimeSeries, LanguageMode } from '../types/stream';

interface HeroSpotlightProps {
  series: AnimeSeries;
  preferredLang: LanguageMode;
  onWatch: (series: AnimeSeries, episodeNumber: number, lang: LanguageMode) => void;
  onDownload: (series: AnimeSeries, episodeNumber: number, lang: LanguageMode) => void;
  onOpenDetail: (series: AnimeSeries) => void;
}

export function HeroSpotlight({
  series,
  preferredLang,
  onWatch,
  onDownload,
  onOpenDetail,
}: HeroSpotlightProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const activeLang: LanguageMode =
    preferredLang === 'VF' && series.hasVf
      ? 'VF'
      : preferredLang === 'VOSTFR' && series.hasVostfr
      ? 'VOSTFR'
      : series.defaultLang;

  const episodeCount =
    activeLang === 'VF' ? series.vfEpisodesCount : series.vostfrEpisodesCount;

  const langLabel =
    series.hasVf && series.hasVostfr
      ? 'VF & VOSTFR'
      : series.hasVf
      ? 'VF'
      : 'VOSTFR';

  return (
    <section
      aria-label="Série animée mise en avant"
      className="relative overflow-hidden rounded-3xl border border-white/[0.08] bg-zinc-900/60 shadow-2xl shadow-black/60 backdrop-blur-xl"
    >
      <div className="relative min-h-[360px] sm:min-h-[400px] lg:min-h-[450px]">
        {!imgFailed && series.backdropUrl ? (
          <img
            src={series.backdropUrl}
            alt={`Illustration de ${series.title}`}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="absolute inset-0 h-full w-full object-cover object-center transition-transform duration-700"
          />
        ) : (
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-br from-zinc-800 via-zinc-900 to-[#09090b]"
          />
        )}

        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-[#09090b] via-[#09090b]/85 to-[#09090b]/25"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#09090b] via-[#09090b]/25 to-transparent"
        />

        <div className="relative z-10 flex min-h-[360px] flex-col justify-end p-5 sm:min-h-[400px] sm:p-8 lg:min-h-[450px] lg:max-w-2xl lg:p-10">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-zinc-300 tabular-nums">
            <span className="rounded-md border border-orange-500/35 bg-orange-500/15 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider text-[#FB923C]">
              1080p · À l’affiche
            </span>
            <span className="rounded-md border border-white/10 bg-white/[0.06] px-2 py-0.5 text-[11px] font-bold text-white">
              {langLabel}
            </span>
            <span>
              {episodeCount} {episodeCount > 1 ? 'épisodes' : 'épisode'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{series.genres.slice(0, 2).join(' / ')}</span>
            <span aria-hidden="true">·</span>
            <span className="text-amber-300">{series.rating.toFixed(1)} ★</span>
          </div>

          <h1 className="mt-3 font-display text-3xl font-extrabold tracking-tight text-white text-balance sm:text-5xl">
            {series.title}
          </h1>

          <p className="mt-3 line-clamp-3 max-w-xl text-sm leading-relaxed text-zinc-300 sm:text-base">
            {series.synopsis}
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            {series.isAvailable === false ? (
              <button
                type="button"
                onClick={() => onOpenDetail(series)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900/90 px-5 py-2.5 text-sm font-semibold text-white backdrop-blur-md transition-all hover:border-[#F97316]/60 active:scale-[0.98] whitespace-nowrap shrink-0"
              >
                <Info className="h-4 w-4" aria-hidden="true" />
                <span>Non disponible sur Anime App</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onWatch(series, 1, activeLang)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-gradient-to-r from-[#F97316] to-[#FB923C] px-5 py-2.5 text-sm font-bold text-[#09090b] shadow-lg shadow-orange-500/20 transition-all hover:brightness-110 active:scale-[0.98] whitespace-nowrap shrink-0"
                >
                  <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                  <span>Regarder Ép. 1 ({activeLang})</span>
                </button>

                <button
                  type="button"
                  onClick={() => onDownload(series, 1, activeLang)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 py-2.5 text-sm font-semibold text-white backdrop-blur-md transition-all hover:border-[#F97316]/60 hover:bg-white/[0.1] active:scale-[0.98] whitespace-nowrap shrink-0"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Télécharger MP4</span>
                </button>

                <button
                  type="button"
                  onClick={() => onOpenDetail(series)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl px-3 py-2.5 text-sm font-semibold text-zinc-300 transition-colors hover:text-white whitespace-nowrap shrink-0"
                >
                  <Info className="h-4 w-4" aria-hidden="true" />
                  <span>Tous les épisodes</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
