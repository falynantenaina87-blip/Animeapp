import { Download, Film, Flame, Home, Play, Search } from 'lucide-react';
import type { NavTab } from '../types/stream';
import { isNativeCapacitorApp } from '../utils/directSupabase';

interface HeaderProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onFocusSearch: () => void;
  downloadsCount: number;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string }> = [
  { id: 'discover', label: 'Découvrir' },
  { id: 'latest', label: 'Nouveautés' },
  { id: 'catalog', label: 'Catalogue' },
  { id: 'downloads', label: 'Hors-ligne' },
];

export function Header({
  activeTab,
  onSelectTab,
  onFocusSearch,
  downloadsCount,
}: HeaderProps) {
  const isNative = typeof window !== 'undefined' && isNativeCapacitorApp();

  return (
    <>
      <header
        style={{
          paddingTop: isNative
            ? 'max(env(safe-area-inset-top, 0px), 36px)'
            : 'env(safe-area-inset-top, 0px)',
        }}
        className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#09090b]/92 backdrop-blur-xl"
      >
        <div className="mx-auto flex h-14 max-w-[1280px] items-center justify-between gap-4 px-4 sm:px-6 lg:h-16">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              onSelectTab('discover');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="inline-flex items-center gap-2.5 font-display text-lg font-extrabold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#F97316] to-[#EA580C] text-[#09090b] shadow-lg shadow-orange-500/20">
              <Play className="h-4 w-4 fill-current translate-x-[0.5px]" aria-hidden="true" />
            </span>
            <span>Anime App</span>
          </a>

          <nav
            aria-label="Navigation principale"
            className="hidden md:flex items-center gap-6 text-sm font-semibold"
          >
            {NAV_ITEMS.map((item) => {
              const isActive = activeTab === item.id;
              const label =
                item.id === 'downloads' && downloadsCount > 0
                  ? `${item.label} (${downloadsCount})`
                  : item.label;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`relative py-2 transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'text-white'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  {label}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 -bottom-[1px] h-0.5 bg-gradient-to-r from-[#F97316] to-[#FB923C]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={onFocusSearch}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-gradient-to-r from-[#F97316] to-[#FB923C] px-4 py-2 text-xs font-bold text-[#09090b] shadow-md shadow-orange-500/15 transition-all hover:brightness-110 active:scale-[0.98] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F97316]"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Rechercher</span>
            </button>
          </div>
        </div>
      </header>

      <nav
        aria-label="Navigation mobile"
        className="fixed bottom-0 left-0 right-0 z-30 grid h-14 grid-cols-4 border-t border-white/[0.08] bg-[#09090b]/92 backdrop-blur-xl md:hidden"
      >
        <button
          type="button"
          onClick={() => onSelectTab('discover')}
          className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-tight transition-colors ${
            activeTab === 'discover' ? 'text-[#FB923C]' : 'text-zinc-400'
          }`}
        >
          <Home className="h-4 w-4" aria-hidden="true" />
          <span className="whitespace-nowrap">Découvrir</span>
        </button>
        <button
          type="button"
          onClick={() => onSelectTab('latest')}
          className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-tight transition-colors ${
            activeTab === 'latest' ? 'text-[#FB923C]' : 'text-zinc-400'
          }`}
        >
          <Flame className="h-4 w-4" aria-hidden="true" />
          <span className="whitespace-nowrap">Nouveautés</span>
        </button>
        <button
          type="button"
          onClick={() => onSelectTab('catalog')}
          className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-tight transition-colors ${
            activeTab === 'catalog' ? 'text-[#FB923C]' : 'text-zinc-400'
          }`}
        >
          <Film className="h-4 w-4" aria-hidden="true" />
          <span className="whitespace-nowrap">Catalogue</span>
        </button>
        <button
          type="button"
          onClick={() => onSelectTab('downloads')}
          className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-tight transition-colors ${
            activeTab === 'downloads' ? 'text-[#FB923C]' : 'text-zinc-400'
          }`}
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          <span className="whitespace-nowrap tabular-nums">
            Hors-ligne{downloadsCount > 0 ? ` (${downloadsCount})` : ''}
          </span>
        </button>
      </nav>
    </>
  );
}
