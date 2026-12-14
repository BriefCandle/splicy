import type {
  CachedOutputSummary,
  ImageNormalizationPreset,
  ProviderJob,
  PruneCandidate,
  PrunePlan,
  StorageSettings,
} from './types';

export const DEFAULT_STORAGE_SETTINGS: StorageSettings = {
  imagePreset: 'balanced',
  imageMaxDimension: 1280,
  imageQualityPct: 86,
  maxTrayItems: 48,
  cacheLimitMb: 500,
  warnThresholdPct: 80,
  prunePolicy: 'ask',
  autoCacheNewOutputs: true,
  cacheRemoteOnPlay: true,
  includeHistoryJsonOnExport: true,
  syncRemoteHistory: true,
  remoteHistoryLimit: 25,
};

export interface ImageNormalizeOptions {
  maxDimension: number;
  quality: number;
  /** When true, re-encodes large PNGs/images even if already under maxDimension so local storage stays compact. */
  preferCompactReencode: boolean;
}

export const IMAGE_PRESET_SPECS: Record<
  Exclude<ImageNormalizationPreset, 'custom'>,
  { label: string; description: string; maxDimension: number; qualityPct: number }
> = {
  compact: {
    label: 'Compact',
    description: 'Max 1024px · 80% quality (~120 KB/ref)',
    maxDimension: 1024,
    qualityPct: 80,
  },
  balanced: {
    label: 'Balanced',
    description: 'Max 1280px · 86% quality (~220 KB/ref, ideal for 736p video)',
    maxDimension: 1280,
    qualityPct: 86,
  },
  high: {
    label: 'High',
    description: 'Max 1536px · 92% quality (preserves fine detail)',
    maxDimension: 1536,
    qualityPct: 92,
  },
};

export function clampImageMaxDimension(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_STORAGE_SETTINGS.imageMaxDimension;
  return Math.max(512, Math.min(2048, Math.round(raw / 64) * 64));
}

export function clampImageQualityPct(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_STORAGE_SETTINGS.imageQualityPct;
  return Math.max(55, Math.min(95, Math.round(raw)));
}

export function clampMaxTrayItems(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_STORAGE_SETTINGS.maxTrayItems;
  return Math.max(8, Math.min(200, Math.round(raw)));
}

export function clampCacheLimitMb(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_STORAGE_SETTINGS.cacheLimitMb;
  if (raw <= 0) return 0;
  return Math.max(50, Math.min(8192, Math.round(raw)));
}

export function clampWarnThresholdPct(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_STORAGE_SETTINGS.warnThresholdPct;
  return Math.max(50, Math.min(95, Math.round(raw)));
}

export function clampRemoteHistoryLimit(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_STORAGE_SETTINGS.remoteHistoryLimit;
  return Math.max(5, Math.min(60, Math.round(raw)));
}

export function hydrateStorageSettings(raw: Partial<StorageSettings> | undefined): StorageSettings {
  const preset: ImageNormalizationPreset =
    raw?.imagePreset === 'compact' ||
    raw?.imagePreset === 'balanced' ||
    raw?.imagePreset === 'high' ||
    raw?.imagePreset === 'custom'
      ? raw.imagePreset
      : DEFAULT_STORAGE_SETTINGS.imagePreset;

  return {
    imagePreset: preset,
    imageMaxDimension:
      typeof raw?.imageMaxDimension === 'number'
        ? clampImageMaxDimension(raw.imageMaxDimension)
        : DEFAULT_STORAGE_SETTINGS.imageMaxDimension,
    imageQualityPct:
      typeof raw?.imageQualityPct === 'number'
        ? clampImageQualityPct(raw.imageQualityPct)
        : DEFAULT_STORAGE_SETTINGS.imageQualityPct,
    maxTrayItems:
      typeof raw?.maxTrayItems === 'number'
        ? clampMaxTrayItems(raw.maxTrayItems)
        : DEFAULT_STORAGE_SETTINGS.maxTrayItems,
    cacheLimitMb:
      typeof raw?.cacheLimitMb === 'number'
        ? clampCacheLimitMb(raw.cacheLimitMb)
        : DEFAULT_STORAGE_SETTINGS.cacheLimitMb,
    warnThresholdPct:
      typeof raw?.warnThresholdPct === 'number'
        ? clampWarnThresholdPct(raw.warnThresholdPct)
        : DEFAULT_STORAGE_SETTINGS.warnThresholdPct,
    prunePolicy: raw?.prunePolicy === 'auto' ? 'auto' : 'ask',
    autoCacheNewOutputs:
      typeof raw?.autoCacheNewOutputs === 'boolean'
        ? raw.autoCacheNewOutputs
        : DEFAULT_STORAGE_SETTINGS.autoCacheNewOutputs,
    cacheRemoteOnPlay:
      typeof raw?.cacheRemoteOnPlay === 'boolean'
        ? raw.cacheRemoteOnPlay
        : DEFAULT_STORAGE_SETTINGS.cacheRemoteOnPlay,
    includeHistoryJsonOnExport:
      typeof raw?.includeHistoryJsonOnExport === 'boolean'
        ? raw.includeHistoryJsonOnExport
        : DEFAULT_STORAGE_SETTINGS.includeHistoryJsonOnExport,
    syncRemoteHistory:
      typeof raw?.syncRemoteHistory === 'boolean'
        ? raw.syncRemoteHistory
        : DEFAULT_STORAGE_SETTINGS.syncRemoteHistory,
    remoteHistoryLimit:
      typeof raw?.remoteHistoryLimit === 'number'
        ? clampRemoteHistoryLimit(raw.remoteHistoryLimit)
        : DEFAULT_STORAGE_SETTINGS.remoteHistoryLimit,
  };
}

export function resolveImageNormalizeOptions(storage: StorageSettings): ImageNormalizeOptions {
  if (storage.imagePreset === 'custom') {
    return {
      maxDimension: clampImageMaxDimension(storage.imageMaxDimension),
      quality: clampImageQualityPct(storage.imageQualityPct) / 100,
      preferCompactReencode: storage.imageQualityPct < 90,
    };
  }
  const spec = IMAGE_PRESET_SPECS[storage.imagePreset];
  return {
    maxDimension: spec.maxDimension,
    quality: spec.qualityPct / 100,
    preferCompactReencode: storage.imagePreset !== 'high',
  };
}

export function isJobServerExpired(job: ProviderJob | undefined, now = Date.now()): boolean {
  if (!job) return true;
  if (typeof job.expiresAt === 'number' && job.expiresAt > 0) {
    return job.expiresAt <= now;
  }
  // If there is no server download URL or dataUri left, treat server copy as unavailable
  return !job.outputUrl && !job.dataUri;
}

export function planCachePrune(params: {
  summaries: CachedOutputSummary[];
  jobsById: Map<string, ProviderJob>;
  limitMb: number;
  warnThresholdPct?: number;
  /** Target fill percentage after pruning so users aren't re-prompted on the next single video. */
  targetHeadroomPct?: number;
  now?: number;
}): PrunePlan {
  const {
    summaries,
    jobsById,
    limitMb,
    warnThresholdPct = DEFAULT_STORAGE_SETTINGS.warnThresholdPct,
    targetHeadroomPct = 80,
    now = Date.now(),
  } = params;

  const activeMedia = summaries.filter((s) => s.hasMedia && s.bytes > 0);
  const mediaCacheBytes = activeMedia.reduce((acc, s) => acc + s.bytes, 0);

  if (limitMb <= 0) {
    return {
      status: 'disabled',
      mediaCacheBytes,
      limitBytes: 0,
      usagePct: 0,
      overageBytes: 0,
      candidates: [],
      reclaimableBytes: 0,
      serverExpiredCount: 0,
      pinnedExceedsLimit: false,
    };
  }

  const limitBytes = limitMb * 1024 * 1024;
  const usagePct = limitBytes > 0 ? Math.round((mediaCacheBytes / limitBytes) * 100) : 0;
  const overageBytes = Math.max(0, mediaCacheBytes - limitBytes);
  const pinnedBytes = activeMedia
    .filter((s) => s.pinned)
    .reduce((acc, s) => acc + s.bytes, 0);
  const pinnedExceedsLimit = pinnedBytes >= limitBytes;

  if (mediaCacheBytes < (limitBytes * warnThresholdPct) / 100) {
    return {
      status: 'ok',
      mediaCacheBytes,
      limitBytes,
      usagePct,
      overageBytes: 0,
      candidates: [],
      reclaimableBytes: 0,
      serverExpiredCount: 0,
      pinnedExceedsLimit,
    };
  }

  // Sort unpinned entries oldest-accessed first (prefer freeing heavy videos before tiny images on ties)
  const unpinnedSorted = activeMedia
    .filter((s) => !s.pinned)
    .sort((a, b) => {
      if (a.lastAccessedAt !== b.lastAccessedAt) return a.lastAccessedAt - b.lastAccessedAt;
      return b.bytes - a.bytes;
    });

  const targetBytes = Math.min(limitBytes, Math.round((limitBytes * targetHeadroomPct) / 100));
  const bytesNeeded = Math.max(0, mediaCacheBytes - targetBytes);

  const candidates: PruneCandidate[] = [];
  let reclaimableBytes = 0;

  for (const item of unpinnedSorted) {
    const job = jobsById.get(item.jobId);
    candidates.push({
      jobId: item.jobId,
      modality: item.modality,
      bytes: item.bytes,
      mimeType: item.mimeType,
      prompt: job?.prompt || '',
      createdAt: job?.createdAt ?? item.cachedAt,
      lastAccessedAt: item.lastAccessedAt,
      serverExpired: isJobServerExpired(job, now),
    });
    reclaimableBytes += item.bytes;
    // When over limit, stop once we reach target headroom; when in warning state, suggest up to ~25% of cap
    if (overageBytes > 0 && reclaimableBytes >= bytesNeeded) break;
    if (overageBytes === 0 && reclaimableBytes >= Math.max(limitBytes * 0.25, 10 * 1024 * 1024)) {
      break;
    }
  }

  const serverExpiredCount = candidates.filter((c) => c.serverExpired).length;

  return {
    status: overageBytes > 0 ? 'over_limit' : 'warning',
    mediaCacheBytes,
    limitBytes,
    usagePct,
    overageBytes,
    candidates,
    reclaimableBytes,
    serverExpiredCount,
    pinnedExceedsLimit,
  };
}

export function selectCachedOutputsByAge(params: {
  summaries: CachedOutputSummary[];
  jobsById: Map<string, ProviderJob>;
  olderThanDays: number;
  includePinned?: boolean;
  modality?: 'video' | 'image' | 'all';
  now?: number;
}): PruneCandidate[] {
  const {
    summaries,
    jobsById,
    olderThanDays,
    includePinned = false,
    modality = 'all',
    now = Date.now(),
  } = params;

  const cutoff = olderThanDays > 0 ? now - olderThanDays * 86_400_000 : Number.POSITIVE_INFINITY;

  return summaries
    .filter((s) => {
      if (!s.hasMedia || s.bytes <= 0) return false;
      if (!includePinned && s.pinned) return false;
      if (modality !== 'all' && s.modality !== modality) return false;
      const refTime = jobsById.get(s.jobId)?.createdAt ?? s.cachedAt;
      return refTime <= cutoff;
    })
    .sort((a, b) => a.cachedAt - b.cachedAt)
    .map((s) => {
      const job = jobsById.get(s.jobId);
      return {
        jobId: s.jobId,
        modality: s.modality,
        bytes: s.bytes,
        mimeType: s.mimeType,
        prompt: job?.prompt || '',
        createdAt: job?.createdAt ?? s.cachedAt,
        lastAccessedAt: s.lastAccessedAt,
        serverExpired: isJobServerExpired(job, now),
      };
    });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function formatRemainingTtl(expiresAt: number | null | undefined, now = Date.now()): string | null {
  if (!expiresAt || expiresAt <= 0) return null;
  const diff = expiresAt - now;
  if (diff <= 0) return 'Expired';
  const mins = Math.ceil(diff / 60_000);
  if (mins < 60) return `${mins}m left`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h left`;
  const days = Math.floor(hours / 24);
  return `${days}d left`;
}
