import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Cloud,
  Download,
  HardDrive,
  ImagePlus,
  Info,
  Loader2,
  Maximize2,
  Pin,
  Play,
  RefreshCw,
  Repeat2,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ProviderClient } from '../../lib/api';
import {
  formatBytes,
  formatRemainingTtl,
  isJobServerExpired,
} from '../../lib/cache-policy';
import {
  getCachedOutputBlobs,
  saveCachedPosterBlob,
} from '../../lib/db';
import {
  computeJobProgressPercent,
  formatDurationShort,
  formatTimestampShort,
  isFinalizingStage,
} from '../../lib/progress';
import {
  isTerminalStatus,
  type CachedOutputSummary,
  type InputRole,
  type LiveConnectionState,
  type MediaTrayItem,
  type ProviderJob,
  type PrunePlan,
  type StorageSettings,
} from '../../lib/types';
import {
  StorageAlertBanner,
  type ExportProgressState,
} from './StorageAlertBanner';

export interface JobRefMiniCard {
  key: string;
  role: InputRole;
  shortTag: string;
  src: string | null;
  missing: boolean;
  title: string;
}

export function resolveJobRefMiniCards(
  job: ProviderJob,
  trayThumbUrls: ReadonlyMap<string, string>,
): JobRefMiniCard[] {
  const refs = job.inputRefs ?? [];
  if (refs.length > 0) {
    let refCounter = 0;
    return refs.slice(0, 3).map((ref, idx) => {
      const shortTag =
        ref.role === 'first_frame'
          ? '1'
          : ref.role === 'last_frame'
            ? 'L'
            : `R${++refCounter}`;
      const roleLabel =
        ref.role === 'first_frame'
          ? '1st Frame'
          : ref.role === 'last_frame'
            ? 'Last Frame'
            : `Ref ${refCounter}`;
      const trayUrl = ref.trayItemId ? (trayThumbUrls.get(ref.trayItemId) ?? null) : null;
      const src = trayUrl || ref.thumbDataUri || null;
      const missing = !src;
      const title = missing
        ? `${roleLabel} — not in local storage`
        : trayUrl
          ? `${roleLabel}${ref.label ? ` · ${ref.label}` : ''}`
          : `${roleLabel} (cached preview)`;
      return {
        key: `${ref.trayItemId ?? ref.role}_${idx}`,
        role: ref.role,
        shortTag,
        src,
        missing,
        title,
      };
    });
  }

  // Remote-synced frame/ref video jobs with no local inputRefs: show a clean blank ref card
  if (job.modality === 'video' && (job.mode === 'fl2va' || job.mode === 'ref2va')) {
    const isFl = job.mode === 'fl2va';
    return [
      {
        key: 'missing_0',
        role: isFl ? 'first_frame' : 'reference_image',
        shortTag: isFl ? '1' : 'R',
        src: null,
        missing: true,
        title: 'Reference image not found in local storage',
      },
    ];
  }

  return [];
}

interface HistoryViewProps {
  jobs: ProviderJob[];
  trayItems: MediaTrayItem[];
  cacheSummaryMap: Map<string, CachedOutputSummary>;
  cachingJobIds?: ReadonlySet<string>;
  storageSettings: StorageSettings;
  prunePlan: PrunePlan;
  warningDismissed: boolean;
  exportProgress: ExportProgressState | null;
  resolveClientForJob: (job: ProviderJob) => ProviderClient | null;
  liveState: LiveConnectionState;
  refreshing: boolean;
  detailJob: ProviderJob | null;
  onSelectDetailJob: (job: ProviderJob | null) => void;
  onOpenLightbox: (job: ProviderJob) => void;
  onRefresh: () => Promise<void>;
  onDeleteJob: (jobId: string) => Promise<void>;
  onAddBlobToTray: (blob: Blob, label: string, sourceJobId?: string) => Promise<void>;
  onCacheMediaBlob: (job: ProviderJob, blob: Blob, pinned?: boolean) => Promise<void>;
  onTogglePinOutput: (jobId: string, pinned: boolean) => Promise<void>;
  onEvictLocalBlob: (jobId: string) => Promise<void>;
  onReuseJob: (job: ProviderJob) => void;
  onExportAndPrune: (mode: 'folder' | 'zip', jobIds: string[]) => Promise<void>;
  onPruneOnly: (jobIds: string[]) => Promise<void>;
  onOpenStorageSettings: () => void;
  onDismissWarning: () => void;
}

export function HistoryView({
  jobs,
  trayItems,
  cacheSummaryMap,
  cachingJobIds,
  storageSettings,
  prunePlan,
  warningDismissed,
  exportProgress,
  resolveClientForJob,
  liveState,
  refreshing,
  detailJob,
  onSelectDetailJob,
  onOpenLightbox,
  onRefresh,
  onDeleteJob,
  onAddBlobToTray,
  onCacheMediaBlob,
  onTogglePinOutput,
  onEvictLocalBlob,
  onReuseJob,
  onExportAndPrune,
  onPruneOnly,
  onOpenStorageSettings,
  onDismissWarning,
}: HistoryViewProps) {
  const [trayThumbUrls, setTrayThumbUrls] = useState<Map<string, string>>(() => new Map());

  useEffect(() => {
    const next = new Map<string, string>();
    for (const item of trayItems) {
      next.set(item.id, URL.createObjectURL(item.thumbnailBlob ?? item.blob));
    }
    setTrayThumbUrls(next);
    return () => {
      for (const url of next.values()) URL.revokeObjectURL(url);
    };
  }, [trayItems]);

  const showAlert =
    prunePlan.status === 'over_limit' ||
    (prunePlan.status === 'warning' && !warningDismissed);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-white">
      {/* Slim Header / Sync Strip */}
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2.5 pb-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[15px] font-semibold text-[#222120]">History</h2>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#f0efed] px-2.5 py-0.5 text-[11.5px] font-medium text-[#665f62]">
            <span
              className={`h-2 w-2 rounded-full ${
                liveState === 'live'
                  ? 'bg-emerald-500'
                  : liveState === 'fallback'
                    ? 'bg-amber-400'
                    : liveState === 'connecting'
                      ? 'bg-[#6d4aff] animate-pulse'
                      : 'bg-[#b5aeb1]'
              }`}
            />
            {liveState === 'live'
              ? 'Live'
              : liveState === 'fallback'
                ? '15s sync'
                : liveState === 'connecting'
                  ? 'Connecting'
                  : 'Local'}
          </span>
        </div>

        <button
          type="button"
          disabled={refreshing}
          onClick={() => void onRefresh()}
          className="inline-flex items-center gap-1.5 rounded-full bg-[#f0efed] px-3 py-1 text-xs font-semibold text-[#222120] transition hover:bg-[#e6e2dd] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Sync
        </button>
      </div>

      {/* Scrollable 2+ Column Visual Gallery */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {showAlert && (
          <div className="mb-2.5">
            <StorageAlertBanner
              plan={prunePlan}
              exportProgress={exportProgress}
              onExportAndPrune={onExportAndPrune}
              onPruneOnly={onPruneOnly}
              onOpenStorageSettings={onOpenStorageSettings}
              onDismiss={prunePlan.status === 'warning' ? onDismissWarning : undefined}
            />
          </div>
        )}

        {jobs.length === 0 ? (
          <div className="mt-2 flex min-h-[240px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[#dcd6d1] bg-[#faf9f7] px-5 py-10 text-center">
            <div className="grid h-10 w-10 place-items-center rounded-full bg-white text-[#665f62] shadow-xs">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="text-xs font-semibold text-[#222120]">No generations yet</div>
            <p className="max-w-[230px] text-[11px] leading-relaxed text-[#7c7277]">
              Select reference images in Studio and click Generate. Videos &amp; images appear here.
            </p>
          </div>
        ) : (
          <div
            className="grid gap-2"
            style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(154px, 1fr))' }}
          >
            {jobs.map((job) => (
              <HistoryTile
                key={job.jobId}
                job={job}
                trayThumbUrls={trayThumbUrls}
                cacheSummary={cacheSummaryMap.get(job.jobId)}
                isSaving={Boolean(cachingJobIds?.has(job.jobId))}
                storageSettings={storageSettings}
                client={resolveClientForJob(job)}
                onOpenLightbox={() => onOpenLightbox(job)}
                onOpenDetails={() => onSelectDetailJob(job)}
                onReuse={() => onReuseJob(job)}
                onDelete={() => void onDeleteJob(job.jobId)}
                onCacheMediaBlob={onCacheMediaBlob}
                onTogglePinOutput={onTogglePinOutput}
              />
            ))}
          </div>
        )}
      </div>

      {/* Job Details Sheet (prompt, seed, refs, reuse, free local cache, delete) */}
      {detailJob && (
        <JobDetailSheet
          job={detailJob}
          cacheSummary={cacheSummaryMap.get(detailJob.jobId)}
          client={resolveClientForJob(detailJob)}
          onClose={() => onSelectDetailJob(null)}
          onOpenLightbox={() => {
            const j = detailJob;
            onSelectDetailJob(null);
            onOpenLightbox(j);
          }}
          onReuse={() => {
            const j = detailJob;
            onSelectDetailJob(null);
            onReuseJob(j);
          }}
          onAddImageToTray={async () => {
            const cached = await getCachedOutputBlobs(detailJob.jobId).catch(() => null);
            const src = detailJob.dataUri || detailJob.outputUrl;
            const jobClient = resolveClientForJob(detailJob);
            const blob =
              cached?.blob ?? (src && jobClient ? await jobClient.fetchMediaBlob(src) : null);
            if (blob) {
              await onAddBlobToTray(blob, `Gen ${detailJob.jobId.slice(-6)}`, detailJob.jobId);
              onSelectDetailJob(null);
            }
          }}
          onEvictLocalBlob={async () => {
            const id = detailJob.jobId;
            await onEvictLocalBlob(id);
          }}
          onDelete={async () => {
            const id = detailJob.jobId;
            onSelectDetailJob(null);
            await onDeleteJob(id);
          }}
        />
      )}
    </div>
  );
}

function HistoryTile({
  job,
  trayThumbUrls,
  cacheSummary,
  isSaving,
  storageSettings,
  client,
  onOpenLightbox,
  onOpenDetails,
  onReuse,
  onDelete,
  onCacheMediaBlob,
  onTogglePinOutput,
}: {
  job: ProviderJob;
  trayThumbUrls: ReadonlyMap<string, string>;
  cacheSummary?: CachedOutputSummary;
  isSaving: boolean;
  storageSettings: StorageSettings;
  client: ProviderClient | null;
  onOpenLightbox: () => void;
  onOpenDetails: () => void;
  onReuse: () => void;
  onDelete: () => void;
  onCacheMediaBlob: (job: ProviderJob, blob: Blob, pinned?: boolean) => Promise<void>;
  onTogglePinOutput: (jobId: string, pinned: boolean) => Promise<void>;
}) {
  const tileRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [savingPin, setSavingPin] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [completingPct, setCompletingPct] = useState<number | null>(null);

  const isRunning = !isTerminalStatus(job.status);
  const isFailed = job.status === 'failed';
  const prevRunningRef = useRef(isRunning);
  const lastDisplayedPctRef = useRef<number>(0);

  // Tick every 250ms only while this tile is actively running
  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [isRunning]);

  // Smooth ~700ms completion ramp to 100% when a live tile finishes
  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = isRunning;
    if (!wasRunning || job.status !== 'completed') return;

    const startPct = Math.max(85, Math.min(99, lastDisplayedPctRef.current || 92));
    const startedAt = performance.now();
    const durationMs = 700;
    setCompletingPct(startPct);
    const id = window.setInterval(() => {
      const t = Math.min(1, (performance.now() - startedAt) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const nextPct = Math.round(startPct + (100 - startPct) * eased);
      setCompletingPct(nextPct);
      if (t >= 1) {
        window.clearInterval(id);
        window.setTimeout(() => setCompletingPct(null), 140);
      }
    }, 35);
    return () => window.clearInterval(id);
  }, [isRunning, job.status]);
  const isLocallyCached = Boolean(cacheSummary?.hasMedia);
  const isPinned = Boolean(cacheSummary?.pinned);
  const serverExpired = isJobServerExpired(job);
  const ttlText = formatRemainingTtl(job.expiresAt);
  const sourcePath = job.dataUri || job.outputUrl || null;
  const posterPath = job.previewUrl && job.previewUrl !== sourcePath ? job.previewUrl : null;
  const canOpenMedia =
    job.status === 'completed' &&
    (isLocallyCached || (Boolean(sourcePath) && Boolean(client) && !serverExpired));

  const waitingRefThumb = job.inputRefs?.[0]?.thumbDataUri ?? null;
  const refMiniCards = resolveJobRefMiniCards(job, trayThumbUrls);

  useEffect(() => {
    if (inView || !tileRef.current || typeof IntersectionObserver === 'undefined') {
      if (typeof IntersectionObserver === 'undefined') setInView(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          obs.disconnect();
        }
      },
      { rootMargin: '140px' },
    );
    obs.observe(tileRef.current);
    return () => obs.disconnect();
  }, [inView]);

  // Load lightweight thumbnail for completed jobs (local poster/image first, else remote poster)
  useEffect(() => {
    if (job.status !== 'completed' || !inView) return;
    const controller = new AbortController();
    let createdUrl: string | null = null;

    void (async () => {
      try {
        const cached = await getCachedOutputBlobs(job.jobId).catch(() => null);
        if (controller.signal.aborted) return;

        if (job.modality === 'image' && cached?.blob) {
          createdUrl = URL.createObjectURL(cached.blob);
          setThumbUrl(createdUrl);
          return;
        }
        if (cached?.posterBlob) {
          createdUrl = URL.createObjectURL(cached.posterBlob);
          setThumbUrl(createdUrl);
          return;
        }

        // For videos without a cached poster, fetch lightweight WebP poster from server
        if (job.modality === 'video' && posterPath && client && !serverExpired) {
          const blob = await client.fetchMediaBlob(posterPath, controller.signal);
          if (controller.signal.aborted) return;
          createdUrl = URL.createObjectURL(blob);
          setThumbUrl(createdUrl);
          void saveCachedPosterBlob({
            jobId: job.jobId,
            modality: 'video',
            posterBlob: blob,
          }).catch(() => {});
          return;
        }

        // For generated images not yet cached, load image preview & write-through cache if allowed
        if (job.modality === 'image' && sourcePath && client && !serverExpired) {
          const blob = await client.fetchMediaBlob(sourcePath, controller.signal);
          if (controller.signal.aborted) return;
          createdUrl = URL.createObjectURL(blob);
          setThumbUrl(createdUrl);
          if (storageSettings.cacheLimitMb > 0 && storageSettings.autoCacheNewOutputs) {
            void onCacheMediaBlob(job, blob).catch(() => {});
          }
        }
      } catch {
        // Fallback to ref thumbnail or clean placeholder
      }
    })();

    return () => {
      controller.abort();
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [
    job,
    inView,
    posterPath,
    sourcePath,
    client,
    serverExpired,
    storageSettings.cacheLimitMb,
    storageSettings.autoCacheNewOutputs,
    onCacheMediaBlob,
  ]);

  const handleDownload = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const ext = job.modality === 'video' ? 'mp4' : 'png';
    setDownloading(true);
    try {
      const cached = await getCachedOutputBlobs(job.jobId).catch(() => null);
      const blob =
        cached?.blob ?? (sourcePath && client && !serverExpired ? await client.fetchMediaBlob(sourcePath) : null);
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `splicy-${job.jobId}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } finally {
      setDownloading(false);
    }
  };

  const handlePinOrKeep = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isLocallyCached) {
      await onTogglePinOutput(job.jobId, !isPinned);
      return;
    }
    if (!sourcePath || !client || serverExpired) return;
    setSavingPin(true);
    try {
      const blob = await client.fetchMediaBlob(sourcePath);
      await onCacheMediaBlob(job, blob, true);
    } finally {
      setSavingPin(false);
    }
  };

  const rawLivePct = isRunning ? computeJobProgressPercent(job, nowMs) : null;
  if (rawLivePct !== null && rawLivePct > lastDisplayedPctRef.current) {
    lastDisplayedPctRef.current = rawLivePct;
  }
  const progressPct =
    completingPct !== null
      ? completingPct
      : rawLivePct !== null
        ? Math.max(rawLivePct, lastDisplayedPctRef.current)
        : null;
  const finalizing = isFinalizingStage(job);
  const showActiveOverlay = isRunning || completingPct !== null || (job.status === 'completed' && isSaving && !thumbUrl);

  const activeStatusLabel =
    completingPct !== null
      ? completingPct >= 100 && isSaving
        ? 'Saving…'
        : `Finishing ${completingPct}%`
      : job.status === 'completed' && isSaving
        ? 'Saving…'
        : finalizing
          ? progressPct !== null
            ? `Finalizing ${progressPct}%`
            : 'Finalizing…'
          : job.status === 'running'
            ? progressPct !== null
              ? `Generating ${progressPct}%`
              : 'Generating…'
            : 'Queued…';

  const floatIconClass =
    'grid h-7 w-7 place-items-center rounded-full bg-white/90 text-[#222120] shadow-[0_2px_8px_rgba(0,0,0,0.2)] backdrop-blur-sm transition hover:bg-white active:scale-95 disabled:opacity-50';

  return (
    <div
      ref={tileRef}
      className="group relative aspect-[4/5] overflow-hidden rounded-2xl border border-[#ece8e3] bg-[#f0efed]"
    >
      {/* STATE 1: WAITING / GENERATING / COMPLETING RAMP / SAVING */}
      {showActiveOverlay && (
        <div
          onClick={onOpenDetails}
          className="relative flex h-full w-full cursor-pointer flex-col items-center justify-center overflow-hidden bg-[#ebe7e4]"
        >
          {waitingRefThumb ? (
            <img
              src={waitingRefThumb}
              alt=""
              className="splicy-waiting-blur absolute inset-0 h-full w-full object-cover blur-md"
            />
          ) : (
            <div className="splicy-waiting-blur absolute inset-0 bg-gradient-to-br from-[#e7e1eb] via-[#f2eeea] to-[#ddd6e8]" />
          )}

          {/* Soft flashing shimmer sweep */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden bg-[#141214]/20">
            <div className="splicy-shimmer-sweep absolute inset-y-0 -left-1/2 w-1/2 bg-gradient-to-r from-transparent via-white/30 to-transparent" />
          </div>

          {/* Center frosted spinner + status + progress bar */}
          <div className="relative z-10 flex w-[78%] flex-col items-center gap-1.5 text-center">
            <div className="grid h-10 w-10 place-items-center rounded-full bg-[#141214]/55 shadow-md backdrop-blur-xs">
              <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            </div>
            <span className="rounded-full bg-[#141214]/65 px-2.5 py-0.5 text-[10.5px] font-semibold text-white tabular-nums backdrop-blur-xs">
              {activeStatusLabel}
            </span>
            {progressPct !== null && (
              <div className="h-1 w-full overflow-hidden rounded-full bg-black/35 backdrop-blur-xs">
                <div
                  className="h-full rounded-full bg-white/90 transition-[width] duration-200 ease-out"
                  style={{ width: `${Math.max(2, Math.min(100, progressPct))}%` }}
                />
              </div>
            )}
          </div>

          {/* Top-left mode badge */}
          <span className="absolute top-2 left-2 z-10 rounded-full bg-[#141214]/60 px-2 py-0.5 text-[9.5px] font-semibold text-white uppercase backdrop-blur-xs">
            {job.modality === 'video' ? `${job.duration || 5}s` : 'IMG'}
          </span>

          {/* Floating Detail button */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenDetails();
            }}
            className={`absolute top-2 right-2 z-10 ${floatIconClass}`}
            title="Details"
          >
            <Info className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* STATE 2: FAILED */}
      {!showActiveOverlay && isFailed && (
        <div
          onClick={onOpenDetails}
          className="relative flex h-full w-full cursor-pointer flex-col items-center justify-center gap-1.5 bg-[#fdf2f0] p-3 text-center"
        >
          <div className="grid h-9 w-9 place-items-center rounded-full bg-red-100 text-red-600">
            <AlertCircle className="h-4.5 w-4.5" />
          </div>
          <span className="text-[11px] font-semibold text-red-800">Failed</span>
          <span className="line-clamp-2 text-[10px] text-red-700/80">
            {job.error || job.errorCode || 'Generation failed'}
          </span>
          <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
              className="grid h-6 w-6 place-items-center rounded-full bg-white/90 text-[#222120] shadow-xs backdrop-blur-xs transition hover:bg-red-500 hover:text-white"
              title="Delete job"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
          <div className="absolute right-2 bottom-2 left-2 flex items-end justify-between gap-1.5">
            {refMiniCards.length > 0 ? (
              <div className="flex items-center gap-1">
                {refMiniCards.map((card) => (
                  <RefMiniCardBadge key={card.key} card={card} onClick={onOpenDetails} />
                ))}
              </div>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onReuse();
              }}
              className="inline-flex items-center gap-1 rounded-full bg-[#222120]/88 px-2.5 py-1 text-[10.5px] font-semibold text-white shadow-xs transition hover:bg-[#222120]"
              title="Remix in Studio"
            >
              <Repeat2 className="h-3 w-3" />
              <span>Remix</span>
            </button>
          </div>
        </div>
      )}

      {/* STATE 3: COMPLETED (Always-visible storage/cloud badge; compact icon-only hover dock) */}
      {!showActiveOverlay && job.status === 'completed' && (
        <>
          <button
            type="button"
            onClick={() => (canOpenMedia ? onOpenLightbox() : onOpenDetails())}
            className="relative block h-full w-full border-0 bg-[#181618] p-0 text-left"
          >
            {thumbUrl ? (
              <img
                src={thumbUrl}
                alt=""
                className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
              />
            ) : waitingRefThumb ? (
              <img
                src={waitingRefThumb}
                alt=""
                className="h-full w-full object-cover opacity-55"
              />
            ) : (
              <div className="grid h-full w-full place-items-center bg-[#ebe7e4] text-[11px] font-medium text-[#7c7277]">
                {canOpenMedia ? (job.modality === 'video' ? 'Video' : 'Image') : 'Expired'}
              </div>
            )}

            {/* Subtle passive gradients */}
            <div className="pointer-events-none absolute inset-x-0 top-0 h-11 bg-gradient-to-b from-black/45 to-transparent" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/55 to-transparent transition-all duration-200 group-hover:h-20 group-hover:from-black/70" />

            {/* Center subtle play indicator for videos */}
            {job.modality === 'video' && canOpenMedia && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center transition-transform duration-200 group-hover:-translate-y-2">
                <div className="grid h-9 w-9 place-items-center rounded-full bg-white/88 text-[#222120] shadow-md backdrop-blur-xs transition group-hover:scale-105 group-hover:bg-white">
                  <Play className="ml-0.5 h-4 w-4 fill-current" />
                </div>
              </div>
            )}
          </button>

          {/* Top-left always-visible badges: duration + storage/cloud status (so user knows what to delete) */}
          <div className="pointer-events-none absolute top-2 left-2 flex items-center gap-1">
            {job.modality === 'video' && job.duration && (
              <span className="rounded-full bg-black/65 px-2 py-0.5 text-[10.5px] font-semibold text-white backdrop-blur-xs">
                {job.duration}s
              </span>
            )}
            {isSaving && !isLocallyCached ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                Saving…
              </span>
            ) : serverExpired && !isLocallyCached ? (
              <span className="rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white/85 backdrop-blur-xs">
                Expired
              </span>
            ) : isLocallyCached ? (
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold backdrop-blur-xs ${
                  isPinned
                    ? 'bg-amber-400/95 text-[#222120] shadow-xs'
                    : 'bg-black/65 text-white/95'
                }`}
                title={
                  isPinned
                    ? `Pinned locally (${formatBytes(cacheSummary?.bytes ?? 0)})`
                    : `Saved locally (${formatBytes(cacheSummary?.bytes ?? 0)})`
                }
              >
                {isPinned ? (
                  <Pin className="h-2.5 w-2.5" />
                ) : (
                  <HardDrive className="h-2.5 w-2.5" />
                )}
                {formatBytes(cacheSummary?.bytes ?? 0)}
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white/95 backdrop-blur-xs"
                title={ttlText && ttlText !== 'Expired' ? `Cloud copy · ${ttlText}` : 'Cloud copy'}
              >
                <Cloud className="h-2.5 w-2.5" />
                {ttlText && ttlText !== 'Expired' ? ttlText : 'Cloud'}
              </span>
            )}
          </div>

          {/* Top-right hover actions: Delete + Expand (unified across Studio, Images & History!) */}
          <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
              className="grid h-6 w-6 place-items-center rounded-full bg-white/90 text-[#222120] shadow-xs backdrop-blur-xs transition hover:bg-red-500 hover:text-white"
              title="Delete"
              aria-label="Delete"
            >
              <Trash2 className="h-3 w-3" />
            </button>
            {canOpenMedia && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenLightbox();
                }}
                className="grid h-6 w-6 place-items-center rounded-full bg-white/90 text-[#222120] shadow-xs backdrop-blur-xs transition hover:bg-white"
                title="Expand full size"
                aria-label="Expand full size"
              >
                <Maximize2 className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* Unhovered Bottom-left: Quiet Ref Image Mini-Cards (fades out smoothly on hover) */}
          {refMiniCards.length > 0 && (
            <div className="absolute bottom-2 left-2 flex items-center -space-x-1 transition-opacity duration-150 group-hover:pointer-events-none group-hover:opacity-0">
              {refMiniCards.map((card) => (
                <RefMiniCardBadge key={card.key} card={card} onClick={onOpenDetails} />
              ))}
            </div>
          )}

          {/* Hovered Bottom Action Dock: Compact larger icons without text */}
          <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center px-2 opacity-0 transition duration-150 group-hover:pointer-events-auto group-hover:opacity-100">
            <div className="inline-flex items-center gap-0.5 rounded-xl bg-[#141214]/84 p-1 shadow-md backdrop-blur-sm">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onReuse();
                }}
                className="grid h-7 w-7 place-items-center rounded-lg text-white/95 transition hover:bg-white/18 hover:text-white"
                title="Remix in Studio"
                aria-label="Remix in Studio"
              >
                <Repeat2 className="h-4 w-4" />
              </button>

              {canOpenMedia && (
                <button
                  type="button"
                  disabled={downloading}
                  onClick={(e) => void handleDownload(e)}
                  className="grid h-7 w-7 place-items-center rounded-lg text-white/95 transition hover:bg-white/18 hover:text-white disabled:opacity-50"
                  title="Save to computer"
                  aria-label="Save to computer"
                >
                  {downloading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                </button>
              )}

              {storageSettings.cacheLimitMb > 0 && canOpenMedia && (
                <button
                  type="button"
                  disabled={savingPin}
                  onClick={(e) => void handlePinOrKeep(e)}
                  className={`grid h-7 w-7 place-items-center rounded-lg transition disabled:opacity-50 ${
                    isPinned
                      ? 'bg-amber-400 text-[#222120] hover:bg-amber-300'
                      : 'text-white/95 hover:bg-white/18 hover:text-white'
                  }`}
                  title={isPinned ? 'Unpin local copy' : 'Pin locally to prevent auto-cleanup'}
                  aria-label={isPinned ? 'Unpin local copy' : 'Pin locally'}
                >
                  {savingPin ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Pin className="h-4 w-4" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDetails();
                }}
                className="grid h-7 w-7 place-items-center rounded-lg text-white/95 transition hover:bg-white/18 hover:text-white"
                title="Details & prompt"
                aria-label="Details & prompt"
              >
                <Info className="h-4 w-4" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function JobDetailSheet({
  job,
  cacheSummary,
  client,
  onClose,
  onOpenLightbox,
  onReuse,
  onAddImageToTray,
  onEvictLocalBlob,
  onDelete,
}: {
  job: ProviderJob;
  cacheSummary?: CachedOutputSummary;
  client: ProviderClient | null;
  onClose: () => void;
  onOpenLightbox: () => void;
  onReuse: () => void;
  onAddImageToTray: () => Promise<void>;
  onEvictLocalBlob: () => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const ttlText = formatRemainingTtl(job.expiresAt);
  const serverExpired = isJobServerExpired(job);
  const canOpenMedia =
    job.status === 'completed' &&
    (Boolean(cacheSummary?.hasMedia) ||
      (Boolean(job.dataUri || job.outputUrl) && Boolean(client) && !serverExpired));

  return (
    <div
      className="fixed inset-0 z-40 flex items-end bg-[#141214]/40 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex h-[92vh] w-full flex-col overflow-hidden rounded-t-[24px] border-t border-[#e6e2dd] bg-white shadow-[0_-12px_40px_rgba(20,16,24,0.2)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#f0ece7] px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-semibold text-[#222120]">Generation Details</span>
            <span className="rounded-full bg-[#f0efed] px-2.5 py-0.5 text-xs font-semibold text-[#5c5558] uppercase">
              {job.modality === 'video' ? job.mode || 'video' : 'image'}
              {job.duration ? ` · ${job.duration}s` : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid h-8 w-8 place-items-center rounded-full bg-[#f0efed] text-[#222120] hover:bg-[#e6e2dd]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3.5 text-sm">
          {/* Metadata pills */}
          <div className="flex shrink-0 flex-wrap gap-1.5 text-xs">
            <span className="rounded-full bg-[#f5f3f0] px-3 py-1 font-medium text-[#4a4447] capitalize">
              Status: {job.status}
              {!isTerminalStatus(job.status) && job.stage && job.stage !== job.status
                ? ` · ${job.stage}`
                : ''}
            </span>
            {typeof job.seed === 'number' && (
              <span className="rounded-full bg-[#f5f3f0] px-3 py-1 font-mono text-[#4a4447]">
                Seed: {job.seed}
              </span>
            )}
            {job.canvas && (
              <span className="rounded-full bg-[#f5f3f0] px-3 py-1 text-[#4a4447]">
                {job.canvas[0]}×{job.canvas[1]}
              </span>
            )}
            {cacheSummary?.hasMedia && (
              <span className="rounded-full bg-emerald-50 px-3 py-1 font-medium text-emerald-700">
                Local · {formatBytes(cacheSummary.bytes)}
              </span>
            )}
            {ttlText && (
              <span className="rounded-full bg-[#f5f3f0] px-3 py-1 text-[#665f62]">
                Server: {ttlText}
              </span>
            )}
          </div>

          {/* Lifecycle Timeline (Queued / Started / Completed + duration) */}
          {(job.createdAt || job.startedAt || job.completedAt) && (() => {
            const queuedStr = formatTimestampShort(job.createdAt);
            const startedStr = formatTimestampShort(job.startedAt);
            const completedStr = formatTimestampShort(job.completedAt);
            const queueWaitStr =
              job.createdAt && job.startedAt && job.startedAt > job.createdAt
                ? formatDurationShort(job.startedAt - job.createdAt)
                : null;
            const runDurStr =
              job.startedAt && job.completedAt && job.completedAt >= job.startedAt
                ? formatDurationShort(job.completedAt - job.startedAt)
                : job.createdAt && job.completedAt && job.completedAt >= job.createdAt
                  ? formatDurationShort(job.completedAt - job.createdAt)
                  : null;
            return (
              <div className="grid shrink-0 grid-cols-3 gap-1.5 rounded-xl bg-[#faf9f7] p-2.5 text-[11px] ring-1 ring-[#ece8e3]">
                <div>
                  <div className="text-[10px] font-semibold tracking-wide text-[#8c8488] uppercase">
                    Queued
                  </div>
                  <div className="mt-0.5 font-mono font-medium text-[#222120] tabular-nums">
                    {queuedStr ?? '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-semibold tracking-wide text-[#8c8488] uppercase">
                    Started
                  </div>
                  <div className="mt-0.5 font-mono font-medium text-[#222120] tabular-nums">
                    {startedStr ?? '—'}
                  </div>
                  {queueWaitStr && (
                    <div className="text-[10px] text-[#7c7277]">wait {queueWaitStr}</div>
                  )}
                </div>
                <div>
                  <div className="text-[10px] font-semibold tracking-wide text-[#8c8488] uppercase">
                    Completed
                  </div>
                  <div className="mt-0.5 font-mono font-medium text-[#222120] tabular-nums">
                    {completedStr ?? '—'}
                  </div>
                  {runDurStr && (
                    <div className="text-[10px] text-[#7c7277]">
                      {job.startedAt ? `gen ${runDurStr}` : `total ${runDurStr}`}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {job.status === 'failed' && (job.error || job.errorCode) && (
            <div className="shrink-0 rounded-xl bg-red-50 px-3.5 py-2.5 text-[13px] text-red-700">
              {job.error || job.errorCode}
            </div>
          )}

          {job.inputRefs && job.inputRefs.length > 0 && (
            <div className="shrink-0">
              <div className="mb-1.5 text-xs font-semibold text-[#665f62]">Input References</div>
              <div className="flex flex-wrap gap-2">
                {job.inputRefs.map((ref, idx) => (
                  <div
                    key={`${ref.trayItemId}_${idx}`}
                    className="flex items-center gap-2 rounded-xl bg-[#faf9f7] p-1.5 pr-3 ring-1 ring-[#ece8e3]"
                  >
                    {ref.thumbDataUri && (
                      <img
                        src={ref.thumbDataUri}
                        alt={ref.label}
                        className="h-10 w-10 rounded-lg object-cover"
                      />
                    )}
                    <div className="text-xs">
                      <div className="font-semibold text-[#222120] capitalize">
                        {ref.role.replace('_', ' ')}
                      </div>
                      <div className="max-w-[130px] truncate text-[#7c7277]">{ref.label}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {job.idea && (
            <div className="shrink-0">
              <div className="mb-1 text-xs font-semibold text-[#665f62]">Quick Idea</div>
              <div className="rounded-xl bg-[#faf9f7] p-3 text-sm leading-relaxed text-[#222120] ring-1 ring-[#ece8e3]">
                {job.idea}
              </div>
            </div>
          )}

          <div className="flex min-h-[220px] flex-1 flex-col">
            <div className="mb-1.5 text-xs font-semibold text-[#665f62]">Exact Prompt</div>
            <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl bg-[#faf9f7] p-3.5 text-sm leading-relaxed text-[#222120] ring-1 ring-[#ece8e3] whitespace-pre-wrap">
              {job.prompt || <span className="italic text-[#8c8488]">No prompt recorded</span>}
            </div>
          </div>
        </div>

        {/* Bottom Actions */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[#f0ece7] px-4 py-3">
          <button
            type="button"
            onClick={onReuse}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-full bg-[#222120] px-4 py-2.5 text-[13.5px] font-semibold text-white hover:bg-[#3a3336]"
          >
            <RotateCcw className="h-4 w-4" />
            Reuse in Studio
          </button>

          {canOpenMedia && (
            <button
              type="button"
              onClick={onOpenLightbox}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#f0efed] px-3.5 py-2.5 text-[13px] font-semibold text-[#222120] hover:bg-[#e6e2dd]"
            >
              <Maximize2 className="h-4 w-4" />
              View
            </button>
          )}

          {job.modality === 'image' && canOpenMedia && (
            <button
              type="button"
              onClick={() => void onAddImageToTray()}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#f0efed] px-3.5 py-2.5 text-[13px] font-semibold text-[#222120] hover:bg-[#e6e2dd]"
              title="Save generated image to Images library"
            >
              <ImagePlus className="h-4 w-4" />
              Save Ref
            </button>
          )}

          {cacheSummary?.hasMedia && !cacheSummary.pinned && (
            <button
              type="button"
              onClick={() => void onEvictLocalBlob()}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#f0efed] px-3 py-2.5 text-[12px] font-semibold text-[#5c5558] hover:bg-[#e6e2dd] hover:text-[#222120]"
              title="Remove cached local media file while keeping prompt & history"
            >
              <HardDrive className="h-3.5 w-3.5" />
              Free {formatBytes(cacheSummary.bytes)}
            </button>
          )}

          <button
            type="button"
            onClick={() => void onDelete()}
            className="grid h-10 w-10 place-items-center rounded-full bg-[#f0efed] text-[#665f62] hover:bg-red-50 hover:text-red-600"
            title="Delete job"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

function RefMiniCardBadge({
  card,
  onClick,
}: {
  card: JobRefMiniCard;
  onClick: () => void;
}) {
  const ringColor =
    card.role === 'first_frame'
      ? 'ring-[#8b5cf6]'
      : card.role === 'last_frame'
        ? 'ring-[#10b981]'
        : 'ring-white/85';

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title={card.title}
      className={`relative h-[22px] w-[22px] shrink-0 overflow-hidden rounded-[6px] shadow-sm transition hover:scale-110 ${
        card.src
          ? `bg-black/40 ring-[1.5px] ${ringColor}`
          : 'border border-dashed border-white/75 bg-black/45 text-white/70 backdrop-blur-xs'
      }`}
    >
      {card.src ? (
        <img src={card.src} alt={card.title} className="h-full w-full object-cover" />
      ) : (
        <span className="grid h-full w-full place-items-center text-[8.5px] font-bold leading-none">
          {card.shortTag}
        </span>
      )}
    </button>
  );
}
