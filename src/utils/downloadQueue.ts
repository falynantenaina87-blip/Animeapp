import { useEffect, useState } from 'react';
import type { LanguageMode } from '../types/stream';
import {
  deleteOfflineVideo,
  makeOfflineEpisodeId,
  saveVideoOffline,
  type OfflineSaveProgress,
  type OfflineVideoMeta,
  type SaveOfflineVideoInput,
  type SaveVideoOfflineOptions,
} from './offlineStorage';

export const DOWNLOAD_QUEUE_STORAGE_KEY = 'animeapp_download_queue_v1';

export type DownloadQueueStatus = 'queued' | 'downloading' | 'paused' | 'completed' | 'error';

export interface DownloadQueueTask {
  id: string;
  animeId: string;
  animeTitle: string;
  seasonNumber: number;
  episodeNumber: number;
  lang: LanguageMode;
  quality: string;
  posterUrl?: string;
  sourceUrl: string;
  fallbackProxyUrl?: string;
  format: 'MP4' | 'HLS' | 'VIDEO';
  status: DownloadQueueStatus;
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  errorMessage?: string;
  addedAt: string;
}

export interface EnqueueDownloadInput {
  id?: string;
  animeId: string;
  animeTitle: string;
  seasonNumber?: number;
  episodeNumber: number;
  lang: LanguageMode;
  quality?: string;
  posterUrl?: string;
  sourceUrl: string;
  fallbackProxyUrl?: string;
  format?: 'MP4' | 'HLS' | 'VIDEO';
}

export interface DownloadQueueStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface DownloadQueueDeps {
  storage?: DownloadQueueStorageLike | null;
  saveFn?: (
    meta: SaveOfflineVideoInput,
    streamUrl: string,
    options?: ((progress: OfflineSaveProgress) => void) | SaveVideoOfflineOptions
  ) => Promise<OfflineVideoMeta>;
  deleteFn?: (id: string) => Promise<void>;
  onCompleted?: (meta: OfflineVideoMeta) => void;
}

export class DownloadQueueManager {
  private tasks: DownloadQueueTask[] = [];
  private listeners = new Set<(tasks: DownloadQueueTask[]) => void>();
  private controllers = new Map<string, AbortController>();
  private running = false;
  private deps: DownloadQueueDeps;

  constructor(deps: DownloadQueueDeps = {}) {
    this.deps = deps;
    this.load();
  }

  private getStorage(): DownloadQueueStorageLike | null {
    if (this.deps.storage !== undefined) return this.deps.storage;
    if (typeof localStorage !== 'undefined') return localStorage;
    return null;
  }

  private load(): void {
    const store = this.getStorage();
    if (!store) return;
    try {
      const raw = store.getItem(DOWNLOAD_QUEUE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      this.tasks = parsed
        .filter((item): item is DownloadQueueTask => Boolean(item && typeof item.id === 'string'))
        .map((item) =>
          item.status === 'downloading' ? { ...item, status: 'paused', speedBytesPerSec: 0 } : item
        );
    } catch {
      this.tasks = [];
    }
  }

  private persist(): void {
    const store = this.getStorage();
    if (!store) return;
    try {
      store.setItem(DOWNLOAD_QUEUE_STORAGE_KEY, JSON.stringify(this.tasks.slice(0, 100)));
    } catch {
      // Ignore quota errors
    }
  }

  private emit(): void {
    this.persist();
    const snapshot = this.getTasks();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  public getTasks(): DownloadQueueTask[] {
    return this.tasks.map((t) => ({ ...t }));
  }

  public subscribe(listener: (tasks: DownloadQueueTask[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.getTasks());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public enqueue(input: EnqueueDownloadInput): DownloadQueueTask {
    const seasonNumber = Math.max(1, Number(input.seasonNumber) || 1);
    const episodeNumber = Math.max(1, Number(input.episodeNumber) || 1);
    const id =
      input.id ||
      makeOfflineEpisodeId(input.animeId, episodeNumber, input.lang, seasonNumber);

    const existing = this.tasks.find((t) => t.id === id);
    if (existing) {
      if (existing.status === 'paused' || existing.status === 'error') {
        existing.sourceUrl = input.sourceUrl || existing.sourceUrl;
        existing.fallbackProxyUrl = input.fallbackProxyUrl ?? existing.fallbackProxyUrl;
        existing.status = 'queued';
        existing.errorMessage = undefined;
        this.emit();
        void this.pump();
      }
      return { ...existing };
    }

    const task: DownloadQueueTask = {
      id,
      animeId: input.animeId.trim().toLowerCase() || id,
      animeTitle: input.animeTitle.trim() || 'Vidéo',
      seasonNumber,
      episodeNumber,
      lang: input.lang,
      quality: input.quality || '720P',
      posterUrl: input.posterUrl,
      sourceUrl: input.sourceUrl,
      fallbackProxyUrl: input.fallbackProxyUrl,
      format: input.format || 'MP4',
      status: 'queued',
      loadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      addedAt: new Date().toISOString(),
    };

    this.tasks = [task, ...this.tasks];
    this.emit();
    void this.pump();
    return { ...task };
  }

  public pause(id: string): void {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return;
    if (task.status === 'queued' || task.status === 'downloading') {
      task.status = 'paused';
      task.speedBytesPerSec = 0;
      const ac = this.controllers.get(id);
      if (ac) {
        ac.abort();
        this.controllers.delete(id);
      }
      this.emit();
    }
  }

  public resume(id: string): void {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return;
    if (task.status === 'paused' || task.status === 'error') {
      task.status = 'queued';
      task.errorMessage = undefined;
      this.emit();
      void this.pump();
    }
  }

  public async cancel(id: string): Promise<void> {
    const ac = this.controllers.get(id);
    if (ac) {
      ac.abort();
      this.controllers.delete(id);
    }
    this.tasks = this.tasks.filter((t) => t.id !== id);
    this.emit();
    const delFn = this.deps.deleteFn || deleteOfflineVideo;
    await delFn(id).catch(() => {});
  }

  public remove(id: string): void {
    if (this.controllers.has(id)) {
      void this.cancel(id);
      return;
    }
    this.tasks = this.tasks.filter((t) => t.id !== id);
    this.emit();
  }

  public async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;

    try {
      while (true) {
        // Toujours 1 seul téléchargement actif à la fois (séquentiel)
        const nextTask = [...this.tasks].reverse().find((t) => t.status === 'queued');
        if (!nextTask) break;

        nextTask.status = 'downloading';
        nextTask.errorMessage = undefined;
        this.emit();

        const ac = new AbortController();
        this.controllers.set(nextTask.id, ac);

        const saveFn = this.deps.saveFn || saveVideoOffline;

        try {
          const meta = await saveFn(
            {
              id: nextTask.id,
              animeId: nextTask.animeId,
              animeTitle: nextTask.animeTitle,
              episodeNumber: nextTask.episodeNumber,
              seasonNumber: nextTask.seasonNumber,
              lang: nextTask.lang,
              quality: nextTask.quality,
              posterUrl: nextTask.posterUrl,
              format: nextTask.format,
              sourceUrl: nextTask.sourceUrl,
            },
            nextTask.sourceUrl,
            {
              signal: ac.signal,
              fallbackProxyUrl: nextTask.fallbackProxyUrl,
              onProgress: (prog) => {
                const target = this.tasks.find((t) => t.id === nextTask.id);
                if (!target || target.status !== 'downloading') return;
                target.loadedBytes = prog.loaded;
                target.totalBytes = prog.total;
                target.percent = prog.percent;
                target.speedBytesPerSec = prog.speedBytesPerSec || 0;
                this.emit();
              },
            }
          );

          const finished = this.tasks.find((t) => t.id === nextTask.id);
          if (finished && finished.status === 'downloading') {
            finished.status = 'completed';
            finished.percent = 100;
            finished.speedBytesPerSec = 0;
            if (meta.sizeBytes) {
              finished.loadedBytes = meta.sizeBytes;
              finished.totalBytes = meta.sizeBytes;
            }
            this.emit();
            this.deps.onCompleted?.(meta);
          }
        } catch (err) {
          const target = this.tasks.find((t) => t.id === nextTask.id);
          if (target) {
            const isAbort =
              (err instanceof Error && err.name === 'AbortError') || ac.signal.aborted;
            if (isAbort) {
              if (target.status !== 'paused') {
                target.status = 'paused';
              }
            } else {
              target.status = 'error';
              target.errorMessage =
                err instanceof Error ? err.message : 'Échec du téléchargement.';
            }
            target.speedBytesPerSec = 0;
            this.emit();
          }
        } finally {
          this.controllers.delete(nextTask.id);
        }
      }
    } finally {
      this.running = false;
    }
  }
}

export const globalDownloadQueue = new DownloadQueueManager();

export function useDownloadQueue(): DownloadQueueTask[] {
  const [tasks, setTasks] = useState<DownloadQueueTask[]>(() =>
    globalDownloadQueue.getTasks()
  );

  useEffect(() => {
    return globalDownloadQueue.subscribe(setTasks);
  }, []);

  return tasks;
}
