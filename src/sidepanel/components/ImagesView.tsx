import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ClipboardPaste,
  Film,
  GitBranch,
  Image as ImageIcon,
  ImagePlus,
  Info,
  Loader2,
  Maximize2,
  Pin,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { formatBytes } from '../../lib/cache-policy';
import {
  allowSafeDropEffect,
  readDropPayloadSync,
  type DroppedMediaPayload,
} from '../../lib/image-prep';
import type { MediaTrayItem, ProviderJob } from '../../lib/types';

type ImageFilter = 'all' | 'pinned' | 'web' | 'upload' | 'generated';

function originLabelForItem(item: MediaTrayItem): string {
  switch (item.captureKind) {
    case 'context_fetch':
    case 'page_fetch':
      return 'Web image';
    case 'viewport_crop':
      return 'Viewport capture';
    case 'local_upload':
      return 'Local upload';
    case 'paste':
      return 'Clipboard paste';
    case 'generated':
      return 'AI generated';
    case 'agent':
      return 'Added by Agent';
    default:
      return 'Local image';
  }
}

interface ImagesViewProps {
  items: MediaTrayItem[];
  jobs: ProviderJob[];
  recentlyAddedIds?: Set<string>;
  onUploadFiles: (files: FileList | File[]) => Promise<void>;
  onDropMedia: (payload: DroppedMediaPayload) => Promise<void>;
  onPasteFromClipboard: () => Promise<void>;
  pasting?: boolean;
  onTogglePinItem: (id: string, nextPinned: boolean) => Promise<void>;
  onDeleteItem: (id: string) => Promise<void>;
  onClearUnpinned: () => Promise<void>;
  onOpenLightbox: (item: MediaTrayItem) => void;
  onOpenJobDetails: (job: ProviderJob) => void;
  onOpenJobLightbox: (job: ProviderJob) => void;
  onUseInStudio: (itemId: string) => void;
}

export function ImagesView({
  items,
  jobs,
  recentlyAddedIds,
  onUploadFiles,
  onDropMedia,
  onPasteFromClipboard,
  pasting = false,
  onTogglePinItem,
  onDeleteItem,
  onClearUnpinned,
  onOpenLightbox,
  onOpenJobDetails,
  onOpenJobLightbox,
  onUseInStudio,
}: ImagesViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const gridScrollRef = useRef<HTMLDivElement | null>(null);
  const [filter, setFilter] = useState<ImageFilter>('all');
  const [draggingOver, setDraggingOver] = useState(false);
  const [infoItem, setInfoItem] = useState<MediaTrayItem | null>(null);

  // Scroll smoothly to top when a new image arrives so the pop-in animation is visible
  useEffect(() => {
    if (!recentlyAddedIds || recentlyAddedIds.size === 0) return;
    if (gridScrollRef.current && gridScrollRef.current.scrollTop > 12) {
      gridScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [recentlyAddedIds]);

  const previewUrls = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) {
      map.set(item.id, URL.createObjectURL(item.blob));
    }
    return map;
  }, [items]);

  useEffect(() => {
    return () => {
      for (const u of previewUrls.values()) URL.revokeObjectURL(u);
    };
  }, [previewUrls]);

  const totalBytes = useMemo(
    () => items.reduce((sum, i) => sum + (i.bytes || i.blob.size || 0), 0),
    [items],
  );
  const unpinnedCount = useMemo(() => items.filter((i) => !i.pinned).length, [items]);

  // Lineage map: trayItemId -> History jobs that used this image as an input frame/reference
  const usedInJobsMap = useMemo(() => {
    const map = new Map<string, ProviderJob[]>();
    for (const job of jobs) {
      if (!job.inputRefs) continue;
      const seen = new Set<string>();
      for (const ref of job.inputRefs) {
        if (!ref.trayItemId || seen.has(ref.trayItemId)) continue;
        seen.add(ref.trayItemId);
        const list = map.get(ref.trayItemId) ?? [];
        list.push(job);
        map.set(ref.trayItemId, list);
      }
    }
    return map;
  }, [jobs]);

  const jobsById = useMemo(() => new Map(jobs.map((j) => [j.jobId, j])), [jobs]);

  const filtered = useMemo(() => {
    return items.filter((item) => {
      if (filter === 'pinned') return Boolean(item.pinned);
      if (filter === 'web') {
        return (
          item.captureKind === 'context_fetch' ||
          item.captureKind === 'page_fetch' ||
          item.captureKind === 'viewport_crop'
        );
      }
      if (filter === 'upload') {
        return item.captureKind === 'local_upload' || item.captureKind === 'paste';
      }
      if (filter === 'generated') return item.captureKind === 'generated';
      return true;
    });
  }, [items, filter]);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDraggingOver(false);
    const payload = readDropPayloadSync(e.dataTransfer);
    void onDropMedia(payload);
  };

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col bg-white"
      onDragOver={(e) => {
        e.preventDefault();
        allowSafeDropEffect(e.dataTransfer);
        if (!draggingOver) setDraggingOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDraggingOver(false);
        }
      }}
      onDrop={handleDrop}
    >
      {draggingOver && (
        <div className="pointer-events-none absolute inset-2 z-40 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[#6d4aff] bg-white/88 backdrop-blur-xs">
          <div className="grid h-11 w-11 place-items-center rounded-full bg-[#6d4aff]/12 text-[#6d4aff]">
            <ImagePlus className="h-5 w-5" />
          </div>
          <span className="text-xs font-semibold text-[#222120]">Drop image to add to Splicy</span>
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void onUploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Top Filter & Actions Strip */}
      <div className="shrink-0 space-y-2 px-3 pt-2.5 pb-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h2 className="text-[15px] font-semibold text-[#222120]">Images</h2>
            <span className="text-xs text-[#7c7277]">
              {items.length} · {formatBytes(totalBytes)}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={pasting}
              onClick={() => void onPasteFromClipboard()}
              className="grid h-8 w-8 place-items-center rounded-full bg-[#f0efed] text-[#222120] transition hover:bg-[#e6e2dd] disabled:opacity-50"
              title="Paste image from clipboard (⌘/Ctrl+V)"
              aria-label="Paste image from clipboard"
            >
              {pasting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ClipboardPaste className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#222120] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3a3336]"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload
            </button>
            {unpinnedCount > 0 && (
              <button
                type="button"
                onClick={() => void onClearUnpinned()}
                className="grid h-8 w-8 place-items-center rounded-full bg-[#f0efed] text-[#665f62] hover:bg-red-50 hover:text-red-600"
                title="Clear unpinned images"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'pinned', label: 'Pinned' },
              { id: 'web', label: 'Web' },
              { id: 'upload', label: 'Uploads' },
              { id: 'generated', label: 'Generated' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`shrink-0 rounded-full px-3 py-1 text-xs font-semibold transition ${
                filter === f.id
                  ? 'bg-[#222120] text-white'
                  : 'bg-[#f0efed] text-[#5c5558] hover:bg-[#e6e2dd] hover:text-[#222120]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable 3+ Col Image Grid */}
      <div
        ref={gridScrollRef}
        className={`min-h-0 flex-1 overflow-y-auto px-3 pb-3 ${draggingOver ? 'bg-[#6d4aff]/5' : ''}`}
      >
        {filtered.length === 0 ? (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="mt-2 flex min-h-[200px] w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[#dcd6d1] bg-[#faf9f7] px-4 py-8 text-center transition hover:border-[#222120]/40"
          >
            <ImagePlus className="h-6 w-6 text-[#8c8488]" />
            <div className="text-xs font-semibold text-[#222120]">
              {filter === 'all' ? 'No local images yet' : `No ${filter} images`}
            </div>
            <div className="text-[11px] text-[#7c7277]">
              Right-click any image on the web, paste with ⌘/Ctrl+V, or click to upload.
            </div>
          </button>
        ) : (
          <div
            className="grid gap-1.5"
            style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))' }}
          >
            {filtered.map((item) => {
              const url = previewUrls.get(item.id);
              const isPinned = Boolean(item.pinned);
              const isJustAdded = Boolean(recentlyAddedIds?.has(item.id));

              return (
                <div
                  key={item.id}
                  className={`group relative aspect-square overflow-hidden rounded-xl bg-[#f0efed] transition-shadow duration-300 ${
                    isJustAdded
                      ? 'splicy-tile-added ring-2 ring-[#6d4aff]/75 ring-offset-1'
                      : ''
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onOpenLightbox(item)}
                    className="block h-full w-full border-0 bg-transparent p-0"
                    title={`${item.label} (${item.width}×${item.height} · ${formatBytes(item.bytes)})`}
                  >
                    {url && (
                      <img
                        src={url}
                        alt={item.label}
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                        draggable={false}
                      />
                    )}
                  </button>

                  {/* Top-left Pin (same position as Studio) */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void onTogglePinItem(item.id, !isPinned);
                    }}
                    className={`absolute top-1.5 left-1.5 grid h-6 w-6 place-items-center rounded-full backdrop-blur-xs transition ${
                      isPinned
                        ? 'bg-amber-400 text-[#222120] opacity-100 shadow-xs'
                        : 'bg-white/90 text-[#222120] opacity-0 shadow-xs hover:bg-white group-hover:opacity-100'
                    }`}
                    title={isPinned ? 'Unpin' : 'Pin image'}
                  >
                    <Pin className="h-3.5 w-3.5" />
                  </button>

                  {/* Top-right Delete + Expand (identical position to Studio & History!) */}
                  <div className="absolute top-1.5 right-1.5 flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onDeleteItem(item.id);
                      }}
                      className="grid h-6 w-6 place-items-center rounded-full bg-white/90 text-[#222120] shadow-xs backdrop-blur-xs transition hover:bg-red-500 hover:text-white"
                      title="Delete image"
                      aria-label="Delete image"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenLightbox(item);
                      }}
                      className="grid h-6 w-6 place-items-center rounded-full bg-white/90 text-[#222120] shadow-xs backdrop-blur-xs transition hover:bg-white"
                      title="Expand full size"
                      aria-label="Expand full size"
                    >
                      <Maximize2 className="h-3 w-3" />
                    </button>
                  </div>

                  {/* Bottom-left subtle lineage badge at rest (shows how many generations used this pic) */}
                  {(usedInJobsMap.get(item.id)?.length ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInfoItem(item);
                      }}
                      className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-0.5 rounded-md bg-black/65 px-1.5 py-0.5 text-[9.5px] font-semibold text-white backdrop-blur-xs transition group-hover:opacity-0"
                      title="View generation lineage"
                    >
                      <GitBranch className="h-2.5 w-2.5" />
                      <span>{usedInJobsMap.get(item.id)?.length}</span>
                    </button>
                  )}

                  {/* Bottom bar on hover: Use in Studio + Info/Lineage */}
                  <div className="absolute inset-x-1 bottom-1 flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUseInStudio(item.id);
                      }}
                      className="flex min-w-0 flex-1 items-center justify-center gap-1 rounded-lg bg-[#141214]/84 py-1 text-[10.5px] font-semibold text-white backdrop-blur-xs transition hover:bg-[#141214]"
                      title="Send to Studio"
                    >
                      <ArrowUpRight className="h-3 w-3 shrink-0" />
                      <span>Use</span>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInfoItem(item);
                      }}
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-[#141214]/84 text-white backdrop-blur-xs transition hover:bg-[#141214]"
                      title="Image info & lineage"
                      aria-label="Image info & lineage"
                    >
                      <Info className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Image Info & Generation Lineage Sheet */}
      {infoItem && (
        <ImageInfoSheet
          item={infoItem}
          thumbUrl={previewUrls.get(infoItem.id)}
          sourceJob={infoItem.sourceJobId ? jobsById.get(infoItem.sourceJobId) ?? null : null}
          usedInJobs={usedInJobsMap.get(infoItem.id) ?? []}
          onClose={() => setInfoItem(null)}
          onUseInStudio={() => {
            const id = infoItem.id;
            setInfoItem(null);
            onUseInStudio(id);
          }}
          onOpenJobLightbox={(job) => {
            setInfoItem(null);
            onOpenJobLightbox(job);
          }}
          onOpenJobDetails={(job) => {
            setInfoItem(null);
            onOpenJobDetails(job);
          }}
        />
      )}
    </div>
  );
}

function ImageInfoSheet({
  item,
  thumbUrl,
  sourceJob,
  usedInJobs,
  onClose,
  onUseInStudio,
  onOpenJobLightbox,
  onOpenJobDetails,
}: {
  item: MediaTrayItem;
  thumbUrl?: string;
  sourceJob: ProviderJob | null;
  usedInJobs: ProviderJob[];
  onClose: () => void;
  onUseInStudio: () => void;
  onOpenJobLightbox: (job: ProviderJob) => void;
  onOpenJobDetails: (job: ProviderJob) => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#141214]/45 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[80vh] w-full max-w-[440px] flex-col rounded-t-[24px] bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-[#ece8e3] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            {thumbUrl && (
              <img
                src={thumbUrl}
                alt={item.label}
                className="h-9 w-9 shrink-0 rounded-lg object-cover ring-1 ring-black/10"
              />
            )}
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold text-[#222120]">{item.label}</div>
              <div className="text-[11px] text-[#7c7277]">
                {item.width}×{item.height} · {formatBytes(item.bytes)} · {originLabelForItem(item)}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-[#665f62] hover:bg-[#f0efed]"
            aria-label="Close image info"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3.5 text-xs">
          {/* Origin / Upstream Lineage */}
          <div className="rounded-2xl border border-[#ece8e3] bg-[#faf9f7] p-3">
            <div className="mb-1 text-[10.5px] font-bold uppercase tracking-wider text-[#8c8488]">
              Origin
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[#222120]">{originLabelForItem(item)}</span>
              <span className="text-[11px] text-[#7c7277]">
                {new Date(item.addedAt).toLocaleString()}
              </span>
            </div>
            {sourceJob && (
              <button
                type="button"
                onClick={() => onOpenJobDetails(sourceJob)}
                className="mt-2 flex w-full items-center justify-between gap-2 rounded-xl border border-[#e6e2dd] bg-white px-2.5 py-2 text-left transition hover:border-[#6d4aff]/40"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-[#5a39e8]">
                    Created by generation #{sourceJob.jobId.slice(-6)}
                  </div>
                  <div className="truncate text-[11px] text-[#665f62]">
                    {sourceJob.prompt || 'View generation details'}
                  </div>
                </div>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#5a39e8]" />
              </button>
            )}
          </div>

          {/* Downstream Lineage (Used In) */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#8c8488]">
                Used in generations ({usedInJobs.length})
              </span>
            </div>

            {usedInJobs.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#dcd6d1] bg-[#faf9f7] px-3 py-4 text-center text-[11.5px] text-[#7c7277]">
                Not used in any generations yet.
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {usedInJobs.map((job) => {
                  const role = job.inputRefs?.find((r) => r.trayItemId === item.id)?.role;
                  const roleText =
                    role === 'first_frame'
                      ? '1st Frame'
                      : role === 'last_frame'
                        ? 'Last Frame'
                        : 'Ref';
                  return (
                    <button
                      key={job.jobId}
                      type="button"
                      onClick={() =>
                        job.status === 'completed'
                          ? onOpenJobLightbox(job)
                          : onOpenJobDetails(job)
                      }
                      className="flex items-center justify-between gap-2.5 rounded-xl border border-[#ece8e3] bg-white px-3 py-2 text-left transition hover:border-[#222120]/25 hover:bg-[#faf9f7]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#f0efed] text-[#4a4447]">
                          {job.modality === 'video' ? (
                            <Film className="h-3.5 w-3.5" />
                          ) : (
                            <ImageIcon className="h-3.5 w-3.5" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-[#f4f1ff] px-1.5 py-0.5 text-[9.5px] font-semibold text-[#5a39e8]">
                              {roleText}
                            </span>
                            <span className="text-[11px] font-semibold text-[#222120]">
                              {job.modality === 'video' ? `${job.duration ?? 5}s Video` : 'Image'}
                            </span>
                            <span className="text-[10px] capitalize text-[#8c8488]">
                              · {job.status}
                            </span>
                          </div>
                          <div className="truncate text-[11px] text-[#665f62]">
                            {job.prompt && job.prompt !== '[purged]'
                              ? job.prompt
                              : `Job #${job.jobId.slice(-6)}`}
                          </div>
                        </div>
                      </div>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#8c8488]" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="border-t border-[#ece8e3] px-4 py-3">
          <button
            type="button"
            onClick={onUseInStudio}
            className="flex w-full items-center justify-center gap-1.5 rounded-full bg-[#222120] py-2.5 text-xs font-semibold text-white transition hover:bg-[#3a3336]"
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
            Use in Studio
          </button>
        </div>
      </div>
    </div>
  );
}
