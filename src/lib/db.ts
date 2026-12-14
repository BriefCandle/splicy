import type {
  CachedOutputBlobRecord,
  CachedOutputSummary,
  MediaTrayItem,
  Modality,
  ProviderJob,
  StorageUsageStats,
} from './types';

const DB_NAME = 'splicy-media-db';
const DB_VERSION = 2;
const STORE_TRAY = 'tray_items';
const STORE_JOBS = 'job_records';
const STORE_MEDIA_BLOBS = 'media_cache';
const STORE_MEDIA_META = 'media_cache_meta';
const DEFAULT_MAX_UNPINNED_TRAY = 48;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_TRAY)) {
        const store = db.createObjectStore(STORE_TRAY, { keyPath: 'id' });
        store.createIndex('addedAt', 'addedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_JOBS)) {
        const store = db.createObjectStore(STORE_JOBS, { keyPath: 'jobId' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_MEDIA_BLOBS)) {
        db.createObjectStore(STORE_MEDIA_BLOBS, { keyPath: 'jobId' });
      }
      if (!db.objectStoreNames.contains(STORE_MEDIA_META)) {
        const store = db.createObjectStore(STORE_MEDIA_META, { keyPath: 'jobId' });
        store.createIndex('lastAccessedAt', 'lastAccessedAt', { unique: false });
        store.createIndex('cachedAt', 'cachedAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open local media database'));
  });
}

// ============================================================================
// 1. Reference Media Tray (`tray_items`)
// ============================================================================

export async function listTrayItems(): Promise<MediaTrayItem[]> {
  const db = await openDb();
  try {
    const items = await new Promise<MediaTrayItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE_TRAY, 'readonly');
      const req = tx.objectStore(STORE_TRAY).getAll();
      req.onsuccess = () => resolve((req.result as MediaTrayItem[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Failed to read media tray'));
    });
    // Pinned items float gently to the front, then newest first
    return items.sort((a, b) => {
      const ap = a.pinned ? 1 : 0;
      const bp = b.pinned ? 1 : 0;
      if (ap !== bp) return bp - ap;
      return b.addedAt - a.addedAt;
    });
  } finally {
    db.close();
  }
}

export async function getTrayItem(id: string): Promise<MediaTrayItem | null> {
  const db = await openDb();
  try {
    return await new Promise<MediaTrayItem | null>((resolve, reject) => {
      const tx = db.transaction(STORE_TRAY, 'readonly');
      const req = tx.objectStore(STORE_TRAY).get(id);
      req.onsuccess = () => resolve((req.result as MediaTrayItem | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('Failed to read tray item'));
    });
  } finally {
    db.close();
  }
}

export async function saveTrayItem(
  item: MediaTrayItem,
  maxUnpinned = DEFAULT_MAX_UNPINNED_TRAY,
): Promise<MediaTrayItem> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_TRAY, 'readwrite');
      tx.objectStore(STORE_TRAY).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save tray item'));
    });

    // Keep unpinned tray items bounded while NEVER auto-evicting pinned items
    const cap = Math.max(8, Math.round(maxUnpinned));
    const all = await new Promise<MediaTrayItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE_TRAY, 'readonly');
      const req = tx.objectStore(STORE_TRAY).getAll();
      req.onsuccess = () => resolve((req.result as MediaTrayItem[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Failed to scan tray'));
    });

    const unpinned = all
      .filter((it) => !it.pinned)
      .sort((a, b) => b.addedAt - a.addedAt);
    if (unpinned.length > cap) {
      const stale = unpinned.slice(cap);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_TRAY, 'readwrite');
        const store = tx.objectStore(STORE_TRAY);
        for (const old of stale) {
          store.delete(old.id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to prune tray'));
      });
    }

    return item;
  } finally {
    db.close();
  }
}

export async function setTrayItemPinned(id: string, pinned: boolean): Promise<MediaTrayItem | null> {
  const db = await openDb();
  try {
    const existing = await new Promise<MediaTrayItem | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_TRAY, 'readonly');
      const req = tx.objectStore(STORE_TRAY).get(id);
      req.onsuccess = () => resolve(req.result as MediaTrayItem | undefined);
      req.onerror = () => reject(req.error ?? new Error('Failed to read tray item'));
    });
    if (!existing) return null;
    const updated: MediaTrayItem = { ...existing, pinned };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_TRAY, 'readwrite');
      tx.objectStore(STORE_TRAY).put(updated);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to update tray item pin'));
    });
    return updated;
  } finally {
    db.close();
  }
}

export async function deleteTrayItem(id: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_TRAY, 'readwrite');
      tx.objectStore(STORE_TRAY).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to remove tray item'));
    });
  } finally {
    db.close();
  }
}

export async function clearTrayItems(
  options: { keepPinned?: boolean; keepIds?: Set<string> } = {},
): Promise<number> {
  const db = await openDb();
  try {
    const all = await new Promise<MediaTrayItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE_TRAY, 'readonly');
      const req = tx.objectStore(STORE_TRAY).getAll();
      req.onsuccess = () => resolve((req.result as MediaTrayItem[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Failed to read tray items'));
    });

    const toDelete = all.filter((item) => {
      if (options.keepPinned && item.pinned) return false;
      if (options.keepIds?.has(item.id)) return false;
      return true;
    });
    if (toDelete.length === 0) return 0;

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_TRAY, 'readwrite');
      const store = tx.objectStore(STORE_TRAY);
      for (const item of toDelete) {
        store.delete(item.id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear tray'));
    });
    return toDelete.length;
  } finally {
    db.close();
  }
}

// ============================================================================
// 2. Local Job Records (`job_records`) — Lightweight unlimited local history
// ============================================================================

export async function listJobRecords(): Promise<ProviderJob[]> {
  const db = await openDb();
  try {
    const items = await new Promise<ProviderJob[]>((resolve, reject) => {
      const tx = db.transaction(STORE_JOBS, 'readonly');
      const req = tx.objectStore(STORE_JOBS).getAll();
      req.onsuccess = () => resolve((req.result as ProviderJob[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Failed to read local job records'));
    });
    return items.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  } finally {
    db.close();
  }
}

export async function saveJobRecord(job: ProviderJob): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_JOBS, 'readwrite');
      tx.objectStore(STORE_JOBS).put(job);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save job record'));
    });
  } finally {
    db.close();
  }
}

export async function saveJobRecordsBatch(jobs: ProviderJob[]): Promise<void> {
  if (jobs.length === 0) return;
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_JOBS, 'readwrite');
      const store = tx.objectStore(STORE_JOBS);
      for (const job of jobs) {
        store.put(job);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save job records'));
    });
  } finally {
    db.close();
  }
}

export async function deleteJobRecord(jobId: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_JOBS, 'readwrite');
      tx.objectStore(STORE_JOBS).delete(jobId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete job record'));
    });
  } finally {
    db.close();
  }
}

export async function clearJobRecords(): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_JOBS, 'readwrite');
      tx.objectStore(STORE_JOBS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear job records'));
    });
  } finally {
    db.close();
  }
}

// ============================================================================
// 3. Cached Output Media (`media_cache` + lightweight `media_cache_meta`)
// ============================================================================

export async function listCachedOutputSummaries(): Promise<CachedOutputSummary[]> {
  const db = await openDb();
  try {
    return await new Promise<CachedOutputSummary[]>((resolve, reject) => {
      const tx = db.transaction(STORE_MEDIA_META, 'readonly');
      const req = tx.objectStore(STORE_MEDIA_META).getAll();
      req.onsuccess = () => resolve((req.result as CachedOutputSummary[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Failed to read media cache index'));
    });
  } finally {
    db.close();
  }
}

export async function getCachedOutputBlobs(jobId: string): Promise<CachedOutputBlobRecord | null> {
  const db = await openDb();
  try {
    return await new Promise<CachedOutputBlobRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_MEDIA_BLOBS, 'readonly');
      const req = tx.objectStore(STORE_MEDIA_BLOBS).get(jobId);
      req.onsuccess = () => resolve((req.result as CachedOutputBlobRecord | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('Failed to read cached media'));
    });
  } finally {
    db.close();
  }
}

export async function saveCachedMediaBlob(params: {
  jobId: string;
  modality: Modality;
  blob: Blob;
  posterBlob?: Blob | null;
  pinned?: boolean;
  now?: number;
}): Promise<CachedOutputSummary> {
  const now = params.now ?? Date.now();
  const db = await openDb();
  try {
    return await new Promise<CachedOutputSummary>((resolve, reject) => {
      const tx = db.transaction([STORE_MEDIA_BLOBS, STORE_MEDIA_META], 'readwrite');
      const blobStore = tx.objectStore(STORE_MEDIA_BLOBS);
      const metaStore = tx.objectStore(STORE_MEDIA_META);

      const getBlobReq = blobStore.get(params.jobId);
      const getMetaReq = metaStore.get(params.jobId);

      let existingBlobRec: CachedOutputBlobRecord | undefined;
      let existingMeta: CachedOutputSummary | undefined;
      let readyCount = 0;

      const tryCommit = () => {
        readyCount += 1;
        if (readyCount < 2) return;

        const nextPoster = params.posterBlob !== undefined ? params.posterBlob : existingBlobRec?.posterBlob ?? null;
        const nextBlobRec: CachedOutputBlobRecord = {
          jobId: params.jobId,
          blob: params.blob,
          posterBlob: nextPoster,
        };
        const mimeType =
          params.blob.type ||
          existingMeta?.mimeType ||
          (params.modality === 'video' ? 'video/mp4' : 'image/png');

        const nextMeta: CachedOutputSummary = {
          jobId: params.jobId,
          modality: params.modality,
          hasMedia: true,
          hasPoster: Boolean(nextPoster),
          mimeType,
          bytes: params.blob.size,
          posterBytes: nextPoster ? nextPoster.size : 0,
          cachedAt: existingMeta?.cachedAt ?? now,
          lastAccessedAt: now,
          pinned: params.pinned ?? existingMeta?.pinned ?? false,
        };

        blobStore.put(nextBlobRec);
        metaStore.put(nextMeta);
        tx.oncomplete = () => resolve(nextMeta);
      };

      getBlobReq.onsuccess = () => {
        existingBlobRec = getBlobReq.result as CachedOutputBlobRecord | undefined;
        tryCommit();
      };
      getMetaReq.onsuccess = () => {
        existingMeta = getMetaReq.result as CachedOutputSummary | undefined;
        tryCommit();
      };
      tx.onerror = () => reject(tx.error ?? new Error('Failed to cache output media'));
    });
  } finally {
    db.close();
  }
}

export async function saveCachedPosterBlob(params: {
  jobId: string;
  modality: Modality;
  posterBlob: Blob;
  now?: number;
}): Promise<CachedOutputSummary> {
  const now = params.now ?? Date.now();
  const db = await openDb();
  try {
    return await new Promise<CachedOutputSummary>((resolve, reject) => {
      const tx = db.transaction([STORE_MEDIA_BLOBS, STORE_MEDIA_META], 'readwrite');
      const blobStore = tx.objectStore(STORE_MEDIA_BLOBS);
      const metaStore = tx.objectStore(STORE_MEDIA_META);

      const getBlobReq = blobStore.get(params.jobId);
      const getMetaReq = metaStore.get(params.jobId);

      let existingBlobRec: CachedOutputBlobRecord | undefined;
      let existingMeta: CachedOutputSummary | undefined;
      let readyCount = 0;

      const tryCommit = () => {
        readyCount += 1;
        if (readyCount < 2) return;

        const existingMedia = existingBlobRec?.blob ?? null;
        const nextBlobRec: CachedOutputBlobRecord = {
          jobId: params.jobId,
          blob: existingMedia,
          posterBlob: params.posterBlob,
        };
        const nextMeta: CachedOutputSummary = {
          jobId: params.jobId,
          modality: params.modality,
          hasMedia: Boolean(existingMedia),
          hasPoster: true,
          mimeType:
            existingMeta?.mimeType ||
            existingMedia?.type ||
            (params.modality === 'video' ? 'video/mp4' : 'image/png'),
          bytes: existingMedia ? existingMedia.size : 0,
          posterBytes: params.posterBlob.size,
          cachedAt: existingMeta?.cachedAt ?? now,
          lastAccessedAt: existingMeta?.lastAccessedAt ?? now,
          pinned: existingMeta?.pinned ?? false,
        };

        blobStore.put(nextBlobRec);
        metaStore.put(nextMeta);
        tx.oncomplete = () => resolve(nextMeta);
      };

      getBlobReq.onsuccess = () => {
        existingBlobRec = getBlobReq.result as CachedOutputBlobRecord | undefined;
        tryCommit();
      };
      getMetaReq.onsuccess = () => {
        existingMeta = getMetaReq.result as CachedOutputSummary | undefined;
        tryCommit();
      };
      tx.onerror = () => reject(tx.error ?? new Error('Failed to cache poster'));
    });
  } finally {
    db.close();
  }
}

export async function touchCachedOutput(jobId: string, now = Date.now()): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_MEDIA_META, 'readwrite');
      const store = tx.objectStore(STORE_MEDIA_META);
      const req = store.get(jobId);
      req.onsuccess = () => {
        const meta = req.result as CachedOutputSummary | undefined;
        if (meta) {
          store.put({ ...meta, lastAccessedAt: now });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to update media access time'));
    });
  } finally {
    db.close();
  }
}

export async function setCachedOutputPinned(
  jobId: string,
  pinned: boolean,
): Promise<CachedOutputSummary | null> {
  const db = await openDb();
  try {
    let result: CachedOutputSummary | null = null;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_MEDIA_META, 'readwrite');
      const store = tx.objectStore(STORE_MEDIA_META);
      const req = store.get(jobId);
      req.onsuccess = () => {
        const meta = req.result as CachedOutputSummary | undefined;
        if (meta) {
          result = { ...meta, pinned };
          store.put(result);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to toggle cached media pin'));
    });
    return result;
  } finally {
    db.close();
  }
}

/**
 * Removes heavy media blobs for the specified jobIds while preserving lightweight poster thumbnails
 * (and leaving job_records completely intact so prompt/seed/mode history survives pruning).
 */
export async function pruneCachedMediaBlobs(
  jobIds: string[],
): Promise<{ prunedCount: number; freedBytes: number }> {
  const uniqueIds = Array.from(new Set(jobIds));
  if (uniqueIds.length === 0) return { prunedCount: 0, freedBytes: 0 };

  const db = await openDb();
  try {
    let prunedCount = 0;
    let freedBytes = 0;

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_MEDIA_BLOBS, STORE_MEDIA_META], 'readwrite');
      const blobStore = tx.objectStore(STORE_MEDIA_BLOBS);
      const metaStore = tx.objectStore(STORE_MEDIA_META);

      for (const jobId of uniqueIds) {
        const blobReq = blobStore.get(jobId);
        const metaReq = metaStore.get(jobId);
        let blobRec: CachedOutputBlobRecord | undefined;
        let metaRec: CachedOutputSummary | undefined;
        let loaded = 0;

        const handleOne = () => {
          loaded += 1;
          if (loaded < 2) return;
          if (!metaRec && !blobRec) return;

          const bytesBefore = metaRec?.bytes ?? blobRec?.blob?.size ?? 0;
          if (metaRec?.hasMedia || blobRec?.blob) {
            prunedCount += 1;
            freedBytes += bytesBefore;
          }

          const poster = blobRec?.posterBlob ?? null;
          if (poster) {
            blobStore.put({ jobId, blob: null, posterBlob: poster });
            if (metaRec) {
              metaStore.put({
                ...metaRec,
                hasMedia: false,
                bytes: 0,
                hasPoster: true,
                posterBytes: poster.size,
              });
            }
          } else {
            blobStore.delete(jobId);
            metaStore.delete(jobId);
          }
        };

        blobReq.onsuccess = () => {
          blobRec = blobReq.result as CachedOutputBlobRecord | undefined;
          handleOne();
        };
        metaReq.onsuccess = () => {
          metaRec = metaReq.result as CachedOutputSummary | undefined;
          handleOne();
        };
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to prune cached media'));
    });

    return { prunedCount, freedBytes };
  } finally {
    db.close();
  }
}

export async function deleteCachedOutput(jobId: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_MEDIA_BLOBS, STORE_MEDIA_META], 'readwrite');
      tx.objectStore(STORE_MEDIA_BLOBS).delete(jobId);
      tx.objectStore(STORE_MEDIA_META).delete(jobId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete cached output'));
    });
  } finally {
    db.close();
  }
}

export async function clearAllCachedMedia(options: { keepPinned?: boolean } = {}): Promise<{
  prunedCount: number;
  freedBytes: number;
}> {
  const summaries = await listCachedOutputSummaries();
  const targetIds = summaries
    .filter((s) => s.hasMedia && !(options.keepPinned && s.pinned))
    .map((s) => s.jobId);
  return pruneCachedMediaBlobs(targetIds);
}

// ============================================================================
// 4. Storage Usage & Browser Persistence Helpers
// ============================================================================

export async function computeStorageUsage(limitMb: number): Promise<StorageUsageStats> {
  const [trayItems, summaries, jobs] = await Promise.all([
    listTrayItems(),
    listCachedOutputSummaries(),
    listJobRecords(),
  ]);

  let trayBytes = 0;
  let pinnedTrayCount = 0;
  for (const item of trayItems) {
    trayBytes += (item.bytes || item.blob?.size || 0) + (item.thumbnailBlob?.size ?? 0);
    if (item.pinned) pinnedTrayCount += 1;
  }

  let videoCacheBytes = 0;
  let videoCacheCount = 0;
  let imageCacheBytes = 0;
  let imageCacheCount = 0;
  let posterBytes = 0;
  let pinnedMediaCount = 0;
  let pinnedMediaBytes = 0;

  for (const s of summaries) {
    posterBytes += s.posterBytes || 0;
    if (s.hasMedia && s.bytes > 0) {
      if (s.modality === 'video') {
        videoCacheBytes += s.bytes;
        videoCacheCount += 1;
      } else {
        imageCacheBytes += s.bytes;
        imageCacheCount += 1;
      }
      if (s.pinned) {
        pinnedMediaCount += 1;
        pinnedMediaBytes += s.bytes;
      }
    }
  }

  const mediaCacheBytes = videoCacheBytes + imageCacheBytes;
  const totalLocalBytes = trayBytes + mediaCacheBytes + posterBytes;
  const limitBytes = Math.max(0, limitMb) * 1024 * 1024;
  const usagePct = limitBytes > 0 ? Math.round((mediaCacheBytes / limitBytes) * 100) : 0;

  let browserUsageBytes: number | undefined;
  let browserQuotaBytes: number | undefined;
  let isPersisted: boolean | undefined;

  if (typeof navigator !== 'undefined' && navigator.storage) {
    try {
      const est = await navigator.storage.estimate();
      if (typeof est.usage === 'number') browserUsageBytes = est.usage;
      if (typeof est.quota === 'number') browserQuotaBytes = est.quota;
    } catch {
      // ignore
    }
    try {
      if (typeof navigator.storage.persisted === 'function') {
        isPersisted = await navigator.storage.persisted();
      }
    } catch {
      // ignore
    }
  }

  return {
    trayBytes,
    trayCount: trayItems.length,
    pinnedTrayCount,
    videoCacheBytes,
    videoCacheCount,
    imageCacheBytes,
    imageCacheCount,
    posterBytes,
    pinnedMediaCount,
    pinnedMediaBytes,
    jobRecordCount: jobs.length,
    mediaCacheBytes,
    totalLocalBytes,
    limitBytes,
    usagePct,
    browserUsageBytes,
    browserQuotaBytes,
    isPersisted,
  };
}

export async function requestBrowserPersistentStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || typeof navigator.storage?.persist !== 'function') {
    return false;
  }
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
