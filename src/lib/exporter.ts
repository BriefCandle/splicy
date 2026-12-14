import { normalizeJobStatusAndStage, parseTimestampMs } from './progress';
import type { ProviderJob } from './types';

export interface ExportMediaItem {
  jobId: string;
  filename: string;
  blob: Blob;
  mimeType: string;
  job?: ProviderJob;
}

export interface ZipInputEntry {
  name: string;
  data: Uint8Array;
  modifiedAt?: number;
}

export interface DirectoryExportResult {
  savedJobIds: string[];
  failedJobIds: string[];
  cancelled: boolean;
  directoryName?: string;
}

interface WritableFileHandleLike {
  createWritable: () => Promise<{
    write: (data: Blob | Uint8Array | string) => Promise<void>;
    close: () => Promise<void>;
  }>;
}

interface DirectoryHandleLike {
  name: string;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<WritableFileHandleLike>;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(epochMs: number): { time: number; date: number } {
  const d = new Date(epochMs || Date.now());
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);
  const time = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const date = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { time, date };
}

/**
 * Builds a standard PKZIP (STORE / method 0) archive with zero dependencies.
 * Ideal for already-compressed media (MP4, JPEG, WebP, PNG) + JSON manifests.
 */
export function buildStoreZipBytes(entries: ZipInputEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const safeName = entry.name.replace(/^\/+/, '');
    const nameBytes = encoder.encode(safeName);
    const data = entry.data;
    const crc = computeCrc32(data);
    const size = data.byteLength;
    const { time, date } = toDosDateTime(entry.modifiedAt ?? Date.now());

    // Local File Header (30 + filename bytes)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, data);

    // Central Directory Header (46 + filename bytes)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8
    cv.setUint16(10, 0, true); // STORE
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra
    cv.setUint16(32, 0, true); // comment
    cv.setUint16(34, 0, true); // disk start
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, offset, true); // relative offset of LFH
    cdh.set(nameBytes, 46);

    centralParts.push(cdh);
    offset += lfh.byteLength + size;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.byteLength, 0);

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalBytes = offset + centralSize + eocd.byteLength;
  const out = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  out.set(eocd, cursor);
  return out;
}

export function extForMime(mimeType: string, modality: 'video' | 'image'): string {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('mp4')) return 'mp4';
  if (lower.includes('webm')) return 'webm';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('png')) return 'png';
  return modality === 'video' ? 'mp4' : 'png';
}

export function buildExportFilename(
  jobId: string,
  modality: 'video' | 'image',
  mimeType: string,
  job?: ProviderJob,
): string {
  const ts = job?.createdAt ? new Date(job.createdAt) : new Date();
  const yyyy = ts.getFullYear();
  const mm = String(ts.getMonth() + 1).padStart(2, '0');
  const dd = String(ts.getDate()).padStart(2, '0');
  const modeTag = (job?.mode || modality).replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase() || modality;
  const shortId = jobId.replace(/[^a-zA-Z0-9_-]/g, '').slice(-10) || 'job';
  const ext = extForMime(mimeType, modality);
  return `${yyyy}-${mm}-${dd}_${modeTag}_${shortId}.${ext}`;
}

export function buildExportManifest(items: ExportMediaItem[]): Record<string, unknown> {
  return {
    exportedAt: new Date().toISOString(),
    app: 'Splicy',
    version: 1,
    count: items.length,
    items: items.map((it) => ({
      filename: it.filename,
      jobId: it.jobId,
      modality: it.job?.modality ?? (it.mimeType.startsWith('video/') ? 'video' : 'image'),
      mode: it.job?.mode ?? null,
      prompt: it.job?.prompt ?? '',
      idea: it.job?.idea ?? null,
      seed: it.job?.seed ?? null,
      duration: it.job?.duration ?? null,
      canvas: it.job?.canvas ?? null,
      createdAt: it.job?.createdAt ?? null,
      mimeType: it.mimeType,
      bytes: it.blob.size,
      inputRefs: it.job?.inputRefs?.map((r) => ({ role: r.role, label: r.label })) ?? [],
    })),
  };
}

export function supportsDirectoryExport(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  );
}

/**
 * Streams selected media directly to a user-chosen local folder via the File System Access API.
 * Zero extra manifest permissions, zero browser multi-download spam, and verifies each write.
 */
export async function exportMediaToDirectory(
  items: ExportMediaItem[],
  options: {
    includeManifest?: boolean;
    onProgress?: (completed: number, total: number, currentFilename: string) => void;
  } = {},
): Promise<DirectoryExportResult> {
  if (!supportsDirectoryExport()) {
    throw new Error('Folder export is not supported in this browser context.');
  }

  let dirHandle: DirectoryHandleLike;
  try {
    const picker = (
      window as unknown as {
        showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryHandleLike>;
      }
    ).showDirectoryPicker;
    dirHandle = await picker({ mode: 'readwrite' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { savedJobIds: [], failedJobIds: [], cancelled: true };
    }
    throw err;
  }

  const savedJobIds: string[] = [];
  const failedJobIds: string[] = [];
  const savedItems: ExportMediaItem[] = [];
  const usedNames = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    let targetName = item.filename;
    if (usedNames.has(targetName)) {
      const dot = targetName.lastIndexOf('.');
      const stem = dot > 0 ? targetName.slice(0, dot) : targetName;
      const ext = dot > 0 ? targetName.slice(dot) : '';
      targetName = `${stem}_${i + 1}${ext}`;
    }
    usedNames.add(targetName);
    options.onProgress?.(i, items.length, targetName);

    try {
      const fh = await dirHandle.getFileHandle(targetName, { create: true });
      const writable = await fh.createWritable();
      await writable.write(item.blob);
      await writable.close();
      savedJobIds.push(item.jobId);
      savedItems.push({ ...item, filename: targetName });
    } catch {
      failedJobIds.push(item.jobId);
    }
  }

  if (options.includeManifest && savedItems.length > 0) {
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const manifestName = `splicy-history-${stamp}.json`;
      const fh = await dirHandle.getFileHandle(manifestName, { create: true });
      const writable = await fh.createWritable();
      await writable.write(JSON.stringify(buildExportManifest(savedItems), null, 2));
      await writable.close();
    } catch {
      // Manifest write failure shouldn't invalidate saved media files
    }
  }

  options.onProgress?.(items.length, items.length, '');
  return {
    savedJobIds,
    failedJobIds,
    cancelled: false,
    directoryName: dirHandle.name,
  };
}

/**
 * Packages selected media + optional history manifest into a single uncompressed STORE .zip download.
 */
export async function exportMediaAsZip(
  items: ExportMediaItem[],
  options: {
    includeManifest?: boolean;
    onProgress?: (completed: number, total: number, currentFilename: string) => void;
  } = {},
): Promise<{ savedJobIds: string[]; zipFilename: string }> {
  const entries: ZipInputEntry[] = [];
  const savedJobIds: string[] = [];
  const usedNames = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    let targetName = item.filename;
    if (usedNames.has(targetName)) {
      const dot = targetName.lastIndexOf('.');
      const stem = dot > 0 ? targetName.slice(0, dot) : targetName;
      const ext = dot > 0 ? targetName.slice(dot) : '';
      targetName = `${stem}_${i + 1}${ext}`;
    }
    usedNames.add(targetName);
    options.onProgress?.(i, items.length, targetName);

    const bytes = new Uint8Array(await item.blob.arrayBuffer());
    entries.push({
      name: targetName,
      data: bytes,
      modifiedAt: item.job?.createdAt ?? Date.now(),
    });
    savedJobIds.push(item.jobId);
  }

  if (options.includeManifest && items.length > 0) {
    const encoder = new TextEncoder();
    entries.push({
      name: 'splicy-history.json',
      data: encoder.encode(JSON.stringify(buildExportManifest(items), null, 2)),
      modifiedAt: Date.now(),
    });
  }

  const zipBytes = buildStoreZipBytes(entries);
  const zipBlob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
  const stamp = new Date().toISOString().slice(0, 10);
  const zipFilename = `splicy-media-${stamp}.zip`;
  const url = URL.createObjectURL(zipBlob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = zipFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
  }

  options.onProgress?.(items.length, items.length, '');
  return { savedJobIds, zipFilename };
}

export function buildHistoryBackupJson(jobs: ProviderJob[]): string {
  const sanitized = jobs.map((j) => ({
    jobId: j.jobId,
    modality: j.modality,
    mode: j.mode ?? null,
    prompt: j.prompt,
    idea: j.idea ?? null,
    seed: j.seed ?? null,
    status: j.status,
    stage: j.stage ?? null,
    duration: j.duration ?? null,
    canvas: j.canvas ?? null,
    createdAt: j.createdAt ?? null,
    startedAt: j.startedAt ?? null,
    completedAt: j.completedAt ?? null,
    updatedAt: j.updatedAt ?? null,
    expiresAt: j.expiresAt ?? null,
    source: j.source ?? 'local',
    endpointOrigin: j.endpointOrigin ?? null,
    inputRefs: j.inputRefs ?? null,
  }));
  return JSON.stringify(
    {
      app: 'Splicy',
      format: 'splicy-history-v1',
      exportedAt: new Date().toISOString(),
      jobs: sanitized,
    },
    null,
    2,
  );
}

export function parseHistoryBackupJson(rawText: string): ProviderJob[] {
  const parsed = JSON.parse(rawText) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { jobs?: unknown }).jobs)
      ? ((parsed as { jobs: unknown[] }).jobs)
      : null;
  if (!list) {
    throw new Error('Invalid Splicy history JSON file.');
  }

  const valid: ProviderJob[] = [];
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    const jobId = typeof obj.jobId === 'string' ? obj.jobId.trim() : '';
    if (!jobId) continue;
    const modality = obj.modality === 'image' ? 'image' : 'video';
    const { status, stage } = normalizeJobStatusAndStage(obj.status || 'completed', obj.stage ?? obj.phase);
    valid.push({
      jobId,
      modality,
      mode: typeof obj.mode === 'string' ? obj.mode : null,
      prompt: typeof obj.prompt === 'string' ? obj.prompt : '',
      idea: typeof obj.idea === 'string' ? obj.idea : null,
      seed: typeof obj.seed === 'number' && Number.isFinite(obj.seed) ? obj.seed : null,
      status,
      stage,
      duration: typeof obj.duration === 'number' ? obj.duration : null,
      canvas:
        Array.isArray(obj.canvas) && obj.canvas.length === 2
          ? [Number(obj.canvas[0]), Number(obj.canvas[1])]
          : null,
      createdAt: parseTimestampMs(obj.createdAt) ?? Date.now(),
      startedAt: parseTimestampMs(obj.startedAt ?? obj.inferenceStartedAt),
      completedAt: parseTimestampMs(obj.completedAt),
      updatedAt: parseTimestampMs(obj.updatedAt) ?? undefined,
      expiresAt: parseTimestampMs(obj.expiresAt),
      source: obj.source === 'remote' ? 'remote' : 'local',
      endpointOrigin: typeof obj.endpointOrigin === 'string' ? obj.endpointOrigin : null,
      inputRefs: Array.isArray(obj.inputRefs) ? (obj.inputRefs as ProviderJob['inputRefs']) : null,
    });
  }
  return valid;
}
