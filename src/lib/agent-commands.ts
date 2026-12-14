import {
  ProviderClient,
  shortenEndpointHost,
  type SubmitMediaInput,
} from './api';
import {
  formatBytes,
  hydrateStorageSettings,
  planCachePrune,
  resolveImageNormalizeOptions,
  selectCachedOutputsByAge,
} from './cache-policy';
import {
  clearAllCachedMedia,
  clearTrayItems,
  computeStorageUsage,
  deleteCachedOutput,
  deleteJobRecord,
  deleteTrayItem,
  getCachedOutputBlobs,
  getTrayItem,
  listCachedOutputSummaries,
  listJobRecords,
  listTrayItems,
  pruneCachedMediaBlobs,
  saveCachedMediaBlob,
  saveJobRecord,
  saveJobRecordsBatch,
  saveTrayItem,
  setCachedOutputPinned,
  setTrayItemPinned,
} from './db';
import {
  buildIdeaSignature,
  enhancePromptWithVisionLlm,
  isEnhancerConfigured,
  VISION_MAX_PX,
  type EnhancerInputImage,
} from './enhancer';
import {
  buildExportFilename,
  buildHistoryBackupJson,
  parseHistoryBackupJson,
} from './exporter';
import {
  blobToDataUri,
  blobToVisionDataUri,
  createTinyThumbDataUri,
  deriveImageLabel,
  normalizeImageBlob,
  type PreparedImage,
} from './image-prep';
import {
  areVideoAndImageSameEndpoint,
  loadComposeDraft,
  loadSettings,
  resolveModalityEndpoint,
  saveComposeDraft,
  saveSettings,
} from './storage';
import {
  CANVAS_BY_ASPECT,
  isTerminalStatus,
  VIDEO_DURATIONS,
  type AspectPreset,
  type CachedOutputSummary,
  type ComposeDraftState,
  type ExtensionSettings,
  type LocalJobInputRef,
  type MediaTrayItem,
  type Modality,
  type ProviderJob,
  type StorageSettings,
  type StorageUsageStats,
  type VideoDuration,
  type VideoMode,
} from './types';

export const RPC_INVALID_PARAMS = -32602;
export const RPC_METHOD_NOT_FOUND = -32601;
export const RPC_INTERNAL_ERROR = -32603;
export const RPC_SUBMIT_BLOCKED = -32010;
export const RPC_NOT_CONFIGURED = -32011;
export const RPC_NOT_FOUND = -32012;
export const RPC_ENHANCER_NOT_CONFIGURED = -32013;
export const RPC_PAYLOAD_TOO_LARGE = -32014;

export const MAX_TRAY_ADD_BYTES = 16 * 1024 * 1024;
export const MAX_EXPORT_BYTES = 64 * 1024 * 1024;

export class AgentRpcError extends Error {
  readonly code: number;
  readonly data?: Record<string, unknown>;

  constructor(code: number, message: string, data?: Record<string, unknown>) {
    super(message);
    this.name = 'AgentRpcError';
    this.code = code;
    this.data = data;
  }
}

export type AgentChangeArea = 'tray' | 'draft' | 'jobs' | 'storage' | 'balance' | 'settings';

export interface AgentFocusHint {
  tab?: 'studio' | 'images' | 'history';
  jobId?: string;
}

export interface AgentCommandDeps {
  loadSettings: () => Promise<ExtensionSettings>;
  saveSettings: (settings: ExtensionSettings) => Promise<void>;
  loadComposeDraft: () => Promise<ComposeDraftState>;
  saveComposeDraft: (draft: ComposeDraftState) => Promise<void>;
  listTrayItems: () => Promise<MediaTrayItem[]>;
  getTrayItem: (id: string) => Promise<MediaTrayItem | null>;
  saveTrayItem: (item: MediaTrayItem, maxUnpinned?: number) => Promise<MediaTrayItem>;
  setTrayItemPinned: (id: string, pinned: boolean) => Promise<MediaTrayItem | null>;
  deleteTrayItem: (id: string) => Promise<void>;
  clearTrayItems: (options?: { keepPinned?: boolean; keepIds?: Set<string> }) => Promise<number>;
  listJobRecords: () => Promise<ProviderJob[]>;
  saveJobRecord: (job: ProviderJob) => Promise<void>;
  saveJobRecordsBatch: (jobs: ProviderJob[]) => Promise<void>;
  deleteJobRecord: (jobId: string) => Promise<void>;
  listCachedOutputSummaries: () => Promise<CachedOutputSummary[]>;
  getCachedOutputBlobs: (jobId: string) => Promise<{ jobId: string; blob: Blob | null; posterBlob: Blob | null } | null>;
  saveCachedMediaBlob: typeof saveCachedMediaBlob;
  setCachedOutputPinned: (jobId: string, pinned: boolean) => Promise<CachedOutputSummary | null>;
  deleteCachedOutput: (jobId: string) => Promise<void>;
  pruneCachedMediaBlobs: (jobIds: string[]) => Promise<{ prunedCount: number; freedBytes: number }>;
  clearAllCachedMedia: (options?: { keepPinned?: boolean }) => Promise<{ prunedCount: number; freedBytes: number }>;
  computeStorageUsage: (limitMb: number) => Promise<StorageUsageStats>;
  normalizeImageBlob: (
    blob: Blob,
    options?: Partial<ReturnType<typeof resolveImageNormalizeOptions>>,
  ) => Promise<PreparedImage>;
  blobToDataUri: (blob: Blob) => Promise<string>;
  blobToVisionDataUri: (blob: Blob, maxDim?: number) => Promise<string>;
  createTinyThumbDataUri: (blob: Blob, maxDim?: number) => Promise<string | undefined>;
  enhancePrompt: typeof enhancePromptWithVisionLlm;
  createProviderClient: (
    settings: Pick<ExtensionSettings, 'apiBaseUrl' | 'apiKey'>,
  ) => ProviderClient;
  notifyUi: (event: {
    areas: AgentChangeArea[];
    focus?: AgentFocusHint;
    toast?: string;
  }) => void;
}

export function createDefaultAgentCommandDeps(
  notifyUi: AgentCommandDeps['notifyUi'],
): AgentCommandDeps {
  return {
    loadSettings,
    saveSettings,
    loadComposeDraft,
    saveComposeDraft,
    listTrayItems,
    getTrayItem,
    saveTrayItem,
    setTrayItemPinned,
    deleteTrayItem,
    clearTrayItems,
    listJobRecords,
    saveJobRecord,
    saveJobRecordsBatch,
    deleteJobRecord,
    listCachedOutputSummaries,
    getCachedOutputBlobs,
    saveCachedMediaBlob,
    setCachedOutputPinned,
    deleteCachedOutput,
    pruneCachedMediaBlobs,
    clearAllCachedMedia,
    computeStorageUsage,
    normalizeImageBlob,
    blobToDataUri,
    blobToVisionDataUri,
    createTinyThumbDataUri,
    enhancePrompt: enhancePromptWithVisionLlm,
    createProviderClient: (settings) => new ProviderClient(settings),
    notifyUi,
  };
}

export const ALLOWED_AGENT_METHODS = new Set<string>([
  'splicy.status',
  'splicy.runtimes',
  'tray.list',
  'tray.add',
  'tray.pin',
  'tray.delete',
  'tray.clear_unused',
  'studio.get_draft',
  'studio.set_draft',
  'studio.enhance_prompt',
  'studio.quote',
  'studio.submit',
  'jobs.list',
  'jobs.get',
  'jobs.pin',
  'jobs.reuse',
  'jobs.delete',
  'jobs.export',
  'storage.stats',
  'storage.update_settings',
  'storage.prune',
  'data.export_history',
  'data.import_history',
  'ui.focus',
]);

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function serializeTrayItem(item: MediaTrayItem): Record<string, unknown> {
  return {
    id: item.id,
    label: item.label,
    mimeType: item.mimeType,
    width: item.width,
    height: item.height,
    bytes: item.bytes,
    captureKind: item.captureKind,
    addedAt: item.addedAt,
    pinned: Boolean(item.pinned),
  };
}

function serializeJob(
  job: ProviderJob,
  cacheSummary?: CachedOutputSummary,
): Record<string, unknown> {
  return {
    jobId: job.jobId,
    requestId: job.requestId ?? null,
    modality: job.modality,
    mode: job.mode ?? null,
    prompt: job.prompt,
    idea: job.idea ?? null,
    seed: job.seed ?? null,
    status: job.status,
    progress: job.progress ?? null,
    duration: job.duration ?? null,
    canvas: job.canvas ?? null,
    outputUrl: job.outputUrl ?? null,
    previewUrl: job.previewUrl ?? null,
    errorCode: job.errorCode ?? null,
    error: job.error ?? null,
    createdAt: job.createdAt ?? null,
    updatedAt: job.updatedAt ?? null,
    expiresAt: job.expiresAt ?? null,
    source: job.source ?? 'remote',
    cached: Boolean(cacheSummary?.hasMedia),
    pinned: Boolean(cacheSummary?.pinned),
    cachedBytes: cacheSummary?.bytes ?? 0,
  };
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function parseImageDataUri(dataUri: string): { mimeType: string; bytes: Uint8Array } {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUri.trim());
  if (!match) {
    throw new AgentRpcError(
      RPC_INVALID_PARAMS,
      'Invalid dataUri. Expected base64 data:image/<type>;base64,... string.',
    );
  }
  const mimeType = match[1].toLowerCase();
  const estimatedBytes = Math.floor((match[2].replace(/\s+/g, '').length * 3) / 4);
  if (estimatedBytes > MAX_TRAY_ADD_BYTES) {
    throw new AgentRpcError(
      RPC_PAYLOAD_TOO_LARGE,
      `Image exceeds maximum bridge size (${Math.round(MAX_TRAY_ADD_BYTES / (1024 * 1024))} MiB).`,
    );
  }
  const bytes = decodeBase64ToBytes(match[2]);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_TRAY_ADD_BYTES) {
    throw new AgentRpcError(RPC_INVALID_PARAMS, 'Decoded image payload is empty or oversized.');
  }
  return { mimeType, bytes };
}

function createModalityClient(
  settings: ExtensionSettings,
  deps: AgentCommandDeps,
  modality: Modality,
): ProviderClient {
  const creds = resolveModalityEndpoint(settings, modality);
  return deps.createProviderClient(creds);
}

function getDistinctConfiguredClients(
  settings: ExtensionSettings,
  deps: AgentCommandDeps,
): Array<{ modality: Modality; client: ProviderClient; origin: string | null }> {
  const out: Array<{ modality: Modality; client: ProviderClient; origin: string | null }> = [];
  const vidClient = createModalityClient(settings, deps, 'video');
  if (vidClient.isConfigured()) {
    out.push({
      modality: 'video',
      client: vidClient,
      origin: endpointOriginFromSettings(settings, 'video'),
    });
  }
  const imgClient = createModalityClient(settings, deps, 'image');
  if (imgClient.isConfigured() && !areVideoAndImageSameEndpoint(settings)) {
    out.push({
      modality: 'image',
      client: imgClient,
      origin: endpointOriginFromSettings(settings, 'image'),
    });
  }
  return out;
}

function requireConfiguredClient(
  settings: ExtensionSettings,
  deps: AgentCommandDeps,
  modality: Modality = 'video',
): ProviderClient {
  const client = createModalityClient(settings, deps, modality);
  if (!client.isConfigured()) {
    const label = modality === 'image' ? 'Pic' : 'Vid';
    throw new AgentRpcError(
      RPC_NOT_CONFIGURED,
      `Splicy ${label} API endpoint and token are not configured yet. Configure them in Splicy Settings → API → ${label}.`,
    );
  }
  return client;
}

function resolveCanvasForDraft(draft: ComposeDraftState): [number, number] {
  const aspect: AspectPreset =
    draft.modality === 'video' ? draft.videoAspect : draft.imageAspect;
  return CANVAS_BY_ASPECT[aspect] ?? CANVAS_BY_ASPECT['9:16'];
}

function mergeRemoteJob(
  existing: ProviderJob | undefined,
  incoming: ProviderJob,
  endpointOrigin: string | null,
): ProviderJob {
  if (!existing) {
    return {
      ...incoming,
      source: incoming.source ?? 'remote',
      endpointOrigin: incoming.endpointOrigin ?? endpointOrigin,
    };
  }
  return {
    ...existing,
    ...incoming,
    prompt:
      incoming.prompt && incoming.prompt !== '[purged]'
        ? incoming.prompt
        : existing.prompt || incoming.prompt,
    idea: incoming.idea ?? existing.idea ?? null,
    seed: incoming.seed ?? existing.seed ?? null,
    source: existing.source ?? incoming.source ?? 'remote',
    endpointOrigin: existing.endpointOrigin ?? incoming.endpointOrigin ?? endpointOrigin,
    inputRefs: existing.inputRefs ?? incoming.inputRefs ?? null,
  };
}

function endpointOriginFromSettings(
  settings: ExtensionSettings,
  modality: Modality = 'video',
): string | null {
  try {
    const base = resolveModalityEndpoint(settings, modality).apiBaseUrl;
    return base ? new URL(base).origin : null;
  } catch {
    return null;
  }
}

function clearTrayIdFromDraft(draft: ComposeDraftState, trayId: string): ComposeDraftState {
  return {
    ...draft,
    fl2va: {
      firstFrameId: draft.fl2va.firstFrameId === trayId ? null : draft.fl2va.firstFrameId,
      lastFrameId: draft.fl2va.lastFrameId === trayId ? null : draft.fl2va.lastFrameId,
      refSlots: [
        draft.fl2va.refSlots[0] === trayId ? null : draft.fl2va.refSlots[0],
        draft.fl2va.refSlots[1] === trayId ? null : draft.fl2va.refSlots[1],
      ],
    },
    ref2va: {
      slots: [
        draft.ref2va.slots[0] === trayId ? null : draft.ref2va.slots[0],
        draft.ref2va.slots[1] === trayId ? null : draft.ref2va.slots[1],
        draft.ref2va.slots[2] === trayId ? null : draft.ref2va.slots[2],
      ],
    },
    imageRefs: {
      slots: [
        draft.imageRefs.slots[0] === trayId ? null : draft.imageRefs.slots[0],
        draft.imageRefs.slots[1] === trayId ? null : draft.imageRefs.slots[1],
        draft.imageRefs.slots[2] === trayId ? null : draft.imageRefs.slots[2],
      ],
    },
  };
}

function parseOptionalSeed(seedText: string): number | undefined {
  const trimmed = seedText.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

async function resolveDraftAssignedItems(
  draft: ComposeDraftState,
  deps: AgentCommandDeps,
): Promise<Array<{ role: 'first_frame' | 'last_frame' | 'reference_image'; item: MediaTrayItem }>> {
  const assignments: Array<{ role: 'first_frame' | 'last_frame' | 'reference_image'; id: string }> =
    [];

  if (draft.modality === 'video') {
    if (draft.videoMode === 'fl2va') {
      if (draft.fl2va.firstFrameId) {
        assignments.push({ role: 'first_frame', id: draft.fl2va.firstFrameId });
      }
      if (draft.fl2va.lastFrameId) {
        assignments.push({ role: 'last_frame', id: draft.fl2va.lastFrameId });
      }
      for (const id of draft.fl2va.refSlots) {
        if (id) assignments.push({ role: 'reference_image', id });
      }
    } else if (draft.videoMode === 'ref2va') {
      for (const id of draft.ref2va.slots) {
        if (id) assignments.push({ role: 'reference_image', id });
      }
    }
  } else {
    for (const id of draft.imageRefs.slots) {
      if (id) assignments.push({ role: 'reference_image', id });
    }
  }

  const resolved: Array<{
    role: 'first_frame' | 'last_frame' | 'reference_image';
    item: MediaTrayItem;
  }> = [];
  for (const a of assignments) {
    const item = await deps.getTrayItem(a.id);
    if (!item) {
      throw new AgentRpcError(
        RPC_NOT_FOUND,
        `Assigned tray image "${a.id}" (${a.role}) was not found in the local tray.`,
      );
    }
    resolved.push({ role: a.role, item });
  }
  return resolved;
}

export async function executeAgentCommand(
  method: string,
  rawParams: unknown,
  deps: AgentCommandDeps,
): Promise<unknown> {
  if (!ALLOWED_AGENT_METHODS.has(method)) {
    throw new AgentRpcError(RPC_METHOD_NOT_FOUND, `Unknown or disallowed method: ${method}`);
  }

  const params = asRecord(rawParams);

  // 1) splicy.status — NEVER exposes API keys or bridge tokens
  if (method === 'splicy.status') {
    const [settings, draft, trayItems, localJobs, cacheSummaries] = await Promise.all([
      deps.loadSettings(),
      deps.loadComposeDraft(),
      deps.listTrayItems(),
      deps.listJobRecords(),
      deps.listCachedOutputSummaries(),
    ]);
    const vidClient = createModalityClient(settings, deps, 'video');
    const picClient = createModalityClient(settings, deps, 'image');
    const vidConfigured = vidClient.isConfigured();
    const picConfigured = picClient.isConfigured();
    const configured = vidConfigured || picConfigured;
    const sameEndpoint = areVideoAndImageSameEndpoint(settings);
    const [vidBalance, picBalance] = await Promise.all([
      vidConfigured ? vidClient.getBalance().catch(() => null) : Promise.resolve(null),
      picConfigured && !sameEndpoint ? picClient.getBalance().catch(() => null) : Promise.resolve(null),
    ]);
    const balance = draft.modality === 'image' ? (sameEndpoint ? vidBalance : picBalance) : vidBalance;
    const activeJobsCount = localJobs.filter((j) => !isTerminalStatus(j.status)).length;
    const pinnedJobsCount = cacheSummaries.filter((s) => s.pinned).length;

    return {
      configured,
      endpointHost: shortenEndpointHost(settings.apiBaseUrl || settings.imageApiBaseUrl),
      video: {
        configured: vidConfigured,
        endpointHost: shortenEndpointHost(settings.apiBaseUrl),
        balance: vidBalance,
      },
      image: {
        configured: picConfigured,
        endpointHost: shortenEndpointHost(settings.imageApiBaseUrl),
        balance: sameEndpoint ? vidBalance : picBalance,
      },
      llm: {
        configured: isEnhancerConfigured(settings.enhancer),
        model: settings.enhancer.model,
      },
      enhancerConfigured: isEnhancerConfigured(settings.enhancer),
      bridgeMode: settings.agentBridge.mode,
      allowSubmit: settings.agentBridge.mode === 'allow_submit',
      balance,
      counts: {
        tray: trayItems.length,
        pinnedTray: trayItems.filter((i) => i.pinned).length,
        jobs: localJobs.length,
        activeJobs: activeJobsCount,
        pinnedJobs: pinnedJobsCount,
      },
      draftSummary: {
        modality: draft.modality,
        videoMode: draft.videoMode,
        duration: draft.duration,
        aspect: draft.modality === 'video' ? draft.videoAspect : draft.imageAspect,
        hasPrompt: Boolean(draft.prompt.trim()),
      },
    };
  }

  // 1b) splicy.runtimes
  if (method === 'splicy.runtimes') {
    const settings = await deps.loadSettings();
    const requestedModality: Modality | undefined =
      params.modality === 'image' ? 'image' : params.modality === 'video' ? 'video' : undefined;
    if (requestedModality) {
      const client = requireConfiguredClient(settings, deps, requestedModality);
      const runtimes = await client.listRuntimes();
      return { runtimes };
    }
    const clients = getDistinctConfiguredClients(settings, deps);
    if (clients.length === 0) {
      requireConfiguredClient(settings, deps, 'video');
    }
    const lists = await Promise.all(clients.map((entry) => entry.client.listRuntimes().catch(() => [])));
    return { runtimes: lists.flat() };
  }

  // 2) tray.list
  if (method === 'tray.list') {
    const pinnedOnly = Boolean(params.pinnedOnly);
    const limit =
      typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.max(1, Math.min(200, Math.round(params.limit)))
        : 100;
    const items = await deps.listTrayItems();
    const filtered = pinnedOnly ? items.filter((i) => i.pinned) : items;
    return {
      items: filtered.slice(0, limit).map(serializeTrayItem),
      total: filtered.length,
    };
  }

  // 3) tray.add
  if (method === 'tray.add') {
    const dataUri = typeof params.dataUri === 'string' ? params.dataUri : '';
    if (!dataUri) {
      throw new AgentRpcError(RPC_INVALID_PARAMS, 'Missing required parameter "dataUri".');
    }
    const { mimeType, bytes } = parseImageDataUri(dataUri);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeType });
    const settings = await deps.loadSettings();
    const normOpts = resolveImageNormalizeOptions(settings.storage);
    const prepared = await deps.normalizeImageBlob(blob, normOpts);
    const labelInput = typeof params.label === 'string' ? params.label : undefined;
    const item: MediaTrayItem = {
      id: `img_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      blob: prepared.blob,
      thumbnailBlob: prepared.thumbnailBlob,
      mimeType: prepared.mimeType,
      width: prepared.width,
      height: prepared.height,
      bytes: prepared.bytes,
      label: deriveImageLabel(labelInput, 'Agent'),
      captureKind: 'agent',
      addedAt: Date.now(),
      pinned: Boolean(params.pin),
    };
    await deps.saveTrayItem(item, settings.storage.maxTrayItems);
    deps.notifyUi({
      areas: ['tray', 'storage'],
      toast: `Agent added ${item.label} (${item.width}×${item.height})`,
    });
    return { item: serializeTrayItem(item) };
  }

  // 4) tray.pin
  if (method === 'tray.pin') {
    const id = typeof params.id === 'string' ? params.id.trim() : '';
    if (!id || typeof params.pinned !== 'boolean') {
      throw new AgentRpcError(
        RPC_INVALID_PARAMS,
        'Required parameters: "id" (string) and "pinned" (boolean).',
      );
    }
    const updated = await deps.setTrayItemPinned(id, params.pinned);
    if (!updated) {
      throw new AgentRpcError(RPC_NOT_FOUND, `Tray item "${id}" not found.`);
    }
    deps.notifyUi({ areas: ['tray'] });
    return { item: serializeTrayItem(updated) };
  }

  // 5) tray.delete
  if (method === 'tray.delete') {
    const id = typeof params.id === 'string' ? params.id.trim() : '';
    if (!id) {
      throw new AgentRpcError(RPC_INVALID_PARAMS, 'Missing required parameter "id".');
    }
    await deps.deleteTrayItem(id);
    const draft = await deps.loadComposeDraft();
    const cleaned = clearTrayIdFromDraft(draft, id);
    await deps.saveComposeDraft(cleaned);
    deps.notifyUi({ areas: ['tray', 'draft', 'storage'] });
    return { deleted: true, id };
  }

  // 5b) tray.clear_unused — removes unpinned tray items not assigned in Studio
  if (method === 'tray.clear_unused') {
    const draft = await deps.loadComposeDraft();
    const keepIds = new Set<string>();
    if (draft.fl2va.firstFrameId) keepIds.add(draft.fl2va.firstFrameId);
    if (draft.fl2va.lastFrameId) keepIds.add(draft.fl2va.lastFrameId);
    for (const id of draft.fl2va.refSlots) if (id) keepIds.add(id);
    for (const id of draft.ref2va.slots) if (id) keepIds.add(id);
    for (const id of draft.imageRefs.slots) if (id) keepIds.add(id);

    const removedCount = await deps.clearTrayItems({ keepPinned: true, keepIds });
    deps.notifyUi({
      areas: ['tray', 'storage'],
      toast:
        removedCount > 0
          ? `Agent cleared ${removedCount} unused tray image${removedCount === 1 ? '' : 's'}`
          : undefined,
    });
    return { removedCount, keptAssignedCount: keepIds.size };
  }

  // 6) studio.get_draft
  if (method === 'studio.get_draft') {
    const [draft, trayItems] = await Promise.all([deps.loadComposeDraft(), deps.listTrayItems()]);
    const byId = new Map(trayItems.map((i) => [i.id, serializeTrayItem(i)]));
    return {
      draft,
      canvas: resolveCanvasForDraft(draft),
      assignedItems: {
        fl2va: {
          firstFrame: draft.fl2va.firstFrameId ? byId.get(draft.fl2va.firstFrameId) ?? null : null,
          lastFrame: draft.fl2va.lastFrameId ? byId.get(draft.fl2va.lastFrameId) ?? null : null,
          refSlots: draft.fl2va.refSlots.map((id) => (id ? byId.get(id) ?? null : null)),
        },
        ref2va: draft.ref2va.slots.map((id) => (id ? byId.get(id) ?? null : null)),
        imageRefs: draft.imageRefs.slots.map((id) => (id ? byId.get(id) ?? null : null)),
      },
    };
  }

  // 7) studio.set_draft
  if (method === 'studio.set_draft') {
    const current = await deps.loadComposeDraft();
    const next: ComposeDraftState = {
      ...current,
      fl2va: {
        firstFrameId: current.fl2va.firstFrameId,
        lastFrameId: current.fl2va.lastFrameId,
        refSlots: [...current.fl2va.refSlots] as [string | null, string | null],
      },
      ref2va: { slots: [...current.ref2va.slots] as [string | null, string | null, string | null] },
      imageRefs: {
        slots: [...current.imageRefs.slots] as [string | null, string | null, string | null],
      },
    };

    if (params.modality !== undefined) {
      if (params.modality !== 'video' && params.modality !== 'image') {
        throw new AgentRpcError(RPC_INVALID_PARAMS, 'modality must be "video" or "image".');
      }
      next.modality = params.modality;
    }
    if (params.videoMode !== undefined) {
      if (
        params.videoMode !== 'fl2va' &&
        params.videoMode !== 'ref2va' &&
        params.videoMode !== 'text2va'
      ) {
        throw new AgentRpcError(
          RPC_INVALID_PARAMS,
          'videoMode must be "fl2va", "ref2va", or "text2va".',
        );
      }
      next.videoMode = params.videoMode as VideoMode;
    }
    if (params.idea !== undefined) {
      if (typeof params.idea !== 'string') {
        throw new AgentRpcError(RPC_INVALID_PARAMS, 'idea must be a string.');
      }
      next.idea = params.idea;
    }
    if (params.prompt !== undefined) {
      if (typeof params.prompt !== 'string') {
        throw new AgentRpcError(RPC_INVALID_PARAMS, 'prompt must be a string.');
      }
      next.prompt = params.prompt;
      next.promptSource = params.promptSource === 'ai' ? 'ai' : 'direct';
    }
    if (params.duration !== undefined) {
      const dur = Number(params.duration);
      if (!VIDEO_DURATIONS.includes(dur as VideoDuration)) {
        throw new AgentRpcError(
          RPC_INVALID_PARAMS,
          `duration must be one of ${VIDEO_DURATIONS.join(', ')}.`,
        );
      }
      next.duration = dur as VideoDuration;
    }
    if (params.videoAspect !== undefined) {
      if (params.videoAspect !== '9:16' && params.videoAspect !== '16:9') {
        throw new AgentRpcError(RPC_INVALID_PARAMS, 'videoAspect must be "9:16" or "16:9".');
      }
      next.videoAspect = params.videoAspect;
    }
    if (params.imageAspect !== undefined) {
      if (
        params.imageAspect !== '9:16' &&
        params.imageAspect !== '16:9' &&
        params.imageAspect !== '1:1'
      ) {
        throw new AgentRpcError(
          RPC_INVALID_PARAMS,
          'imageAspect must be "9:16", "16:9", or "1:1".',
        );
      }
      next.imageAspect = params.imageAspect;
    }
    if (params.seed !== undefined) {
      if (params.seed === null || params.seed === '') {
        next.seedText = '';
      } else {
        const n = Number(params.seed);
        if (!Number.isInteger(n) || n < 0) {
          throw new AgentRpcError(RPC_INVALID_PARAMS, 'seed must be a non-negative integer or null.');
        }
        next.seedText = String(n);
      }
    }
    if (params.clearSlots === true) {
      next.fl2va = { firstFrameId: null, lastFrameId: null, refSlots: [null, null] };
      next.ref2va = { slots: [null, null, null] };
      next.imageRefs = { slots: [null, null, null] };
    }

    const idsToValidate = new Set<string>();
    const validateSlotId = (val: unknown, field: string): string | null => {
      if (val === null || val === '') return null;
      if (typeof val !== 'string') {
        throw new AgentRpcError(RPC_INVALID_PARAMS, `${field} must be a tray item ID string or null.`);
      }
      idsToValidate.add(val);
      return val;
    };

    if (params.fl2va && typeof params.fl2va === 'object') {
      const f = params.fl2va as Record<string, unknown>;
      if ('firstFrameId' in f) next.fl2va.firstFrameId = validateSlotId(f.firstFrameId, 'fl2va.firstFrameId');
      if ('lastFrameId' in f) next.fl2va.lastFrameId = validateSlotId(f.lastFrameId, 'fl2va.lastFrameId');
      if (Array.isArray(f.refSlots)) {
        next.fl2va.refSlots = [
          validateSlotId(f.refSlots[0] ?? null, 'fl2va.refSlots[0]'),
          validateSlotId(f.refSlots[1] ?? null, 'fl2va.refSlots[1]'),
        ];
      }
    }
    if (Array.isArray(params.ref2vaSlots)) {
      next.ref2va.slots = [
        validateSlotId(params.ref2vaSlots[0] ?? null, 'ref2vaSlots[0]'),
        validateSlotId(params.ref2vaSlots[1] ?? null, 'ref2vaSlots[1]'),
        validateSlotId(params.ref2vaSlots[2] ?? null, 'ref2vaSlots[2]'),
      ];
    }
    if (Array.isArray(params.imageRefSlots)) {
      next.imageRefs.slots = [
        validateSlotId(params.imageRefSlots[0] ?? null, 'imageRefSlots[0]'),
        validateSlotId(params.imageRefSlots[1] ?? null, 'imageRefSlots[1]'),
        validateSlotId(params.imageRefSlots[2] ?? null, 'imageRefSlots[2]'),
      ];
    }

    for (const id of idsToValidate) {
      const item = await deps.getTrayItem(id);
      if (!item) {
        throw new AgentRpcError(RPC_NOT_FOUND, `Tray item "${id}" does not exist.`);
      }
    }

    await deps.saveComposeDraft(next);
    deps.notifyUi({
      areas: ['draft'],
      focus: params.focus === false ? undefined : { tab: 'studio' },
      toast: 'Agent updated Studio draft',
    });
    return { draft: next, canvas: resolveCanvasForDraft(next) };
  }

  // 8) studio.enhance_prompt
  if (method === 'studio.enhance_prompt') {
    const [settings, draft] = await Promise.all([deps.loadSettings(), deps.loadComposeDraft()]);
    if (!isEnhancerConfigured(settings.enhancer)) {
      throw new AgentRpcError(
        RPC_ENHANCER_NOT_CONFIGURED,
        'Vision prompt enhancer is not configured. Configure it in Splicy Settings → AI.',
      );
    }
    const idea = typeof params.idea === 'string' ? params.idea : draft.idea || draft.prompt;
    const assigned = await resolveDraftAssignedItems(draft, deps);
    const images: EnhancerInputImage[] = [];
    for (const a of assigned) {
      const dataUri = await deps.blobToVisionDataUri(a.item.blob, VISION_MAX_PX);
      images.push({ role: a.role, dataUri });
    }
    const enhanced = await deps.enhancePrompt({
      settings: settings.enhancer,
      modality: draft.modality,
      videoMode: draft.videoMode,
      duration: draft.duration,
      brief: idea,
      images,
    });
    const applyToDraft = params.applyToDraft !== false;
    if (applyToDraft) {
      const nextDraftForSig: ComposeDraftState = { ...draft, idea };
      const next: ComposeDraftState = {
        ...nextDraftForSig,
        prompt: enhanced,
        promptSource: 'ai',
        draftedSig: buildIdeaSignature(nextDraftForSig),
      };
      await deps.saveComposeDraft(next);
      deps.notifyUi({ areas: ['draft'], toast: 'Agent enhanced Studio prompt' });
    }
    return { prompt: enhanced, appliedToDraft: applyToDraft };
  }

  // 9) studio.quote
  if (method === 'studio.quote') {
    const [settings, draft] = await Promise.all([deps.loadSettings(), deps.loadComposeDraft()]);
    const client = requireConfiguredClient(settings, deps, draft.modality);
    const canvas = resolveCanvasForDraft(draft);
    const payload =
      draft.modality === 'video'
        ? {
            version: 1,
            requestId: 'agent_quote_preview',
            modality: 'video',
            spec: {
              mode: draft.videoMode,
              duration: draft.duration,
              prompt: draft.prompt || 'preview',
              canvas,
            },
          }
        : {
            version: 1,
            requestId: 'agent_quote_preview',
            modality: 'image',
            spec: {
              prompt: draft.prompt || 'preview',
              canvas,
            },
          };
    const quote = await client.quoteJob(payload);
    return { quote, modality: draft.modality, mode: draft.modality === 'video' ? draft.videoMode : null, canvas };
  }

  // 10) studio.submit — STRICTLY GATED BY agentBridge.mode === 'allow_submit'
  if (method === 'studio.submit') {
    const [settings, draft] = await Promise.all([deps.loadSettings(), deps.loadComposeDraft()]);
    if (settings.agentBridge.mode !== 'allow_submit') {
      throw new AgentRpcError(
        RPC_SUBMIT_BLOCKED,
        'Splicy Local Agent Bridge is in "Stage only" mode. Switch to "Allow submit" in Settings → Local Agent to let agents submit jobs, or click Generate in Splicy Studio.',
        { mode: settings.agentBridge.mode },
      );
    }

    const client = requireConfiguredClient(settings, deps, draft.modality);
    const prompt = (typeof params.prompt === 'string' ? params.prompt : draft.prompt).trim();
    if (!prompt) {
      throw new AgentRpcError(
        RPC_INVALID_PARAMS,
        'Prompt is empty. Set a prompt with studio.set_draft or pass "prompt" to studio.submit.',
      );
    }

    const assigned = await resolveDraftAssignedItems(draft, deps);
    if (draft.modality === 'video' && draft.videoMode === 'fl2va') {
      const hasFirst = assigned.some((a) => a.role === 'first_frame');
      if (!hasFirst) {
        throw new AgentRpcError(
          RPC_INVALID_PARAMS,
          'FL2VA video mode requires at least a firstFrameId assigned in Studio.',
        );
      }
    }
    if (draft.modality === 'video' && draft.videoMode === 'ref2va' && assigned.length === 0) {
      throw new AgentRpcError(
        RPC_INVALID_PARAMS,
        'Ref2VA video mode requires at least one reference image assigned in Studio.',
      );
    }

    const canvas = resolveCanvasForDraft(draft);
    const seed = parseOptionalSeed(draft.seedText);
    const submitInputs: SubmitMediaInput[] = [];
    const inputRefs: LocalJobInputRef[] = [];

    for (const a of assigned) {
      const [dataUri, thumbDataUri] = await Promise.all([
        deps.blobToDataUri(a.item.blob),
        deps.createTinyThumbDataUri(a.item.thumbnailBlob ?? a.item.blob),
      ]);
      submitInputs.push({ role: a.role, url: dataUri });
      inputRefs.push({
        role: a.role,
        trayItemId: a.item.id,
        label: a.item.label,
        thumbDataUri,
      });
    }

    const createdJob =
      draft.modality === 'video'
        ? await client.submitVideoJob({
            mode: draft.videoMode,
            duration: draft.duration,
            canvas,
            prompt,
            seed,
            inputs: submitInputs,
          })
        : await client.submitImageJob({
            canvas,
            prompt,
            seed,
            references: submitInputs,
          });

    const enriched: ProviderJob = {
      ...createdJob,
      prompt: createdJob.prompt || prompt,
      idea: draft.idea || null,
      seed: createdJob.seed ?? seed ?? null,
      source: 'local',
      endpointOrigin: endpointOriginFromSettings(settings, draft.modality),
      inputRefs: inputRefs.length > 0 ? inputRefs : null,
    };

    await deps.saveJobRecord(enriched);
    deps.notifyUi({
      areas: ['jobs', 'balance'],
      focus: { tab: 'history' },
      toast: `Agent submitted ${enriched.modality} job`,
    });
    return { job: serializeJob(enriched) };
  }

  // 11) jobs.list
  if (method === 'jobs.list') {
    const settings = await deps.loadSettings();
    const sync = params.sync !== false;
    const limit =
      typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.max(1, Math.min(100, Math.round(params.limit)))
        : 30;
    const statusFilter = typeof params.status === 'string' ? params.status.trim() : '';
    const modalityFilter: Modality | '' =
      params.modality === 'video' || params.modality === 'image' ? params.modality : '';
    const pinnedOnly = Boolean(params.pinnedOnly);

    const [existingLocal, cacheSummaries] = await Promise.all([
      deps.listJobRecords(),
      deps.listCachedOutputSummaries(),
    ]);
    const mergedMap = new Map<string, ProviderJob>(existingLocal.map((j) => [j.jobId, j]));

    if (sync) {
      const configuredClients = getDistinctConfiguredClients(settings, deps);
      for (const entry of configuredClients) {
        if (modalityFilter && entry.modality !== modalityFilter && !areVideoAndImageSameEndpoint(settings)) {
          continue;
        }
        const remoteJobs = await entry.client.listJobs({ limit }).catch(() => null);
        if (remoteJobs && remoteJobs.length > 0) {
          const toSave: ProviderJob[] = [];
          for (const rj of remoteJobs) {
            const merged = mergeRemoteJob(mergedMap.get(rj.jobId), rj, entry.origin);
            mergedMap.set(merged.jobId, merged);
            toSave.push(merged);
          }
          await deps.saveJobRecordsBatch(toSave);
        }
      }
    }

    const summaryMap = new Map(cacheSummaries.map((s) => [s.jobId, s]));
    let list = Array.from(mergedMap.values()).sort(
      (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0),
    );
    if (statusFilter) list = list.filter((j) => j.status === statusFilter);
    if (modalityFilter) list = list.filter((j) => j.modality === modalityFilter);
    if (pinnedOnly) list = list.filter((j) => Boolean(summaryMap.get(j.jobId)?.pinned));

    return {
      jobs: list.slice(0, limit).map((j) => serializeJob(j, summaryMap.get(j.jobId))),
      total: list.length,
    };
  }

  // 12) jobs.get
  if (method === 'jobs.get') {
    const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : '';
    if (!jobId) {
      throw new AgentRpcError(RPC_INVALID_PARAMS, 'Missing required parameter "jobId".');
    }
    const [settings, localJobs, cacheSummaries] = await Promise.all([
      deps.loadSettings(),
      deps.listJobRecords(),
      deps.listCachedOutputSummaries(),
    ]);
    let job = localJobs.find((j) => j.jobId === jobId);
    const preferredModality: Modality = job?.modality === 'image' ? 'image' : 'video';
    const primaryClient = createModalityClient(settings, deps, preferredModality);
    const fallbackClient = createModalityClient(
      settings,
      deps,
      preferredModality === 'image' ? 'video' : 'image',
    );
    const activeSyncClient = primaryClient.isConfigured()
      ? primaryClient
      : fallbackClient.isConfigured()
        ? fallbackClient
        : null;
    const syncOrigin = primaryClient.isConfigured()
      ? endpointOriginFromSettings(settings, preferredModality)
      : endpointOriginFromSettings(settings, preferredModality === 'image' ? 'video' : 'image');
    const shouldSync = params.sync !== false && Boolean(activeSyncClient) && (!job || !isTerminalStatus(job.status));

    if (shouldSync && activeSyncClient) {
      const fetched = await activeSyncClient.getJob(jobId);
      job = mergeRemoteJob(job, fetched, syncOrigin);
      await deps.saveJobRecord(job);
      deps.notifyUi({ areas: ['jobs'] });
    }
    if (!job) {
      throw new AgentRpcError(RPC_NOT_FOUND, `Job "${jobId}" not found.`);
    }
    const summary = cacheSummaries.find((s) => s.jobId === jobId);
    return { job: serializeJob(job, summary) };
  }

  // 13) jobs.pin
  if (method === 'jobs.pin') {
    const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : '';
    if (!jobId || typeof params.pinned !== 'boolean') {
      throw new AgentRpcError(
        RPC_INVALID_PARAMS,
        'Required parameters: "jobId" (string) and "pinned" (boolean).',
      );
    }
    const [settings, localJobs, cacheSummaries] = await Promise.all([
      deps.loadSettings(),
      deps.listJobRecords(),
      deps.listCachedOutputSummaries(),
    ]);
    let job = localJobs.find((j) => j.jobId === jobId);
    const existingCache = cacheSummaries.find((s) => s.jobId === jobId);

    if (existingCache?.hasMedia) {
      await deps.setCachedOutputPinned(jobId, params.pinned);
    } else if (params.pinned) {
      const targetModality: Modality = job?.modality === 'image' ? 'image' : 'video';
      const client = requireConfiguredClient(settings, deps, targetModality);
      if (!job) {
        job = await client.getJob(jobId);
        await deps.saveJobRecord(job);
      }
      const sourcePath = job.dataUri || job.outputUrl || null;
      if (!sourcePath) {
        throw new AgentRpcError(
          RPC_INVALID_PARAMS,
          `Job "${jobId}" has no downloadable output yet (status: ${job.status}).`,
        );
      }
      const blob = await client.fetchMediaBlob(sourcePath);
      await deps.saveCachedMediaBlob({
        jobId: job.jobId,
        modality: job.modality,
        blob,
        pinned: true,
      });
    } else {
      await deps.setCachedOutputPinned(jobId, false);
    }

    deps.notifyUi({
      areas: ['jobs', 'storage'],
      toast: params.pinned ? `Agent pinned job ${jobId.slice(0, 8)}` : `Agent unpinned job ${jobId.slice(0, 8)}`,
    });
    return { jobId, pinned: params.pinned };
  }

  // 13b) jobs.reuse — loads a job's prompt/mode/duration/aspect/seed & surviving refs into Studio
  if (method === 'jobs.reuse') {
    const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : '';
    if (!jobId) {
      throw new AgentRpcError(RPC_INVALID_PARAMS, 'Missing required parameter "jobId".');
    }
    const [currentDraft, localJobs, trayItems] = await Promise.all([
      deps.loadComposeDraft(),
      deps.listJobRecords(),
      deps.listTrayItems(),
    ]);
    const job = localJobs.find((j) => j.jobId === jobId);
    if (!job) {
      throw new AgentRpcError(RPC_NOT_FOUND, `Job "${jobId}" not found in local history.`);
    }

    const traySet = new Set(trayItems.map((i) => i.id));
    const aspect: AspectPreset =
      job.canvas && job.canvas.length === 2
        ? job.canvas[0] > job.canvas[1]
          ? '16:9'
          : job.canvas[0] === job.canvas[1] && job.modality === 'image'
            ? '1:1'
            : '9:16'
        : '9:16';

    const nextMode: VideoMode =
      job.mode === 'ref2va' || job.mode === 'text2va' || job.mode === 'fl2va'
        ? job.mode
        : currentDraft.videoMode;

    const nextDuration: VideoDuration =
      typeof job.duration === 'number' && VIDEO_DURATIONS.includes(job.duration as VideoDuration)
        ? (job.duration as VideoDuration)
        : currentDraft.duration;

    const next: ComposeDraftState = {
      ...currentDraft,
      modality: job.modality,
      videoMode: job.modality === 'video' ? nextMode : currentDraft.videoMode,
      prompt: job.prompt && job.prompt !== '[purged]' ? job.prompt : currentDraft.prompt,
      idea: job.idea ?? '',
      promptSource: 'direct',
      draftedSig: null,
      duration: nextDuration,
      videoAspect:
        job.modality === 'video'
          ? aspect === '16:9'
            ? '16:9'
            : '9:16'
          : currentDraft.videoAspect,
      imageAspect: job.modality === 'image' ? aspect : currentDraft.imageAspect,
      seedText: typeof job.seed === 'number' ? String(job.seed) : '',
      fl2va: { ...currentDraft.fl2va, refSlots: [...currentDraft.fl2va.refSlots] as [string | null, string | null] },
      ref2va: { slots: [...currentDraft.ref2va.slots] as [string | null, string | null, string | null] },
      imageRefs: { slots: [...currentDraft.imageRefs.slots] as [string | null, string | null, string | null] },
    };

    const survivingRefs = (job.inputRefs ?? []).filter((r) => traySet.has(r.trayItemId));
    if (survivingRefs.length > 0) {
      if (job.modality === 'video' && nextMode === 'fl2va') {
        const first = survivingRefs.find((r) => r.role === 'first_frame')?.trayItemId ?? null;
        const last = survivingRefs.find((r) => r.role === 'last_frame')?.trayItemId ?? null;
        const extras = survivingRefs
          .filter((r) => r.role === 'reference_image')
          .map((r) => r.trayItemId);
        next.fl2va = {
          firstFrameId: first,
          lastFrameId: last,
          refSlots: [extras[0] ?? null, extras[1] ?? null],
        };
      } else if (job.modality === 'video' && nextMode === 'ref2va') {
        const refs = survivingRefs.map((r) => r.trayItemId);
        next.ref2va = { slots: [refs[0] ?? null, refs[1] ?? null, refs[2] ?? null] };
      } else if (job.modality === 'image') {
        const refs = survivingRefs.map((r) => r.trayItemId);
        next.imageRefs = { slots: [refs[0] ?? null, refs[1] ?? null, refs[2] ?? null] };
      }
    }

    await deps.saveComposeDraft(next);
    deps.notifyUi({
      areas: ['draft'],
      focus: { tab: 'studio' },
      toast: `Agent loaded job ${jobId.slice(0, 8)} into Studio`,
    });
    return {
      draft: next,
      restoredRefsCount: survivingRefs.length,
    };
  }

  // 14) jobs.delete
  if (method === 'jobs.delete') {
    const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : '';
    if (!jobId) {
      throw new AgentRpcError(RPC_INVALID_PARAMS, 'Missing required parameter "jobId".');
    }
    const deleteRemote = Boolean(params.deleteRemote);
    if (deleteRemote) {
      const [settings, localJobs] = await Promise.all([
        deps.loadSettings(),
        deps.listJobRecords(),
      ]);
      const localJob = localJobs.find((j) => j.jobId === jobId);
      const targetModality: Modality = localJob?.modality === 'image' ? 'image' : 'video';
      const client = createModalityClient(settings, deps, targetModality);
      if (client.isConfigured()) {
        await client.deleteJob(jobId).catch(() => {});
      }
    }
    await Promise.all([deps.deleteJobRecord(jobId), deps.deleteCachedOutput(jobId)]);
    deps.notifyUi({ areas: ['jobs', 'storage'] });
    return { deleted: true, jobId, deleteRemote };
  }

  // 15) jobs.export — returns media bytes for local bridge to save to disk
  if (method === 'jobs.export') {
    const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : '';
    if (!jobId) {
      throw new AgentRpcError(RPC_INVALID_PARAMS, 'Missing required parameter "jobId".');
    }
    const [settings, localJobs, cached] = await Promise.all([
      deps.loadSettings(),
      deps.listJobRecords(),
      deps.getCachedOutputBlobs(jobId),
    ]);
    let job = localJobs.find((j) => j.jobId === jobId);
    let blob: Blob | null = cached?.blob ?? null;

    if (!blob) {
      const targetModality: Modality = job?.modality === 'image' ? 'image' : 'video';
      const client = requireConfiguredClient(settings, deps, targetModality);
      if (!job) {
        job = await client.getJob(jobId);
      }
      const sourcePath = job.dataUri || job.outputUrl || null;
      if (!sourcePath) {
        throw new AgentRpcError(
          RPC_INVALID_PARAMS,
          `Job "${jobId}" has no downloadable media output yet.`,
        );
      }
      blob = await client.fetchMediaBlob(sourcePath);
    }

    if (blob.size > MAX_EXPORT_BYTES) {
      throw new AgentRpcError(
        RPC_PAYLOAD_TOO_LARGE,
        `Output exceeds bridge export cap (${Math.round(MAX_EXPORT_BYTES / (1024 * 1024))} MiB). Export from Splicy Settings → Export & Backup instead.`,
      );
    }

    const modality: Modality = job?.modality ?? (blob.type.startsWith('image/') ? 'image' : 'video');
    const mimeType = blob.type || (modality === 'image' ? 'image/png' : 'video/mp4');
    const filename = buildExportFilename(jobId, modality, mimeType, job);
    const dataBase64 = await blobToBase64(blob);
    return {
      jobId,
      modality,
      filename,
      mimeType,
      bytes: blob.size,
      dataBase64,
    };
  }

  // 16) storage.stats — local disk usage, current StorageSettings, and prunePlan
  if (method === 'storage.stats') {
    const [settings, localJobs, cacheSummaries] = await Promise.all([
      deps.loadSettings(),
      deps.listJobRecords(),
      deps.listCachedOutputSummaries(),
    ]);
    const usage = await deps.computeStorageUsage(settings.storage.cacheLimitMb);
    const jobsById = new Map(localJobs.map((j) => [j.jobId, j]));
    const prunePlan = planCachePrune({
      summaries: cacheSummaries,
      jobsById,
      limitMb: settings.storage.cacheLimitMb,
      warnThresholdPct: settings.storage.warnThresholdPct,
    });
    return {
      usage,
      settings: settings.storage,
      prunePlan,
    };
  }

  // 17) storage.update_settings — update clamped Storage/Media settings (NEVER touches secrets or agentBridge mode)
  if (method === 'storage.update_settings') {
    const settings = await deps.loadSettings();
    const patch: Partial<StorageSettings> = {};

    if (params.imagePreset !== undefined) {
      if (
        params.imagePreset !== 'compact' &&
        params.imagePreset !== 'balanced' &&
        params.imagePreset !== 'high' &&
        params.imagePreset !== 'custom'
      ) {
        throw new AgentRpcError(
          RPC_INVALID_PARAMS,
          'imagePreset must be "compact", "balanced", "high", or "custom".',
        );
      }
      patch.imagePreset = params.imagePreset;
    }
    if (params.imageMaxDimension !== undefined) patch.imageMaxDimension = Number(params.imageMaxDimension);
    if (params.imageQualityPct !== undefined) patch.imageQualityPct = Number(params.imageQualityPct);
    if (params.maxTrayItems !== undefined) patch.maxTrayItems = Number(params.maxTrayItems);
    if (params.cacheLimitMb !== undefined) patch.cacheLimitMb = Number(params.cacheLimitMb);
    if (params.warnThresholdPct !== undefined) patch.warnThresholdPct = Number(params.warnThresholdPct);
    if (params.prunePolicy !== undefined) {
      if (params.prunePolicy !== 'ask' && params.prunePolicy !== 'auto') {
        throw new AgentRpcError(RPC_INVALID_PARAMS, 'prunePolicy must be "ask" or "auto".');
      }
      patch.prunePolicy = params.prunePolicy;
    }
    if (typeof params.autoCacheNewOutputs === 'boolean') {
      patch.autoCacheNewOutputs = params.autoCacheNewOutputs;
    }
    if (typeof params.cacheRemoteOnPlay === 'boolean') {
      patch.cacheRemoteOnPlay = params.cacheRemoteOnPlay;
    }
    if (typeof params.includeHistoryJsonOnExport === 'boolean') {
      patch.includeHistoryJsonOnExport = params.includeHistoryJsonOnExport;
    }
    if (typeof params.syncRemoteHistory === 'boolean') {
      patch.syncRemoteHistory = params.syncRemoteHistory;
    }
    if (params.remoteHistoryLimit !== undefined) {
      patch.remoteHistoryLimit = Number(params.remoteHistoryLimit);
    }

    const hydrated = hydrateStorageSettings({ ...settings.storage, ...patch });
    await deps.saveSettings({ ...settings, storage: hydrated });
    const usage = await deps.computeStorageUsage(hydrated.cacheLimitMb);
    deps.notifyUi({
      areas: ['settings', 'storage'],
      toast: `Agent updated storage settings (cache cap: ${hydrated.cacheLimitMb > 0 ? `${hydrated.cacheLimitMb} MB` : 'Off'})`,
    });
    return { settings: hydrated, usage };
  }

  // 18) storage.prune — safely reclaim local cached blobs while preserving pinned items & history metadata
  if (method === 'storage.prune') {
    const [settings, localJobs, cacheSummaries] = await Promise.all([
      deps.loadSettings(),
      deps.listJobRecords(),
      deps.listCachedOutputSummaries(),
    ]);

    let result: { prunedCount: number; freedBytes: number };
    const summaryMap = new Map(cacheSummaries.map((s) => [s.jobId, s]));

    if (Array.isArray(params.jobIds)) {
      const requested = params.jobIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
      const allowPinned = params.includePinned === true;
      const filtered = allowPinned
        ? requested
        : requested.filter((id) => !summaryMap.get(id)?.pinned);
      result = await deps.pruneCachedMediaBlobs(filtered);
    } else if (params.clearAllUnpinned === true) {
      result = await deps.clearAllCachedMedia({ keepPinned: true });
    } else if (typeof params.olderThanDays === 'number' && Number.isFinite(params.olderThanDays)) {
      const jobsById = new Map(localJobs.map((j) => [j.jobId, j]));
      const modality =
        params.modality === 'video' || params.modality === 'image' ? params.modality : 'all';
      const candidates = selectCachedOutputsByAge({
        summaries: cacheSummaries,
        jobsById,
        olderThanDays: Math.max(0, params.olderThanDays),
        includePinned: false,
        modality,
      });
      result = await deps.pruneCachedMediaBlobs(candidates.map((c) => c.jobId));
    } else {
      // Default: reclaim oldest unpinned outputs until under configured cacheLimitMb
      const jobsById = new Map(localJobs.map((j) => [j.jobId, j]));
      const plan = planCachePrune({
        summaries: cacheSummaries,
        jobsById,
        limitMb: settings.storage.cacheLimitMb,
        warnThresholdPct: settings.storage.warnThresholdPct,
      });
      result = await deps.pruneCachedMediaBlobs(plan.candidates.map((c) => c.jobId));
    }

    const usage = await deps.computeStorageUsage(settings.storage.cacheLimitMb);
    deps.notifyUi({
      areas: ['storage'],
      toast:
        result.prunedCount > 0
          ? `Agent pruned ${result.prunedCount} cached file${result.prunedCount === 1 ? '' : 's'} (${formatBytes(result.freedBytes)} freed)`
          : undefined,
    });
    return { ...result, usage };
  }

  // 19) data.export_history — portable history JSON backup (zero secrets)
  if (method === 'data.export_history') {
    const jobs = await deps.listJobRecords();
    const jsonText = buildHistoryBackupJson(jobs);
    return {
      jobCount: jobs.length,
      filename: 'splicy-history.json',
      jsonText,
    };
  }

  // 20) data.import_history — merge history JSON backup into local job records
  if (method === 'data.import_history') {
    const jsonText = typeof params.jsonText === 'string' ? params.jsonText : '';
    if (!jsonText.trim()) {
      throw new AgentRpcError(RPC_INVALID_PARAMS, 'Missing required parameter "jsonText".');
    }
    let imported: ProviderJob[];
    try {
      imported = parseHistoryBackupJson(jsonText);
    } catch (err) {
      throw new AgentRpcError(
        RPC_INVALID_PARAMS,
        err instanceof Error ? err.message : 'Invalid Splicy history backup JSON.',
      );
    }
    if (imported.length > 0) {
      await deps.saveJobRecordsBatch(imported);
      deps.notifyUi({
        areas: ['jobs', 'storage'],
        toast: `Agent imported ${imported.length} history record${imported.length === 1 ? '' : 's'}`,
      });
    }
    return { importedCount: imported.length };
  }

  // 21) ui.focus
  if (method === 'ui.focus') {
    const tab =
      params.tab === 'studio' || params.tab === 'images' || params.tab === 'history'
        ? params.tab
        : undefined;
    const jobId = typeof params.jobId === 'string' && params.jobId.trim() ? params.jobId.trim() : undefined;
    deps.notifyUi({
      areas: [],
      focus: { tab: tab ?? (jobId ? 'history' : undefined), jobId },
    });
    return { focused: true, tab: tab ?? (jobId ? 'history' : null), jobId: jobId ?? null };
  }

  throw new AgentRpcError(RPC_METHOD_NOT_FOUND, `Unknown method: ${method}`);
}
