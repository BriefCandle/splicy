import { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  FolderDown,
  HardDrive,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import { formatBytes } from '../../lib/cache-policy';
import { supportsDirectoryExport } from '../../lib/exporter';
import type { PrunePlan } from '../../lib/types';

export interface ExportProgressState {
  active: boolean;
  completed: number;
  total: number;
  label: string;
}

interface StorageAlertBannerProps {
  plan: PrunePlan;
  exportProgress: ExportProgressState | null;
  onExportAndPrune: (mode: 'folder' | 'zip', jobIds: string[]) => Promise<void>;
  onPruneOnly: (jobIds: string[]) => Promise<void>;
  onOpenStorageSettings: () => void;
  onDismiss?: () => void;
}

export function StorageAlertBanner({
  plan,
  exportProgress,
  onExportAndPrune,
  onPruneOnly,
  onOpenStorageSettings,
  onDismiss,
}: StorageAlertBannerProps) {
  const [confirmPruneOnly, setConfirmPruneOnly] = useState(false);

  if (plan.status !== 'warning' && plan.status !== 'over_limit') {
    return null;
  }

  const isOver = plan.status === 'over_limit';
  const busy = Boolean(exportProgress?.active);
  const candidateIds = plan.candidates.map((c) => c.jobId);
  const hasCandidates = candidateIds.length > 0;
  const videoCount = plan.candidates.filter((c) => c.modality === 'video').length;
  const imageCount = plan.candidates.length - videoCount;
  const canUseFolder = supportsDirectoryExport();

  const itemSummary = [
    videoCount > 0 ? `${videoCount} video${videoCount === 1 ? '' : 's'}` : '',
    imageCount > 0 ? `${imageCount} image${imageCount === 1 ? '' : 's'}` : '',
  ]
    .filter(Boolean)
    .join(' & ');

  return (
    <section
      className={`rounded-2xl border p-3 text-xs shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${
        isOver
          ? 'border-amber-300 bg-amber-50/90 text-amber-950'
          : 'border-slate-200 bg-white text-slate-800'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <div
            className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
              isOver ? 'bg-amber-100 text-amber-700' : 'bg-amber-50 text-amber-600'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="font-semibold leading-snug text-slate-900">
              {isOver
                ? `Cache limit reached (${formatBytes(plan.mediaCacheBytes)} / ${formatBytes(plan.limitBytes)})`
                : `Cache at ${plan.usagePct}% (${formatBytes(plan.mediaCacheBytes)} / ${formatBytes(plan.limitBytes)})`}
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600">
              {plan.pinnedExceedsLimit && !hasCandidates ? (
                'All cached media is pinned. Raise your cache limit or unpin older items in Storage settings.'
              ) : hasCandidates ? (
                <>
                  Suggested cleanup: <strong className="text-slate-800">{itemSummary}</strong> (
                  {formatBytes(plan.reclaimableBytes)}) — oldest unpinned items.
                  {plan.serverExpiredCount > 0 && (
                    <span className="mt-0.5 block font-medium text-amber-800">
                      {plan.serverExpiredCount} of {plan.candidates.length} already expired on the
                      server — save to disk first to keep permanently.
                    </span>
                  )}
                </>
              ) : (
                'Export older videos to disk or raise your cache limit in Storage settings.'
              )}
            </p>
          </div>
        </div>

        {onDismiss && !isOver && (
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            title="Dismiss notice for now"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {busy && exportProgress && (
        <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-2 text-[11px] font-medium text-indigo-700">
          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
          <span className="truncate">
            {exportProgress.label || `Saving ${exportProgress.completed} / ${exportProgress.total}…`}
          </span>
        </div>
      )}

      {!busy && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {hasCandidates && canUseFolder && (
            <button
              type="button"
              onClick={() => void onExportAndPrune('folder', candidateIds)}
              className="inline-flex items-center gap-1 rounded-full bg-[#222120] px-3 py-1.5 text-[11px] font-semibold text-white shadow-2xs hover:bg-[#3a3336]"
              title="Save suggested files to a local folder, then free cache space"
            >
              <FolderDown className="h-3 w-3" />
              Save to Folder &amp; Prune
            </button>
          )}

          {hasCandidates && (
            <button
              type="button"
              onClick={() => void onExportAndPrune('zip', candidateIds)}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-semibold ${
                canUseFolder
                  ? 'border border-[#dcd6d1] bg-white text-[#222120] hover:bg-[#f5f3f0]'
                  : 'bg-[#222120] text-white shadow-2xs hover:bg-[#3a3336]'
              }`}
              title="Download a single .zip archive first, then free cache space"
            >
              <Archive className="h-3 w-3" />
              Download .zip &amp; Prune
            </button>
          )}

          {hasCandidates && !confirmPruneOnly && (
            <button
              type="button"
              onClick={() => setConfirmPruneOnly(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
            >
              <Trash2 className="h-3 w-3" />
              Prune Only
            </button>
          )}

          {hasCandidates && confirmPruneOnly && (
            <div className="flex w-full flex-col gap-2 rounded-xl border border-red-200 bg-red-50 p-2.5 text-[11px] text-red-800">
              <span>
                Remove {itemSummary} ({formatBytes(plan.reclaimableBytes)}) from local cache without
                downloading? Prompt, seed &amp; poster thumbnail stay in history.
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmPruneOnly(false);
                    void onPruneOnly(candidateIds);
                  }}
                  className="rounded-lg bg-red-600 px-2.5 py-1 font-semibold text-white hover:bg-red-700"
                >
                  Confirm Prune
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmPruneOnly(false)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={onOpenStorageSettings}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900"
          >
            <HardDrive className="h-3 w-3" />
            Storage
          </button>
        </div>
      )}
    </section>
  );
}
