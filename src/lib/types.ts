export type Modality = 'video' | 'image';
export type VideoMode = 'fl2va' | 'ref2va' | 'text2va';
export type VideoDuration = 1 | 3 | 5 | 7 | 10;
export type AspectPreset = '9:16' | '16:9' | '1:1';
export type InputRole = 'first_frame' | 'last_frame' | 'reference_image';
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed';
export type JobStage =
  | 'queued'
  | 'dispatched'
  | 'running'
  | 'uploading'
  | 'screening'
  | 'completed'
  | 'failed';
export type LiveConnectionState = 'live' | 'fallback' | 'connecting' | 'idle' | 'disconnected';

export type CaptureOriginKind =
  | 'context_fetch'
  | 'page_fetch'
  | 'viewport_crop'
  | 'local_upload'
  | 'paste'
  | 'generated'
  | 'agent';

export type ImageNormalizationPreset = 'compact' | 'balanced' | 'high' | 'custom';
export type CachePrunePolicy = 'ask' | 'auto';

export interface StorageSettings {
  /** Image compression preset applied when adding reference images to the local tray. */
  imagePreset: ImageNormalizationPreset;
  /** Used when imagePreset === 'custom' (512..2048 px max edge). */
  imageMaxDimension: number;
  /** Used when imagePreset === 'custom' (55..95 percent JPEG/WebP quality). */
  imageQualityPct: number;
  /** Maximum unpinned reference images kept in the local tray (pinned items are exempt). */
  maxTrayItems: number;
  /** Soft cap in MiB for locally cached generated videos & images (0 disables output caching). */
  cacheLimitMb: number;
  /** Show warning notice when cached media reaches this percentage of cacheLimitMb. */
  warnThresholdPct: number;
  /** 'ask' notifies and lets user export/prune; 'auto' silently reclaims oldest unpinned items. */
  prunePolicy: CachePrunePolicy;
  /** Automatically cache completed outputs submitted from this Splicy instance. */
  autoCacheNewOutputs: boolean;
  /** Save remote history videos locally once the user plays them (lazy write-through). */
  cacheRemoteOnPlay: boolean;
  /** Include splicy-history.json metadata alongside exported media files. */
  includeHistoryJsonOnExport: boolean;
  /** Fetch remote job metadata from the connected API on startup / sync. */
  syncRemoteHistory: boolean;
  /** Maximum remote jobs to fetch per sync (metadata only, never auto-downloads remote videos). */
  remoteHistoryLimit: number;
}

export interface MediaTrayItem {
  id: string;
  blob: Blob;
  thumbnailBlob?: Blob;
  mimeType: string;
  width: number;
  height: number;
  bytes: number;
  label: string;
  captureKind: CaptureOriginKind;
  addedAt: number;
  pinned?: boolean;
  /** Optional lineage: History job ID that generated this image (when saved from History). */
  sourceJobId?: string;
  /** Optional lineage: webpage or image source URL when captured from the browser. */
  sourceUrl?: string;
}

export interface Fl2vaAssignment {
  firstFrameId: string | null;
  lastFrameId: string | null;
  /** Up to 2 optional extra reference images supported by FL2VA. */
  refSlots: [string | null, string | null];
}

export interface RefSlotsAssignment {
  slots: [string | null, string | null, string | null];
}

export interface ComposeDraftState {
  modality: Modality;
  videoMode: VideoMode;
  /** True = Multimodal AI Auto-Enhance mode (chat-style quick idea -> auto LLM + gen). False = Direct Prompt craft mode. */
  autoEnhance?: boolean;
  idea: string;
  prompt: string;
  promptSource: 'direct' | 'ai';
  draftedSig: string | null;
  duration: VideoDuration;
  videoAspect: '9:16' | '16:9';
  imageAspect: AspectPreset;
  seedText: string;
  fl2va: Fl2vaAssignment;
  ref2va: RefSlotsAssignment;
  imageRefs: RefSlotsAssignment;
}

export type PromptGuideMode = 'fl2va' | 'ref2va' | 'text2va' | 'image';

export interface PromptGuidesByMode {
  fl2va: string;
  ref2va: string;
  text2va: string;
  image: string;
}

export interface EnhancerSettings {
  endpointUrl: string;
  apiKey: string;
  model: string;
  maxTokens: number;
  temperature: number;
  /** Legacy / FL2VA system prompt (kept in sync with promptGuides.fl2va). */
  systemPrompt: string;
  /** Per-mode prompt guides used for FL2VA, Ref2VA, Text2VA, and Pic/Img2Img. */
  promptGuides?: PromptGuidesByMode;
}

export type AgentBridgeMode = 'stage_only' | 'allow_submit';
export type AgentBridgeStatus =
  | 'disabled'
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'auth_error';

export interface AgentBridgeSettings {
  /** Opt-in only; OFF by default (zero localhost traffic until enabled). */
  enabled: boolean;
  /** Loopback port on 127.0.0.1 only (1024..65535). */
  port: number;
  /** High-entropy pairing token shared with the local splicy-mcp bridge. */
  token: string;
  /** 'stage_only' (safe default) blocks billable studio.submit; 'allow_submit' enables it. */
  mode: AgentBridgeMode;
}

export interface AgentBridgeRuntimeState {
  status: AgentBridgeStatus;
  connectedAt?: number | null;
  lastError?: string | null;
  lastCommand?: string | null;
  lastCommandAt?: number | null;
}

export interface EndpointCredentials {
  apiBaseUrl: string;
  apiKey: string;
}

export interface ExtensionSettings {
  /** Video generation API base URL & Bearer token. */
  apiBaseUrl: string;
  apiKey: string;
  /** Independent Pic / Image generation API base URL & Bearer token. */
  imageApiBaseUrl: string;
  imageApiKey: string;
  sessionOnlyKey: boolean;
  /** Show confirmation popup before destructive actions such as deleting images or jobs (default true). */
  confirmBeforeDelete?: boolean;
  /** Vision / Prompt Enhancer LLM API settings. */
  enhancer: EnhancerSettings;
  storage: StorageSettings;
  agentBridge: AgentBridgeSettings;
}

export interface RuntimeProfile {
  runtime: string;
  modality?: Modality;
  name?: string;
  durations?: number[];
  canvases?: Array<[number, number]>;
}

export interface ProviderBalance {
  displayText: string;
  balanceMicro?: number;
  credits?: number;
}

export interface ProviderQuote {
  displayText: string;
  amountMicro?: number;
  credits?: number;
}

export interface JobOutputReceipt {
  role: string;
  downloadUrl?: string;
  downloadUrlExpiresAt?: number;
  dataUri?: string;
  contentType?: string;
}

export interface LocalJobInputRef {
  role: InputRole;
  trayItemId: string;
  label: string;
  thumbDataUri?: string;
}

export interface ProviderJob {
  jobId: string;
  requestId?: string;
  modality: Modality;
  mode?: string | null;
  prompt: string;
  idea?: string | null;
  seed?: number | null;
  status: JobStatus;
  /** Optional granular lifecycle phase (`dispatched`, `uploading`, `screening`, etc.). */
  stage?: JobStage | null;
  progress?: number | null;
  duration?: number | null;
  /** Optional provider-supplied expected generation seconds hint. */
  estimatedSeconds?: number | null;
  canvas?: [number, number] | null;
  outputUrl?: string | null;
  previewUrl?: string | null;
  dataUri?: string | null;
  outputs?: JobOutputReceipt[] | null;
  errorCode?: string | null;
  error?: string | null;
  createdAt?: number;
  updatedAt?: number;
  /** Epoch ms when active execution started (normalized from startedAt / inferenceStartedAt or client-observed fallback). */
  startedAt?: number | null;
  /** Epoch ms when job reached a terminal state (normalized from completedAt / finishedAt). */
  completedAt?: number | null;
  /** Optional server epoch ms from the latest response/WS event for clock-skew compensation. */
  serverTime?: number | null;
  /** Computed offset (`serverTime - Date.now()`) at receipt time so live elapsed timers stay skew-free. */
  serverClockOffsetMs?: number | null;
  expiresAt?: number | null;
  /** Tracks whether this job was submitted locally in Splicy or synced from remote history. */
  source?: 'local' | 'remote';
  /** Origin of the endpoint where this job ran (helps distinguish multi-endpoint history). */
  endpointOrigin?: string | null;
  /** Lightweight local reference lineage (IDs + tiny thumbnails) for local Remix/Reuse. */
  inputRefs?: LocalJobInputRef[] | null;
}

export interface CachedOutputSummary {
  jobId: string;
  modality: Modality;
  hasMedia: boolean;
  hasPoster: boolean;
  mimeType: string;
  bytes: number;
  posterBytes: number;
  cachedAt: number;
  lastAccessedAt: number;
  pinned: boolean;
}

export interface CachedOutputBlobRecord {
  jobId: string;
  blob: Blob | null;
  posterBlob: Blob | null;
}

export interface StorageUsageStats {
  trayBytes: number;
  trayCount: number;
  pinnedTrayCount: number;
  videoCacheBytes: number;
  videoCacheCount: number;
  imageCacheBytes: number;
  imageCacheCount: number;
  posterBytes: number;
  pinnedMediaCount: number;
  pinnedMediaBytes: number;
  jobRecordCount: number;
  /** Total media cache bytes counted against the user's cacheLimitMb (videos + images). */
  mediaCacheBytes: number;
  /** Total local bytes across tray refs + cached outputs + posters. */
  totalLocalBytes: number;
  limitBytes: number;
  usagePct: number;
  browserUsageBytes?: number;
  browserQuotaBytes?: number;
  isPersisted?: boolean;
}

export interface PruneCandidate {
  jobId: string;
  modality: Modality;
  bytes: number;
  mimeType: string;
  prompt: string;
  createdAt: number;
  lastAccessedAt: number;
  /** True when the remote server copy is already past expiresAt (or unavailable). */
  serverExpired: boolean;
}

export interface PrunePlan {
  status: 'disabled' | 'ok' | 'warning' | 'over_limit';
  mediaCacheBytes: number;
  limitBytes: number;
  usagePct: number;
  overageBytes: number;
  candidates: PruneCandidate[];
  reclaimableBytes: number;
  serverExpiredCount: number;
  pinnedExceedsLimit: boolean;
}

export type SplicyRuntimeMessage =
  | { type: 'TRAY_UPDATED'; addedId?: string; toast?: string }
  | { type: 'CAPTURE_ERROR'; message: string }
  | { type: 'CAPTURE_DROPPED_URL'; srcUrl: string; label?: string }
  | {
      type: 'PICKER_CAPTURE_RECT';
      rect: { x: number; y: number; width: number; height: number; dpr: number };
      srcUrl?: string;
      label?: string;
    }
  | { type: 'ACTIVE_JOBS_COUNT'; count: number }
  | { type: 'AGENT_BRIDGE_STATUS'; state: AgentBridgeRuntimeState }
  | { type: 'AGENT_BRIDGE_GET_STATUS' }
  | { type: 'AGENT_BRIDGE_RECONNECT' }
  | {
      type: 'AGENT_STATE_CHANGED';
      areas: Array<'tray' | 'draft' | 'jobs' | 'storage' | 'balance' | 'settings'>;
      focus?: { tab?: 'studio' | 'images' | 'history'; jobId?: string };
      toast?: string;
    };

export const VIDEO_DURATIONS: readonly VideoDuration[] = [1, 3, 5, 7, 10];

export const CANVAS_BY_ASPECT: Record<AspectPreset, [number, number]> = {
  '9:16': [736, 1280],
  '16:9': [1280, 736],
  '1:1': [1024, 1024],
};

export function isTerminalStatus(status: string | undefined | null): boolean {
  return status === 'completed' || status === 'failed';
}
