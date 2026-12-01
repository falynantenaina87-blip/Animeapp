import { useState } from 'react';
import { Film } from 'lucide-react';
import type { AnimeSeries, LanguageMode } from '../types/stream';

interface AnimeCardProps {
  series: AnimeSeries;
  preferredLang: LanguageMode | 'ALL';
  onSelect: (series: AnimeSeries) => void;
  subtitleOverride?: string;
}

export function AnimeCard({
  series,
  preferredLang,
  onSelect,
  subtitleOverride,
}: AnimeCardProps) {
  const [imgError, setImgError] = useState(false);

  const activeLang: LanguageMode =
    preferredLang === 'VF' && series.hasVf
      ? 'VF'
      : preferredLang === 'VOSTFR' && series.hasVostfr
      ? 'VOSTFR'
      : series.defaultLang;

  const epCount =
    activeLang === 'VF' ? series.vfEpisodesCount : series.vostfrEpisodesCount;

  const langText =
    series.hasVf && series.hasVostfr
      ? 'VF / VOSTFR'
      : series.hasVf
      ? 'VF'
      : 'VOSTFR';

  const seasonCount = series.seasonsCount || series.seasons?.length || 1;
  const isUnavailable = series.isAvailable === false;
  const hasImage = Boolean(series.posterUrl) && !imgError;

  return (
    <button
      type="button"
      onClick={() => onSelect(series)}
      aria-label={
        isUnavailable
          ? `Ouvrir ${series.title} (Non disponible dans Anime App)`
          : `Ouvrir ${series.title} (${seasonCount > 1 ? `${seasonCount} saisons, ` : ''}${langText}, ${epCount} épisodes)`
      }
      className="group flex w-full flex-col rounded-2xl text-left transition-transform duration-200 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F97316]"
    >
      <div
        className={`relative aspect-[3/4] w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-zinc-900/70 shadow-lg shadow-black/40 transition-all duration-200 ease-out group-hover:-translate-y-1 group-hover:border-[#F97316]/50 group-hover:shadow-orange-500/10 ${
          isUnavailable ? 'opacity-65' : ''
        }`}
      >
        {hasImage ? (
          <img
            src={series.posterUrl}
            alt={`Affiche de ${series.title}`}
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.04]"
          />
        ) : (
          <div
            className="flex h-full w-full flex-col justify-between p-5"
            style={{
              background: `linear-gradient(155deg, ${series.accentHue}26 0%, #18181b 55%, #09090b 100%)`,
            }}
          >
            <div className="flex items-center justify-between text-xs text-zinc-400 tabular-nums">
              <span>{series.year}</span>
              <Film className="h-4 w-4 text-zinc-400" aria-hidden="true" />
            </div>
            <div>
              {series.originalTitle && (
                <p className="text-xs font-medium text-zinc-400">
                  {series.originalTitle}
                </p>
              )}
              <p className="mt-1 font-display text-xl font-extrabold leading-tight text-white">
                {series.title}
              </p>
              <div
                aria-hidden="true"
                className="mt-3 h-0.5 w-10"
                style={{ backgroundColor: series.accentHue }}
              />
            </div>
            <p className="text-xs text-zinc-400 tabular-nums">
              {series.genres.slice(0, 2).join(' · ')}
            </p>
          </div>
        )}

        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-[#09090b]/90 via-[#09090b]/30 to-transparent"
        />

        <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex items-center justify-between gap-1.5 text-[10px] font-bold tracking-wide text-zinc-100 tabular-nums">
          <span className="min-w-0 truncate whitespace-nowrap rounded-md border border-white/10 bg-[#09090b]/80 px-1.5 py-0.5 backdrop-blur-md">
            {isUnavailable
              ? 'Indisp.'
              : `1080p · ${series.hasVf && series.hasVostfr ? 'VF/VOSTFR' : langText}`}
          </span>
          {!isUnavailable && (
            <span className="shrink-0 whitespace-nowrap rounded-md border border-white/10 bg-[#09090b]/80 px-1.5 py-0.5 text-amber-300 backdrop-blur-md">
              {series.rating.toFixed(1)} ★
            </span>
          )}
        </div>
      </div>

      <div className="mt-2.5 px-0.5">
        <h3 className="truncate font-display text-base font-bold text-white transition-colors group-hover:text-[#FB923C]">
          {series.title}
        </h3>
        <p className="mt-0.5 truncate text-xs text-zinc-400 tabular-nums">
          {isUnavailable
            ? `Indisponible · 0 ép. · ${series.rating.toFixed(1)} ★`
            : subtitleOverride ||
              `${seasonCount > 1 ? `${seasonCount} saisons · ` : ''}${epCount} ép.`}
        </p>
      </div>
    </button>
  );
}
