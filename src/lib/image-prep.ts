import type { ImageNormalizeOptions } from './cache-policy';

const DEFAULT_MAX_DIMENSION = 1280;
const DEFAULT_QUALITY = 0.86;
const MAX_INLINE_BYTES = 3_400_000; // Safely below 4 MiB inline dataUri ceiling
const COMPACT_PASSTHROUGH_BYTES = 450_000; // Re-encode larger PNGs/WebPs when compact/balanced is active
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface PreparedImage {
  blob: Blob;
  thumbnailBlob?: Blob;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  width: number;
  height: number;
  bytes: number;
}

/**
 * Normalizes any browser image Blob (including AVIF, BMP, or oversized PNGs)
 * into a clean JPEG/WebP/PNG Blob ready for local IndexedDB staging and inline API submission.
 * Honors user-configured maxDimension and quality presets.
 * Works in both the MV3 Service Worker (OffscreenCanvas) and Side Panel DOM.
 */
export async function normalizeImageBlob(
  inputBlob: Blob,
  options?: Partial<ImageNormalizeOptions>,
): Promise<PreparedImage> {
  const maxDim = Math.max(256, Math.min(2048, options?.maxDimension ?? DEFAULT_MAX_DIMENSION));
  const baseQuality = Math.max(0.5, Math.min(0.96, options?.quality ?? DEFAULT_QUALITY));
  const preferCompact = options?.preferCompactReencode ?? true;

  const bitmap = await createImageBitmap(inputBlob);
  try {
    const srcW = bitmap.width;
    const srcH = bitmap.height;
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    const thumbnailBlob = await renderThumbnailFromBitmap(bitmap, 400).catch(() => undefined);

    // Keep original bytes untouched when already within target dimensions, clean MIME, and compact enough
    const byteCeiling = preferCompact ? COMPACT_PASSTHROUGH_BYTES : MAX_INLINE_BYTES;
    if (
      scale === 1 &&
      ALLOWED_MIMES.has(inputBlob.type) &&
      inputBlob.size <= byteCeiling &&
      inputBlob.size <= MAX_INLINE_BYTES
    ) {
      return {
        blob: inputBlob,
        thumbnailBlob,
        mimeType: inputBlob.type as 'image/jpeg' | 'image/png' | 'image/webp',
        width: srcW,
        height: srcH,
        bytes: inputBlob.size,
      };
    }

    const canvas = createRenderCanvas(targetW, targetH);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);

    // Step down quality smoothly from user's configured target if needed to stay under inline ceiling
    const qualities = [
      baseQuality,
      Math.max(0.55, Number((baseQuality - 0.08).toFixed(2))),
      Math.max(0.5, Number((baseQuality - 0.16).toFixed(2))),
    ];
    for (const quality of qualities) {
      const encoded = await canvasToBlob(canvas, 'image/jpeg', quality);
      if (encoded.size <= MAX_INLINE_BYTES) {
        // If re-encoding actually grew a clean already-within-dim file, keep smaller original
        if (
          scale === 1 &&
          ALLOWED_MIMES.has(inputBlob.type) &&
          inputBlob.size < encoded.size &&
          inputBlob.size <= MAX_INLINE_BYTES
        ) {
          return {
            blob: inputBlob,
            thumbnailBlob,
            mimeType: inputBlob.type as 'image/jpeg' | 'image/png' | 'image/webp',
            width: srcW,
            height: srcH,
            bytes: inputBlob.size,
          };
        }
        return {
          blob: encoded,
          thumbnailBlob,
          mimeType: 'image/jpeg',
          width: targetW,
          height: targetH,
          bytes: encoded.size,
        };
      }
    }

    // Final fallback: shrink further if image was unusually complex
    const smallW = Math.max(1, Math.round(targetW * 0.7));
    const smallH = Math.max(1, Math.round(targetH * 0.7));
    const smallCanvas = createRenderCanvas(smallW, smallH);
    const sctx = smallCanvas.getContext('2d');
    if (!sctx) throw new Error('Canvas 2D context unavailable');
    sctx.drawImage(bitmap, 0, 0, smallW, smallH);
    const smallBlob = await canvasToBlob(smallCanvas, 'image/jpeg', 0.76);
    return {
      blob: smallBlob,
      thumbnailBlob,
      mimeType: 'image/jpeg',
      width: smallW,
      height: smallH,
      bytes: smallBlob.size,
    };
  } finally {
    bitmap.close();
  }
}

export async function cropDataUrlToBlob(
  screenshotDataUrl: string,
  rect: { x: number; y: number; width: number; height: number; dpr: number },
  options?: Partial<ImageNormalizeOptions>,
): Promise<PreparedImage> {
  const maxDim = Math.max(256, Math.min(2048, options?.maxDimension ?? DEFAULT_MAX_DIMENSION));
  const quality = Math.max(0.5, Math.min(0.96, options?.quality ?? DEFAULT_QUALITY));

  const res = await fetch(screenshotDataUrl);
  const fullBlob = await res.blob();
  const bitmap = await createImageBitmap(fullBlob);
  try {
    const dpr = Math.max(1, rect.dpr || 1);
    const sx = Math.max(0, Math.min(bitmap.width - 1, Math.round(rect.x * dpr)));
    const sy = Math.max(0, Math.min(bitmap.height - 1, Math.round(rect.y * dpr)));
    const sw = Math.max(1, Math.min(bitmap.width - sx, Math.round(rect.width * dpr)));
    const sh = Math.max(1, Math.min(bitmap.height - sy, Math.round(rect.height * dpr)));

    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const dw = Math.max(1, Math.round(sw * scale));
    const dh = Math.max(1, Math.round(sh * scale));

    const canvas = createRenderCanvas(dw, dh);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh);
    const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
    const thumbnailBlob = await createThumbnailBlob(blob, 400).catch(() => undefined);
    return {
      blob,
      thumbnailBlob,
      mimeType: 'image/jpeg',
      width: dw,
      height: dh,
      bytes: blob.size,
    };
  } finally {
    bitmap.close();
  }
}

async function renderThumbnailFromBitmap(bitmap: ImageBitmap, maxDim: number): Promise<Blob> {
  const scale = Math.min(1, maxDim / Math.max(bitmap.width || 1, bitmap.height || 1));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = createRenderCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) {
    ctx.imageSmoothingQuality = 'high';
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  try {
    const webp = await canvasToBlob(canvas, 'image/webp', 0.85);
    if (webp && webp.size > 0) return webp;
  } catch {
    // Fall back to JPEG if WebP encoding is unavailable
  }
  return canvasToBlob(canvas, 'image/jpeg', 0.86);
}

export async function createThumbnailBlob(blob: Blob, maxDim = 400): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  try {
    return await renderThumbnailFromBitmap(bitmap, maxDim);
  } finally {
    bitmap.close();
  }
}

/** Tiny inline thumbnail (~3–6 KB) stored on local job records so past jobs show crisp input refs even after tray edits. */
export async function createTinyThumbDataUri(blob: Blob, maxDim = 160): Promise<string | undefined> {
  try {
    const thumb = await createThumbnailBlob(blob, maxDim);
    return await blobToDataUri(thumb);
  } catch {
    return undefined;
  }
}

export async function blobToDataUri(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  const mime = ALLOWED_MIMES.has(blob.type) ? blob.type : 'image/jpeg';
  return `data:${mime};base64,${btoa(binary)}`;
}

/**
 * Downscales any image Blob to a compact Vision-LLM-friendly JPEG data URI (default max 512px)
 * so prompt enhancement stays fast and inexpensive while keeping full-res Blobs for video/image APIs.
 */
export async function blobToVisionDataUri(blob: Blob, maxDim = 512): Promise<string> {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, maxDim / Math.max(bitmap.width || 1, bitmap.height || 1));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = createRenderCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(bitmap, 0, 0, width, height);
    const smallBlob = await canvasToBlob(canvas, 'image/jpeg', 0.84);
    return await blobToDataUri(smallBlob);
  } finally {
    bitmap.close();
  }
}

function createRenderCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  const el = document.createElement('canvas');
  el.width = width;
  el.height = height;
  return el;
}

async function canvasToBlob(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob> {
  if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) {
    return canvas.convertToBlob({ type: mimeType, quality });
  }
  return new Promise<Blob>((resolve, reject) => {
    (canvas as HTMLCanvasElement).toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode image'))),
      mimeType,
      quality,
    );
  });
}

export function deriveImageLabel(rawNameOrUrl?: string, fallbackPrefix = 'Image'): string {
  if (rawNameOrUrl) {
    try {
      const cleaned = rawNameOrUrl.split('?')[0].split('#')[0];
      const seg = cleaned.split('/').filter(Boolean).pop();
      if (seg && seg.length <= 42 && !seg.startsWith('data:')) {
        return decodeURIComponent(seg);
      }
    } catch {
      // ignore malformed URI component
    }
  }
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${fallbackPrefix} ${hh}:${mm}`;
}

export interface DroppedWebImageInfo {
  url: string;
  label?: string;
}

export interface DroppedMediaPayload {
  files: File[];
  html: string;
  uriList: string;
  text: string;
}

/** Reads DataTransfer synchronously inside a drop event before any async work. */
export function readDropPayloadSync(dt: DataTransfer): DroppedMediaPayload {
  return {
    files: dt.files ? Array.from(dt.files) : [],
    html: dt.getData('text/html') || '',
    uriList: dt.getData('text/uri-list') || '',
    text: dt.getData('text/plain') || '',
  };
}

/** Sets dropEffect='copy' only when compatible with effectAllowed so Chrome never cancels link-only drags. */
export function allowSafeDropEffect(dt: DataTransfer): void {
  const allowed = dt.effectAllowed;
  if (
    !allowed ||
    allowed === 'all' ||
    allowed === 'uninitialized' ||
    allowed.toLowerCase().includes('copy')
  ) {
    dt.dropEffect = 'copy';
  }
}

function normalizeDroppedUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:image/')) return trimmed;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

function decodeHtmlAttr(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/**
 * Extracts a dragged webpage image URL (+ optional alt label) from DragEvent DataTransfer text payloads.
 * Prefers `<img src>` from `text/html` over `text/uri-list` because linked thumbnails
 * (e.g. Pixiv, Pinterest, Reddit, Google Images) put the page link in `text/uri-list`
 * while preserving the real image URL inside `<img src="...">`.
 */
export function extractDroppedWebImage(payload: {
  html?: string | null;
  uriList?: string | null;
  text?: string | null;
}): DroppedWebImageInfo | null {
  const html = payload.html?.trim();
  if (html) {
    if (typeof DOMParser !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const imgs = Array.from(doc.querySelectorAll('img'));
        for (const img of imgs) {
          const url = normalizeDroppedUrl(img.getAttribute('src'));
          if (url) {
            const alt = img.getAttribute('alt')?.trim() || undefined;
            return { url, label: alt };
          }
        }
      } catch {
        // fall through to regex parser
      }
    }

    const imgTagMatch = html.match(/<img\b[^>]*>/i);
    if (imgTagMatch) {
      const tag = imgTagMatch[0];
      const srcMatch = tag.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
      const rawSrc = srcMatch ? decodeHtmlAttr(srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '') : '';
      const url = normalizeDroppedUrl(rawSrc);
      if (url) {
        const altMatch = tag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
        const alt = altMatch ? decodeHtmlAttr(altMatch[1] ?? altMatch[2] ?? '').trim() || undefined : undefined;
        return { url, label: alt };
      }
    }
  }

  const candidates: string[] = [];
  if (payload.uriList) {
    for (const line of payload.uriList.split(/\r?\n/)) {
      const t = line.trim();
      if (t && !t.startsWith('#')) candidates.push(t);
    }
  }
  if (payload.text) {
    for (const line of payload.text.split(/\r?\n/)) {
      const t = line.trim();
      if (t) candidates.push(t);
    }
  }

  for (const candidate of candidates) {
    const url = normalizeDroppedUrl(candidate);
    if (url) return { url };
  }
  return null;
}
