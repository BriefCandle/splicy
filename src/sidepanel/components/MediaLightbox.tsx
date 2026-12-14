import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Download,
  GitBranch,
  ImagePlus,
  Info,
  Loader2,
  Pin,
  Trash2,
  X,
} from 'lucide-react';
import type { ProviderClient } from '../../lib/api';
import { formatBytes } from '../../lib/cache-policy';
import { getCachedOutputBlobs, touchCachedOutput } from '../../lib/db';
import type {
  CachedOutputSummary,
  MediaTrayItem,
  ProviderJob,
  StorageSettings,
} from '../../lib/types';

export type LightboxTarget =
  | { kind: 'tray'; item: MediaTrayItem }
  | { kind: 'job'; job: ProviderJob };

interface MediaLightboxProps {
  target: LightboxTarget | null;
  jobs: ProviderJob[];
  client: ProviderClient | null;
  cacheSummary?: CachedOutputSummary;
  storageSettings: StorageSettings;
  onClose: () => void;
  onTogglePinTrayItem: (id: string, nextPinned: boolean) => Promise<void>;
  onDeleteTrayItem: (id: string) => Promise<void>;
  onCacheMediaBlob: (job: ProviderJob, blob: Blob, pinned?: boolean) => Promise<void>;
  onTogglePinOutput: (jobId: string, pinned: boolean) => Promise<void>;
  onAddBlobToTray: (blob: Blob, label: string, sourceJobId?: string) => Promise<void>;
  onOpenJobDetails: (job: ProviderJob) => void;
  onOpenJobLightbox: (job: ProviderJob) => void;
}

export function MediaLightbox({
  target,
  jobs,
  client,
  cacheSummary,
  storageSettings,
  onClose,
  onTogglePinTrayItem,
  onDeleteTrayItem,
  onCacheMediaBlob,
  onTogglePinOutput,
  onAddBlobToTray,
  onOpenJobDetails,
  onOpenJobLightbox,
}: MediaLightboxProps) {
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mediaBlob, setMediaBlob] = useState<Blob | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showLineage, setShowLineage] = useState(false);

  const trayLineage = useMemo(() => {
    if (!target || target.kind !== 'tray') return { sourceJob: null as ProviderJob | null, usedIn: [] as ProviderJob[] };
    const sourceJob = target.item.sourceJobId
      ? jobs.find((j) => j.jobId === target.item.sourceJobId) ?? null
      : null;
    const usedIn = jobs.filter((j) =>
      j.inputRefs?.some((r) => r.trayItemId === target.item.id),
    );
    return { sourceJob, usedIn };
  }, [target, jobs]);

  useEffect(() => {
    setShowLineage(false);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  // Load full-res image/video blob cleanly & revoke URL on close/change
  useEffect(() => {
    if (!target) {
      setMediaUrl(null);
      setMediaBlob(null);
      setError(null);
      return;
    }

    if (target.kind === 'tray') {
      const url = URL.createObjectURL(target.item.blob);
      setMediaBlob(target.item.blob);
      setMediaUrl(url);
      setLoading(false);
      setError(null);
      return () => URL.revokeObjectURL(url);
    }

    const job = target.job;
    const controller = new AbortController();
    let createdUrl: string | null = null;
    setLoading(true);
    setError(null);
    setMediaUrl(null);
    setMediaBlob(null);

    void (async () => {
      try {
        const cached = await getCachedOutputBlobs(job.jobId).catch(() => null);
        if (controller.signal.aborted) return;
        if (cached?.blob) {
          createdUrl = URL.createObjectURL(cached.blob);
          setMediaBlob(cached.blob);
          setMediaUrl(createdUrl);
          void touchCachedOutput(job.jobId).catch(() => {});
          return;
        }
        const sourcePath = job.dataUri || job.outputUrl;
        if (!sourcePath || !client) {
          setError('Media expired on server and not cached locally.');
          return;
        }
        const blob = await client.fetchMediaBlob(sourcePath, controller.signal);
        if (controller.signal.aborted) return;
        createdUrl = URL.createObjectURL(blob);
        setMediaBlob(blob);
        setMediaUrl(createdUrl);

        if (
          storageSettings.cacheLimitMb > 0 &&
          (job.source === 'local' ? storageSettings.autoCacheNewOutputs : storageSettings.cacheRemoteOnPlay)
        ) {
          void onCacheMediaBlob(job, blob).catch(() => {});
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Unable to load media');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    return () => {
      controller.abort();
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [
    target,
    client,
    storageSettings.cacheLimitMb,
    storageSettings.autoCacheNewOutputs,
    storageSettings.cacheRemoteOnPlay,
    onCacheMediaBlob,
  ]);

  if (!target) return null;

  const handleDownload = () => {
    if (!mediaUrl) return;
    const a = document.createElement('a');
    a.href = mediaUrl;
    if (target.kind === 'tray') {
      const ext = target.item.mimeType.includes('png')
        ? 'png'
        : target.item.mimeType.includes('webp')
          ? 'webp'
          : 'jpg';
      a.download = `${target.item.label.replace(/[^a-zA-Z0-9._-]/g, '_') || target.item.id}.${ext}`;
    } else {
      const ext = target.job.modality === 'video' ? 'mp4' : 'png';
      a.download = `splicy-${target.job.jobId}.${ext}`;
    }
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const isPinned =
    target.kind === 'tray' ? Boolean(target.item.pinned) : Boolean(cacheSummary?.pinned);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#141214]/92 backdrop-blur-md"
      onClick={onClose}
    >
      {/* Top Floating Bar */}
      <div
        className="flex items-center justify-between gap-2 px-3 py-2.5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex-1 text-white/90">
          {target.kind === 'tray' ? (
            <div className="truncate text-xs font-medium">
              {target.item.label}
              <span className="ml-1.5 text-[11px] text-white/55">
                {target.item.width}×{target.item.height} · {formatBytes(target.item.bytes)}
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <span className="uppercase">{target.job.mode || target.job.modality}</span>
              {target.job.duration ? (
                <span className="text-white/60">· {target.job.duration}s</span>
              ) : null}
              {cacheSummary?.hasMedia && (
                <span className="rounded-full bg-white/15 px-2 py-0.5 text-[10px] text-white/85">
                  {formatBytes(cacheSummary.bytes)}
                </span>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/15 text-white transition hover:bg-white/25"
          aria-label="Close preview"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Full-Size Media Viewport */}
      <div
        className="flex min-h-0 flex-1 items-center justify-center p-3"
        onClick={(e) => e.stopPropagation()}
      >
        {loading && (
          <div className="flex flex-col items-center gap-2 text-xs text-white/75">
            <Loader2 className="h-6 w-6 animate-spin text-white" />
            <span>Loading full media…</span>
          </div>
        )}

        {error && (
          <div className="max-w-[260px] rounded-2xl bg-white/10 px-4 py-3 text-center text-xs text-amber-200">
            {error}
          </div>
        )}

        {!loading &&
          !error &&
          mediaUrl &&
          (target.kind === 'job' && target.job.modality === 'video' ? (
            <video
              src={mediaUrl}
              controls
              autoPlay
              loop
              playsInline
              className="max-h-full max-w-full rounded-2xl bg-black shadow-2xl"
            />
          ) : (
            <img
              src={mediaUrl}
              alt={target.kind === 'tray' ? target.item.label : target.job.prompt}
              className="max-h-full max-w-full rounded-2xl object-contain shadow-2xl"
            />
          ))}
      </div>

      {/* Optional Lineage Popover for Local Images */}
      {target.kind === 'tray' && showLineage && (
        <div
          className="mx-3 mb-2 max-h-[34vh] overflow-y-auto rounded-2xl border border-white/15 bg-[#1e1b20]/95 p-3 text-xs text-white shadow-xl backdrop-blur-md"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mb-2 flex items-center justify-between text-[11px] font-semibold text-white/80">
            <span className="inline-flex items-center gap-1.5">
              <GitBranch className="h-3.5 w-3.5 text-[#a78bfa]" />
              Lineage ({trayLineage.usedIn.length} generation{trayLineage.usedIn.length === 1 ? '' : 's'})
            </span>
            <span className="text-[10.5px] font-normal text-white/50">
              Added {new Date(target.item.addedAt).toLocaleDateString()}
            </span>
          </div>

          {trayLineage.sourceJob && (
            <button
              type="button"
              onClick={() => onOpenJobDetails(trayLineage.sourceJob!)}
              className="mb-2 flex w-full items-center justify-between gap-2 rounded-xl bg-[#6d4aff]/25 px-2.5 py-2 text-left text-[11px] text-white transition hover:bg-[#6d4aff]/35"
            >
              <span className="truncate">
                Generated from job #{trayLineage.sourceJob.jobId.slice(-6)}
              </span>
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
            </button>
          )}

          {trayLineage.usedIn.length === 0 ? (
            <div className="text-[11px] text-white/55">Not used in any generations yet.</div>
          ) : (
            <div className="flex flex-col gap-1">
              {trayLineage.usedIn.map((job) => (
                <button
                  key={job.jobId}
                  type="button"
                  onClick={() =>
                    job.status === 'completed' ? onOpenJobLightbox(job) : onOpenJobDetails(job)
                  }
                  className="flex items-center justify-between gap-2 rounded-xl bg-white/10 px-2.5 py-1.5 text-left text-[11px] text-white/90 transition hover:bg-white/20"
                >
                  <span className="truncate">
                    {job.modality === 'video' ? `${job.duration ?? 5}s Video` : 'Image'} ·{' '}
                    {job.prompt && job.prompt !== '[purged]'
                      ? job.prompt
                      : `#${job.jobId.slice(-6)}`}
                  </span>
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-white/70" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Bottom Floating Actions */}
      <div
        className="flex items-center justify-center gap-2 px-3 pb-4 pt-1"
        onClick={(e) => e.stopPropagation()}
      >
        {mediaUrl && (
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-2 text-xs font-semibold text-[#222120] shadow-md transition hover:bg-[#f0efed]"
          >
            <Download className="h-3.5 w-3.5" />
            Download
          </button>
        )}

        {target.kind === 'tray' ? (
          <>
            <button
              type="button"
              onClick={() => void onTogglePinTrayItem(target.item.id, !isPinned)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold transition ${
                isPinned
                  ? 'bg-amber-400 text-[#222120]'
                  : 'bg-white/15 text-white hover:bg-white/25'
              }`}
            >
              <Pin className="h-3.5 w-3.5" />
              {isPinned ? 'Pinned' : 'Pin'}
            </button>
            <button
              type="button"
              onClick={() => setShowLineage((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold transition ${
                showLineage
                  ? 'bg-[#6d4aff] text-white'
                  : 'bg-white/15 text-white hover:bg-white/25'
              }`}
              title="View image origin & generation lineage"
            >
              <GitBranch className="h-3.5 w-3.5" />
              <span>
                Lineage{trayLineage.usedIn.length > 0 ? ` (${trayLineage.usedIn.length})` : ''}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                void onDeleteTrayItem(target.item.id);
                onClose();
              }}
              className="grid h-9 w-9 place-items-center rounded-full bg-white/15 text-white transition hover:bg-red-500"
              title="Delete image"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </>
        ) : (
          <>
            {storageSettings.cacheLimitMb > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (cacheSummary?.hasMedia) {
                    void onTogglePinOutput(target.job.jobId, !isPinned);
                  } else if (mediaBlob) {
                    void onCacheMediaBlob(target.job, mediaBlob, true);
                  }
                }}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold transition ${
                  isPinned
                    ? 'bg-amber-400 text-[#222120]'
                    : 'bg-white/15 text-white hover:bg-white/25'
                }`}
              >
                <Pin className="h-3.5 w-3.5" />
                {isPinned ? 'Pinned' : 'Pin'}
              </button>
            )}
            {target.job.modality === 'image' && mediaBlob && (
              <button
                type="button"
                onClick={() => {
                  void onAddBlobToTray(
                    mediaBlob,
                    `Gen ${target.job.jobId.slice(-6)}`,
                    target.job.jobId,
                  );
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-2 text-xs font-semibold text-white transition hover:bg-white/25"
              >
                <ImagePlus className="h-3.5 w-3.5" />
                To Images
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const j = target.job;
                onClose();
                onOpenJobDetails(j);
              }}
              className="grid h-9 w-9 place-items-center rounded-full bg-white/15 text-white transition hover:bg-white/25"
              title="Details & Prompt"
            >
              <Info className="h-4 w-4" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
