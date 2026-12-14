import { normalizeJobStatusAndStage, parseTimestampMs } from './progress';
import type {
  ComposeDraftState,
  ExtensionSettings,
  InputRole,
  Modality,
  ProviderBalance,
  ProviderJob,
  ProviderQuote,
  RuntimeProfile,
  VideoDuration,
  VideoMode,
} from './types';

export class ProviderApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterMs?: number;

  constructor(status: number, code: string, message?: string, retryAfterMs?: number) {
    super(message ?? code);
    this.name = 'ProviderApiError';
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(60_000, Math.max(500, Math.ceil(secs * 1000)));
  }
  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts)) {
    const delta = ts - Date.now();
    if (delta > 0) return Math.min(60_000, Math.max(500, delta));
  }
  return undefined;
}

function combineAbortSignals(timeoutMs: number, external?: AbortSignal): AbortSignal | undefined {
  const timeoutSignal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' && timeoutMs > 0
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  if (timeoutSignal && external && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, external]);
  }
  return external ?? timeoutSignal;
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface ParsedSetupToken {
  url: string;
  key: string;
  model?: string;
}

export interface ParsedMultiSetupToken {
  video?: ParsedSetupToken;
  image?: ParsedSetupToken;
  llm?: ParsedSetupToken;
  single?: ParsedSetupToken;
}

function parseSingleTokenObject(parsed: Record<string, unknown>): ParsedSetupToken | null {
  const urlVal =
    typeof parsed.url === 'string'
      ? parsed.url
      : typeof parsed.baseUrl === 'string'
        ? parsed.baseUrl
        : typeof parsed.endpoint === 'string'
          ? parsed.endpoint
          : '';
  const keyVal =
    typeof parsed.key === 'string'
      ? parsed.key
      : typeof parsed.apiKey === 'string'
        ? parsed.apiKey
        : typeof parsed.token === 'string'
          ? parsed.token
          : '';
  const modelVal = typeof parsed.model === 'string' ? parsed.model.trim() : '';
  const normalizedUrl = normalizeBaseUrl(urlVal);
  if (!normalizedUrl || !keyVal.trim()) return null;
  return modelVal
    ? { url: normalizedUrl, key: keyVal.trim(), model: modelVal }
    : { url: normalizedUrl, key: keyVal.trim() };
}

function decodeTokenJson(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const tryParse = (text: string): Record<string, unknown> | null => {
    try {
      const obj = JSON.parse(text);
      return obj && typeof obj === 'object' && !Array.isArray(obj)
        ? (obj as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };

  if (trimmed.startsWith('{')) {
    return tryParse(trimmed);
  }

  try {
    const b64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const decoded = atob(padded);
    return tryParse(decoded);
  } catch {
    return null;
  }
}

/**
 * Parses a single-paste setup token into { url, key, model? }.
 * Accepts either Base64/Base64URL-encoded JSON (`{"url":"...","key":"..."}`)
 * or raw JSON (`{"url":"...","key":"..."}`).
 */
export function parseSetupToken(raw: string): ParsedSetupToken | null {
  const parsed = decodeTokenJson(raw);
  if (!parsed) return null;
  return parseSingleTokenObject(parsed);
}

/**
 * Parses either a single-endpoint setup token OR a multi-endpoint bundle token:
 * `{"video":{"url":...,"key":...},"image":{"url":...,"key":...},"llm":{"url":...,"key":...,"model":...}}`
 * (also accepts `vid` and `pic` aliases).
 */
export function parseMultiSetupToken(raw: string): ParsedMultiSetupToken | null {
  const parsed = decodeTokenJson(raw);
  if (!parsed) return null;

  const asRec = (val: unknown): Record<string, unknown> | null =>
    val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;

  const vidRec = asRec(parsed.video) ?? asRec(parsed.vid);
  const imgRec = asRec(parsed.image) ?? asRec(parsed.pic);
  const llmRec = asRec(parsed.llm) ?? asRec(parsed.enhancer);

  const video = vidRec ? parseSingleTokenObject(vidRec) ?? undefined : undefined;
  const image = imgRec ? parseSingleTokenObject(imgRec) ?? undefined : undefined;
  const llm = llmRec ? parseSingleTokenObject(llmRec) ?? undefined : undefined;

  if (video || image || llm) {
    return { video, image, llm };
  }

  const single = parseSingleTokenObject(parsed);
  if (single) {
    return { single };
  }

  return null;
}

/**
 * Accepts either a full https:// URL or a bare domain like `api.example.com`
 * (auto-prepending `https://` when safe) and returns a normalized base URL.
 */
export function normalizeUserEndpointUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return normalizeBaseUrl(trimmed);
  if (!/\s/.test(trimmed) && (trimmed.includes('.') || trimmed.startsWith('localhost'))) {
    const scheme =
      trimmed.startsWith('localhost') || trimmed.startsWith('127.0.0.1') ? 'http://' : 'https://';
    return normalizeBaseUrl(`${scheme}${trimmed}`);
  }
  return '';
}

/**
 * Resolves the effective VideoMode for quoting, prompt enhancement, and submission.
 * When no images are placed in the active video slots, Splicy automatically treats
 * the request as prompt-only (`text2va`) without requiring a separate manual mode.
 */
export function resolveEffectiveVideoMode(
  draft: Pick<ComposeDraftState, 'videoMode' | 'fl2va' | 'ref2va'>,
): VideoMode {
  if (draft.videoMode === 'ref2va') {
    return draft.ref2va.slots.some(Boolean) ? 'ref2va' : 'text2va';
  }
  if (draft.videoMode === 'fl2va') {
    const hasAnyFrameOrRef = Boolean(
      draft.fl2va.firstFrameId ||
        draft.fl2va.lastFrameId ||
        draft.fl2va.refSlots?.[0] ||
        draft.fl2va.refSlots?.[1],
    );
    return hasAnyFrameOrRef ? 'fl2va' : 'text2va';
  }
  return 'text2va';
}

/**
 * Silently probes an endpoint's OpenAI-compatible `/v1/models` route so a unified
 * endpoint serving Video + Image + LLM can auto-configure the Vision LLM on connect.
 */
export async function probeOpenAiChatModel(
  baseUrl: string,
  apiKey: string,
  fetchImpl?: typeof fetch,
): Promise<{ endpointUrl: string; model: string } | null> {
  const normalized = normalizeUserEndpointUrl(baseUrl);
  if (!normalized || !apiKey.trim()) return null;
  const boundFetch = fetchImpl ?? globalThis.fetch.bind(globalThis);
  try {
    const res = await boundFetch(`${normalized}/v1/models`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      signal: combineAbortSignals(3500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: Array<{ id?: unknown }>;
      models?: Array<{ id?: unknown }>;
    };
    const list = Array.isArray(json.data)
      ? json.data
      : Array.isArray(json.models)
        ? json.models
        : [];
    const firstId = list.find((m) => typeof m?.id === 'string' && m.id.trim())?.id;
    if (typeof firstId !== 'string' || !firstId.trim()) return null;
    return {
      endpointUrl: `${normalized}/v1/chat/completions`,
      model: firstId.trim(),
    };
  } catch {
    return null;
  }
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

/**
 * Normalizes provider-returned relative media paths so cross-origin CORS endpoints
 * (`/v1/...`) are used consistently even when a server emits `/api/v1/...`.
 */
export function resolveProviderMediaUrl(baseUrl: string, rawPathOrUrl: string | null | undefined): string | null {
  if (!rawPathOrUrl) return null;
  const trimmed = rawPathOrUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return trimmed;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) return trimmed;
  const cleanBase = normalizeBaseUrl(baseUrl);
  if (!cleanBase) return null;
  const normalizedPath = trimmed.startsWith('/api/v1/')
    ? trimmed.slice('/api'.length)
    : trimmed.startsWith('/')
      ? trimmed
      : `/${trimmed}`;
  return `${cleanBase}${normalizedPath}`;
}

export const CREDIT_USD_MICRO = 1_000; // 1 credit = 1,000 µUSD ($0.001, 10 credits = 1 cent)

export function formatCreditsValue(credits: number): string {
  if (!Number.isFinite(credits)) return '0';
  const rounded = Math.round(credits * 100) / 100;
  if (Math.abs(rounded - Math.round(rounded)) < 1e-6) {
    return Math.round(rounded).toLocaleString('en-US', { maximumFractionDigits: 0 });
  }
  return rounded.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
}

export function formatMicroCredits(micro: number): string {
  const raw = Math.round(Number(micro || 0));
  const value = raw / CREDIT_USD_MICRO;
  return `${formatCreditsValue(value)} cr`;
}

export function shortenEndpointHost(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) return 'Not connected';
  try {
    const parsed = new URL(trimmed);
    const host = parsed.host.replace(/^www\./, '');
    return host.length > 22 ? `${host.slice(0, 20)}…` : host;
  } catch {
    const stripped = trimmed.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    return stripped.length > 22 ? `${stripped.slice(0, 20)}…` : stripped || 'Not connected';
  }
}

export function parseBalanceResponse(data: Record<string, unknown>): ProviderBalance | null {
  if (typeof data.balanceMicro === 'number' && Number.isFinite(data.balanceMicro)) {
    const credits = data.balanceMicro / CREDIT_USD_MICRO;
    return {
      balanceMicro: data.balanceMicro,
      credits,
      displayText: formatMicroCredits(data.balanceMicro),
    };
  }
  const credits =
    typeof data.credits_remaining === 'number'
      ? data.credits_remaining
      : typeof data.credits === 'number'
        ? data.credits
        : typeof data.balance === 'number'
          ? data.balance
          : null;
  if (credits !== null && Number.isFinite(credits)) {
    return {
      credits,
      displayText: `${formatCreditsValue(credits)} cr`,
    };
  }
  return null;
}

export function parseQuoteResponse(data: Record<string, unknown>): ProviderQuote | null {
  const quoteObj =
    data.quote && typeof data.quote === 'object' ? (data.quote as Record<string, unknown>) : data;
  const amountMicro =
    typeof quoteObj.amountMicro === 'number'
      ? quoteObj.amountMicro
      : typeof quoteObj.costMicro === 'number'
        ? quoteObj.costMicro
        : typeof quoteObj.totalMicro === 'number'
          ? quoteObj.totalMicro
          : typeof quoteObj.retailMicro === 'number'
            ? quoteObj.retailMicro
            : null;
  if (amountMicro !== null && Number.isFinite(amountMicro)) {
    const credits = amountMicro / CREDIT_USD_MICRO;
    return {
      amountMicro,
      credits,
      displayText: formatMicroCredits(amountMicro),
    };
  }
  const credits =
    typeof quoteObj.credits === 'number'
      ? quoteObj.credits
      : typeof quoteObj.cost === 'number'
        ? quoteObj.cost
        : null;
  if (credits !== null && Number.isFinite(credits)) {
    return { credits, displayText: `${formatCreditsValue(credits)} cr` };
  }
  return null;
}

export function normalizeProviderJob(
  raw: Record<string, unknown>,
  fallbackServerTimeMs?: number | null,
): ProviderJob {
  const jobId = String(raw.jobId ?? raw.id ?? '');
  const modality: Modality = raw.modality === 'image' ? 'image' : 'video';
  const { status, stage } = normalizeJobStatusAndStage(raw.status, raw.stage ?? raw.phase);
  const outputs = Array.isArray(raw.outputs)
    ? (raw.outputs as ProviderJob['outputs'])
    : null;
  const primaryOut = outputs?.find((o) => o.role === 'video' || o.role === 'image') ?? outputs?.[0];
  const outputUrl =
    typeof raw.outputUrl === 'string'
      ? raw.outputUrl
      : typeof raw.output_url === 'string'
        ? raw.output_url
        : primaryOut?.downloadUrl ?? null;
  const previewUrl =
    typeof raw.previewUrl === 'string'
      ? raw.previewUrl
      : typeof raw.preview_url === 'string'
        ? raw.preview_url
        : outputs?.find((o) => o.role === 'poster' || o.role === 'preview')?.downloadUrl ?? null;

  const nowMs = Date.now();
  const createdAt =
    parseTimestampMs(raw.createdAt) ??
    parseTimestampMs(raw.created_at) ??
    nowMs;
  const updatedAt =
    parseTimestampMs(raw.updatedAt) ??
    parseTimestampMs(raw.updated_at) ??
    nowMs;
  const startedAt =
    parseTimestampMs(raw.startedAt) ??
    parseTimestampMs(raw.started_at) ??
    parseTimestampMs(raw.inferenceStartedAt) ??
    parseTimestampMs(raw.inference_started_at) ??
    null;
  const completedAt =
    parseTimestampMs(raw.completedAt) ??
    parseTimestampMs(raw.completed_at) ??
    parseTimestampMs(raw.finishedAt) ??
    parseTimestampMs(raw.finished_at) ??
    null;
  const serverTime =
    parseTimestampMs(raw.serverTime) ??
    parseTimestampMs(raw.server_time) ??
    parseTimestampMs(fallbackServerTimeMs) ??
    null;
  const serverClockOffsetMs = serverTime !== null ? serverTime - nowMs : null;

  const rawEst =
    raw.estimatedSeconds ??
    raw.estimated_seconds ??
    raw.estimatedGpuSeconds ??
    raw.estimated_gpu_seconds;
  const estimatedSeconds =
    typeof rawEst === 'number' && Number.isFinite(rawEst) && rawEst > 0 ? rawEst : null;

  return {
    jobId,
    requestId:
      typeof raw.requestId === 'string'
        ? raw.requestId
        : typeof raw.request_id === 'string'
          ? raw.request_id
          : undefined,
    modality,
    mode:
      typeof raw.mode === 'string'
        ? raw.mode
        : typeof raw.videoMode === 'string'
          ? raw.videoMode
          : typeof raw.video_mode === 'string'
            ? raw.video_mode
            : null,
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
    status,
    stage,
    progress: typeof raw.progress === 'number' && Number.isFinite(raw.progress) ? raw.progress : null,
    duration: typeof raw.duration === 'number' && Number.isFinite(raw.duration) ? raw.duration : null,
    estimatedSeconds,
    canvas:
      Array.isArray(raw.canvas) && raw.canvas.length === 2
        ? [Number(raw.canvas[0]), Number(raw.canvas[1])]
        : null,
    outputUrl,
    previewUrl,
    dataUri: typeof raw.dataUri === 'string' ? raw.dataUri : primaryOut?.dataUri ?? null,
    outputs,
    errorCode:
      typeof raw.errorCode === 'string'
        ? raw.errorCode
        : typeof raw.error_code === 'string'
          ? raw.error_code
          : null,
    error:
      typeof raw.error === 'string'
        ? raw.error
        : typeof raw.errorCode === 'string'
          ? raw.errorCode
          : typeof raw.error_code === 'string'
            ? raw.error_code
            : null,
    createdAt,
    updatedAt,
    startedAt,
    completedAt,
    serverTime,
    serverClockOffsetMs,
    expiresAt:
      parseTimestampMs(raw.expiresAt) ??
      parseTimestampMs(raw.expires_at) ??
      parseTimestampMs(primaryOut?.downloadUrlExpiresAt) ??
      null,
  };
}

export interface SubmitMediaInput {
  role: InputRole;
  url: string;
}

export interface SubmitVideoJobParams {
  mode: VideoMode;
  duration: VideoDuration;
  canvas: [number, number];
  prompt: string;
  seed?: number;
  inputs: SubmitMediaInput[];
  runtime?: string;
}

export interface SubmitImageJobParams {
  canvas: [number, number];
  prompt: string;
  seed?: number;
  references: SubmitMediaInput[];
  runtime?: string;
}

export class ProviderClient {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    settings: Pick<ExtensionSettings, 'apiBaseUrl' | 'apiKey'>,
    fetchImpl?: typeof fetch,
  ) {
    this.baseUrl = normalizeBaseUrl(settings.apiBaseUrl);
    this.apiKey = settings.apiKey.trim();
    this.fetchImpl = fetchImpl
      ? (input, init) => fetchImpl(input, init)
      : (input, init) => globalThis.fetch(input, init);
  }

  isConfigured(): boolean {
    return Boolean(this.baseUrl && this.apiKey);
  }

  private async requestJson<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<T> {
    if (!this.baseUrl) {
      throw new ProviderApiError(0, 'missing_endpoint', 'Configure an API endpoint URL in Settings first.');
    }
    const headers: Record<string, string> = {
      accept: 'application/json',
    };
    if (this.apiKey) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }

    const timeoutMs = options?.timeoutMs ?? 20_000;
    // Only auto-retry idempotent GET requests on transient errors (never auto-retry POST/DELETE)
    const maxAttempts = method === 'GET' ? 2 : 1;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const signal = combineAbortSignals(timeoutMs, options?.signal);
        const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers,
          ...(signal ? { signal } : {}),
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });

        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (!res.ok) {
          const code =
            typeof data?.error === 'string'
              ? data.error
              : typeof data?.message === 'string'
                ? data.message
                : `http_${res.status}`;
          const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
          const err = new ProviderApiError(res.status, code, undefined, retryAfterMs);

          if (
            method === 'GET' &&
            attempt < maxAttempts &&
            (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504)
          ) {
            lastError = err;
            await sleep(retryAfterMs ?? 600 * attempt, options?.signal);
            continue;
          }
          throw err;
        }
        return (data ?? {}) as T;
      } catch (err) {
        if (err instanceof ProviderApiError || (err instanceof DOMException && err.name === 'AbortError')) {
          throw err;
        }
        if (method === 'GET' && attempt < maxAttempts) {
          lastError = err;
          await sleep(400 * attempt, options?.signal);
          continue;
        }
        throw err;
      }
    }

    throw lastError instanceof Error ? lastError : new ProviderApiError(502, 'request_failed');
  }

  async listRuntimes(signal?: AbortSignal): Promise<RuntimeProfile[]> {
    const data = await this.requestJson<{ runtimes?: RuntimeProfile[] }>('GET', '/v1/runtimes', undefined, { signal });
    return Array.isArray(data.runtimes) ? data.runtimes : [];
  }

  async getBalance(signal?: AbortSignal): Promise<ProviderBalance | null> {
    const data = await this.requestJson<Record<string, unknown>>('GET', '/v1/credits/balance', undefined, { signal });
    return parseBalanceResponse(data);
  }

  async quoteJob(payload: Record<string, unknown>, signal?: AbortSignal): Promise<ProviderQuote | null> {
    const data = await this.requestJson<Record<string, unknown>>('POST', '/v1/quote', payload, {
      timeoutMs: 12_000,
      signal,
    });
    return parseQuoteResponse(data);
  }

  async mintEventsTicket(signal?: AbortSignal): Promise<{ ticket: string; expiresAt: number }> {
    const data = await this.requestJson<{ ticket?: string; expiresAt?: number }>(
      'POST',
      '/v1/events/ticket',
      undefined,
      { timeoutMs: 10_000, signal },
    );
    if (!data.ticket) {
      throw new ProviderApiError(502, 'invalid_events_ticket_response');
    }
    return {
      ticket: data.ticket,
      expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : Date.now() + 30_000,
    };
  }

  async submitVideoJob(params: SubmitVideoJobParams, signal?: AbortSignal): Promise<ProviderJob> {
    const requestId = `vid_${crypto.randomUUID()}`;
    const payload = {
      version: 1,
      requestId,
      modality: 'video' as const,
      ...(params.runtime ? { runtime: params.runtime } : {}),
      spec: {
        mode: params.mode,
        duration: params.duration,
        prompt: params.prompt,
        canvas: params.canvas,
        ...(params.seed !== undefined ? { seed: params.seed } : {}),
        ...(params.inputs.length > 0 ? { inputs: params.inputs } : {}),
      },
    };
    const data = await this.requestJson<{ job?: Record<string, unknown>; serverTime?: unknown; server_time?: unknown }>(
      'POST',
      '/v1/jobs',
      payload,
      {
        timeoutMs: 60_000,
        signal,
      },
    );
    const jobRaw = data.job ?? (data as unknown as Record<string, unknown>);
    const envelopeServerTime = parseTimestampMs(data.serverTime ?? data.server_time);
    return normalizeProviderJob(jobRaw, envelopeServerTime);
  }

  async submitImageJob(params: SubmitImageJobParams, signal?: AbortSignal): Promise<ProviderJob> {
    const requestId = `img_${crypto.randomUUID()}`;
    const payload = {
      version: 1,
      requestId,
      modality: 'image' as const,
      ...(params.runtime ? { runtime: params.runtime } : {}),
      spec: {
        prompt: params.prompt,
        canvas: params.canvas,
        ...(params.seed !== undefined ? { seed: params.seed } : {}),
        ...(params.references.length > 0 ? { references: params.references } : {}),
      },
    };
    const data = await this.requestJson<{ job?: Record<string, unknown>; serverTime?: unknown; server_time?: unknown }>(
      'POST',
      '/v1/jobs',
      payload,
      {
        timeoutMs: 60_000,
        signal,
      },
    );
    const jobRaw = data.job ?? (data as unknown as Record<string, unknown>);
    const envelopeServerTime = parseTimestampMs(data.serverTime ?? data.server_time);
    return normalizeProviderJob(jobRaw, envelopeServerTime);
  }

  async listJobs(options: { limit?: number; ids?: string[]; signal?: AbortSignal } = {}): Promise<ProviderJob[]> {
    const qs = new URLSearchParams();
    if (options.ids && options.ids.length > 0) {
      qs.set('ids', options.ids.slice(0, 25).join(','));
    } else if (options.limit) {
      qs.set('limit', String(options.limit));
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const data = await this.requestJson<{
      jobs?: Array<Record<string, unknown>>;
      serverTime?: unknown;
      server_time?: unknown;
    }>(
      'GET',
      `/v1/jobs${suffix}`,
      undefined,
      { signal: options.signal },
    );
    const envelopeServerTime = parseTimestampMs(data.serverTime ?? data.server_time);
    return Array.isArray(data.jobs)
      ? data.jobs.map((row) => normalizeProviderJob(row, envelopeServerTime))
      : [];
  }

  async getJob(jobId: string, signal?: AbortSignal): Promise<ProviderJob> {
    const data = await this.requestJson<{
      job?: Record<string, unknown>;
      serverTime?: unknown;
      server_time?: unknown;
    }>(
      'GET',
      `/v1/jobs/${encodeURIComponent(jobId)}`,
      undefined,
      { signal },
    );
    const envelopeServerTime = parseTimestampMs(data.serverTime ?? data.server_time);
    return normalizeProviderJob(
      data.job ?? (data as unknown as Record<string, unknown>),
      envelopeServerTime,
    );
  }

  async deleteJob(jobId: string, signal?: AbortSignal): Promise<void> {
    await this.requestJson('DELETE', `/v1/jobs/${encodeURIComponent(jobId)}`, undefined, { signal });
  }

  /**
   * Fetches completed job media securely using the Bearer header (never placing
   * API credentials in query strings or <video>/<img src> attributes).
   */
  async fetchMediaBlob(rawPathOrUrl: string, signal?: AbortSignal): Promise<Blob> {
    const resolved = resolveProviderMediaUrl(this.baseUrl, rawPathOrUrl);
    if (!resolved) throw new ProviderApiError(400, 'invalid_media_url');

    const combinedSignal = combineAbortSignals(60_000, signal);

    if (resolved.startsWith('data:')) {
      const res = await this.fetchImpl(resolved, combinedSignal ? { signal: combinedSignal } : undefined);
      return await res.blob();
    }

    const isSameOrigin = this.baseUrl ? resolved.startsWith(this.baseUrl) : false;
    const headers: Record<string, string> = {};
    if (isSameOrigin && this.apiKey) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }

    const res = await this.fetchImpl(resolved, {
      method: 'GET',
      headers,
      ...(combinedSignal ? { signal: combinedSignal } : {}),
    });
    if (!res.ok) {
      throw new ProviderApiError(
        res.status,
        `media_fetch_http_${res.status}`,
        undefined,
        parseRetryAfterMs(res.headers.get('retry-after')),
      );
    }
    return await res.blob();
  }

  buildWebSocketUrl(ticket: string): string {
    const parsed = new URL(this.baseUrl);
    const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const basePath = parsed.pathname.replace(/\/+$/, '');
    return `${proto}//${parsed.host}${basePath}/v1/events?ticket=${encodeURIComponent(ticket)}`;
  }
}
