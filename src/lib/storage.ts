import { DEFAULT_STORAGE_SETTINGS, hydrateStorageSettings } from './cache-policy';
import {
  clampMaxTokens,
  clampTemperature,
  DEFAULT_ENHANCER_SETTINGS,
  hydratePromptGuides,
} from './enhancer';
import type {
  AgentBridgeMode,
  AgentBridgeSettings,
  ComposeDraftState,
  EndpointCredentials,
  EnhancerSettings,
  ExtensionSettings,
  Modality,
  ProviderJob,
  StorageSettings,
} from './types';

const KEY_BASE_URL = 'splicy_api_base_url';
const KEY_API_KEY = 'splicy_api_key';
const KEY_IMAGE_BASE_URL = 'splicy_image_api_base_url';
const KEY_IMAGE_API_KEY = 'splicy_image_api_key';
const KEY_SESSION_ONLY = 'splicy_session_only_key';
const KEY_CONFIRM_DELETE = 'splicy_confirm_delete';
const KEY_ENHANCER_CONFIG = 'splicy_enhancer_config';
const KEY_ENHANCER_API_KEY = 'splicy_enhancer_api_key';
const KEY_STORAGE_CONFIG = 'splicy_storage_config';
const KEY_AGENT_BRIDGE_CONFIG = 'splicy_agent_bridge_config';
const KEY_AGENT_BRIDGE_TOKEN = 'splicy_agent_bridge_token';
const KEY_DRAFT = 'splicy_compose_draft';
const KEY_JOBS = 'splicy_jobs_cache';

export const DEFAULT_AGENT_BRIDGE_PORT = 17389;

export const DEFAULT_AGENT_BRIDGE_SETTINGS: AgentBridgeSettings = {
  enabled: false,
  port: DEFAULT_AGENT_BRIDGE_PORT,
  token: '',
  mode: 'stage_only',
};

export function clampBridgePort(port: number): number {
  if (!Number.isFinite(port)) return DEFAULT_AGENT_BRIDGE_PORT;
  const rounded = Math.round(port);
  if (rounded < 1024 || rounded > 65535) return DEFAULT_AGENT_BRIDGE_PORT;
  return rounded;
}

export function hydrateAgentBridgeSettings(
  raw: Partial<Omit<AgentBridgeSettings, 'token'>> | undefined,
  token: string,
): AgentBridgeSettings {
  const mode: AgentBridgeMode = raw?.mode === 'allow_submit' ? 'allow_submit' : 'stage_only';
  return {
    enabled: Boolean(raw?.enabled),
    port: typeof raw?.port === 'number' ? clampBridgePort(raw.port) : DEFAULT_AGENT_BRIDGE_PORT,
    token: token.trim(),
    mode,
  };
}

/**
 * Strictly constructs a loopback WebSocket URL on 127.0.0.1 only.
 * Never permits connecting to non-loopback hosts.
 */
export function buildBridgeWsUrl(port: number): string {
  return `ws://127.0.0.1:${clampBridgePort(port)}`;
}

export function generateBridgeToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `idb_${hex}`;
}

/**
 * Accepts either a raw token string, raw JSON (`{"port":17389,"token":"..."}`),
 * or Base64/Base64URL-encoded JSON pairing payload.
 */
export function parseBridgePairingToken(raw: string): { port?: number; token: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const tryJson = (text: string): { port?: number; token: string } | null => {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const tok =
        typeof parsed.token === 'string'
          ? parsed.token.trim()
          : typeof parsed.key === 'string'
            ? parsed.key.trim()
            : '';
      if (!tok) return null;
      const port =
        typeof parsed.port === 'number' && Number.isFinite(parsed.port)
          ? clampBridgePort(parsed.port)
          : undefined;
      return port !== undefined ? { port, token: tok } : { token: tok };
    } catch {
      return null;
    }
  };

  if (trimmed.startsWith('{')) {
    return tryJson(trimmed);
  }

  try {
    const b64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const decoded = atob(padded);
    if (decoded.trim().startsWith('{')) {
      const parsed = tryJson(decoded);
      if (parsed) return parsed;
    }
  } catch {
    // treat as raw token
  }

  if (trimmed.length >= 8 && !/\s/.test(trimmed)) {
    return { token: trimmed };
  }
  return null;
}

export const DEFAULT_COMPOSE_DRAFT: ComposeDraftState = {
  modality: 'video',
  videoMode: 'fl2va',
  autoEnhance: true,
  idea: '',
  prompt: '',
  promptSource: 'direct',
  draftedSig: null,
  duration: 5,
  videoAspect: '9:16',
  imageAspect: '9:16',
  seedText: '',
  fl2va: { firstFrameId: null, lastFrameId: null, refSlots: [null, null] },
  ref2va: { slots: [null, null, null] },
  imageRefs: { slots: [null, null, null] },
};

export const DEFAULT_EXTENSION_SETTINGS: ExtensionSettings = {
  apiBaseUrl: '',
  apiKey: '',
  imageApiBaseUrl: '',
  imageApiKey: '',
  sessionOnlyKey: false,
  confirmBeforeDelete: true,
  enhancer: DEFAULT_ENHANCER_SETTINGS,
  storage: DEFAULT_STORAGE_SETTINGS,
  agentBridge: DEFAULT_AGENT_BRIDGE_SETTINGS,
};

export function resolveModalityEndpoint(
  settings: Pick<ExtensionSettings, 'apiBaseUrl' | 'apiKey' | 'imageApiBaseUrl' | 'imageApiKey'>,
  modality: Modality,
): EndpointCredentials {
  if (modality === 'image') {
    return {
      apiBaseUrl: (settings.imageApiBaseUrl ?? '').trim().replace(/\/+$/, ''),
      apiKey: (settings.imageApiKey ?? '').trim(),
    };
  }
  return {
    apiBaseUrl: (settings.apiBaseUrl ?? '').trim().replace(/\/+$/, ''),
    apiKey: (settings.apiKey ?? '').trim(),
  };
}

export function areVideoAndImageSameEndpoint(
  settings: Pick<ExtensionSettings, 'apiBaseUrl' | 'apiKey' | 'imageApiBaseUrl' | 'imageApiKey'>,
): boolean {
  const v = resolveModalityEndpoint(settings, 'video');
  const i = resolveModalityEndpoint(settings, 'image');
  return Boolean(v.apiBaseUrl && i.apiBaseUrl && v.apiBaseUrl === i.apiBaseUrl && v.apiKey === i.apiKey);
}

function hasChromeStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local);
}

function hydrateEnhancerConfig(
  raw: Partial<Omit<EnhancerSettings, 'apiKey'>> | undefined,
  apiKey: string,
): EnhancerSettings {
  const promptGuides = hydratePromptGuides(raw?.promptGuides, raw?.systemPrompt);
  return {
    endpointUrl:
      typeof raw?.endpointUrl === 'string'
        ? raw.endpointUrl
        : DEFAULT_ENHANCER_SETTINGS.endpointUrl,
    apiKey,
    model:
      typeof raw?.model === 'string' && raw.model.trim()
        ? raw.model
        : DEFAULT_ENHANCER_SETTINGS.model,
    maxTokens:
      typeof raw?.maxTokens === 'number'
        ? clampMaxTokens(raw.maxTokens)
        : DEFAULT_ENHANCER_SETTINGS.maxTokens,
    temperature:
      typeof raw?.temperature === 'number'
        ? clampTemperature(raw.temperature)
        : DEFAULT_ENHANCER_SETTINGS.temperature,
    systemPrompt: promptGuides.fl2va,
    promptGuides,
  };
}

export async function loadSettings(): Promise<ExtensionSettings> {
  if (!hasChromeStorage()) {
    let rawEnhancer: Partial<Omit<EnhancerSettings, 'apiKey'>> | undefined;
    let rawStorage: Partial<StorageSettings> | undefined;
    let rawBridge: Partial<Omit<AgentBridgeSettings, 'token'>> | undefined;
    try {
      const str = localStorage.getItem(KEY_ENHANCER_CONFIG);
      if (str) rawEnhancer = JSON.parse(str);
    } catch {
      rawEnhancer = undefined;
    }
    try {
      const str = localStorage.getItem(KEY_STORAGE_CONFIG);
      if (str) rawStorage = JSON.parse(str);
    } catch {
      rawStorage = undefined;
    }
    try {
      const str = localStorage.getItem(KEY_AGENT_BRIDGE_CONFIG);
      if (str) rawBridge = JSON.parse(str);
    } catch {
      rawBridge = undefined;
    }
    return {
      apiBaseUrl: localStorage.getItem(KEY_BASE_URL) ?? '',
      apiKey: localStorage.getItem(KEY_API_KEY) ?? '',
      imageApiBaseUrl: localStorage.getItem(KEY_IMAGE_BASE_URL) ?? '',
      imageApiKey: localStorage.getItem(KEY_IMAGE_API_KEY) ?? '',
      sessionOnlyKey: localStorage.getItem(KEY_SESSION_ONLY) === 'true',
      confirmBeforeDelete: localStorage.getItem(KEY_CONFIRM_DELETE) !== 'false',
      enhancer: hydrateEnhancerConfig(
        rawEnhancer,
        localStorage.getItem(KEY_ENHANCER_API_KEY) ?? '',
      ),
      storage: hydrateStorageSettings(rawStorage),
      agentBridge: hydrateAgentBridgeSettings(
        rawBridge,
        localStorage.getItem(KEY_AGENT_BRIDGE_TOKEN) ?? '',
      ),
    };
  }

  const localData = await chrome.storage.local.get<{
    [KEY_BASE_URL]?: string;
    [KEY_API_KEY]?: string;
    [KEY_IMAGE_BASE_URL]?: string;
    [KEY_IMAGE_API_KEY]?: string;
    [KEY_SESSION_ONLY]?: boolean;
    [KEY_CONFIRM_DELETE]?: boolean;
    [KEY_ENHANCER_CONFIG]?: Partial<Omit<EnhancerSettings, 'apiKey'>>;
    [KEY_ENHANCER_API_KEY]?: string;
    [KEY_STORAGE_CONFIG]?: Partial<StorageSettings>;
    [KEY_AGENT_BRIDGE_CONFIG]?: Partial<Omit<AgentBridgeSettings, 'token'>>;
    [KEY_AGENT_BRIDGE_TOKEN]?: string;
  }>([
    KEY_BASE_URL,
    KEY_API_KEY,
    KEY_IMAGE_BASE_URL,
    KEY_IMAGE_API_KEY,
    KEY_SESSION_ONLY,
    KEY_CONFIRM_DELETE,
    KEY_ENHANCER_CONFIG,
    KEY_ENHANCER_API_KEY,
    KEY_STORAGE_CONFIG,
    KEY_AGENT_BRIDGE_CONFIG,
    KEY_AGENT_BRIDGE_TOKEN,
  ]);

  const sessionOnlyKey = Boolean(localData[KEY_SESSION_ONLY]);
  let apiKey = typeof localData[KEY_API_KEY] === 'string' ? localData[KEY_API_KEY] : '';
  let imageApiKey =
    typeof localData[KEY_IMAGE_API_KEY] === 'string' ? localData[KEY_IMAGE_API_KEY] : '';
  let enhancerApiKey =
    typeof localData[KEY_ENHANCER_API_KEY] === 'string' ? localData[KEY_ENHANCER_API_KEY] : '';
  let bridgeToken =
    typeof localData[KEY_AGENT_BRIDGE_TOKEN] === 'string'
      ? localData[KEY_AGENT_BRIDGE_TOKEN]
      : '';

  if (sessionOnlyKey && chrome.storage.session) {
    const sessionData = await chrome.storage.session.get<{
      [KEY_API_KEY]?: string;
      [KEY_IMAGE_API_KEY]?: string;
      [KEY_ENHANCER_API_KEY]?: string;
      [KEY_AGENT_BRIDGE_TOKEN]?: string;
    }>([KEY_API_KEY, KEY_IMAGE_API_KEY, KEY_ENHANCER_API_KEY, KEY_AGENT_BRIDGE_TOKEN]);
    apiKey = typeof sessionData[KEY_API_KEY] === 'string' ? sessionData[KEY_API_KEY] : '';
    imageApiKey =
      typeof sessionData[KEY_IMAGE_API_KEY] === 'string' ? sessionData[KEY_IMAGE_API_KEY] : '';
    enhancerApiKey =
      typeof sessionData[KEY_ENHANCER_API_KEY] === 'string'
        ? sessionData[KEY_ENHANCER_API_KEY]
        : '';
    bridgeToken =
      typeof sessionData[KEY_AGENT_BRIDGE_TOKEN] === 'string'
        ? sessionData[KEY_AGENT_BRIDGE_TOKEN]
        : '';
  }

  return {
    apiBaseUrl: typeof localData[KEY_BASE_URL] === 'string' ? localData[KEY_BASE_URL] : '',
    apiKey,
    imageApiBaseUrl:
      typeof localData[KEY_IMAGE_BASE_URL] === 'string' ? localData[KEY_IMAGE_BASE_URL] : '',
    imageApiKey,
    sessionOnlyKey,
    confirmBeforeDelete: localData[KEY_CONFIRM_DELETE] !== false,
    enhancer: hydrateEnhancerConfig(localData[KEY_ENHANCER_CONFIG], enhancerApiKey),
    storage: hydrateStorageSettings(localData[KEY_STORAGE_CONFIG]),
    agentBridge: hydrateAgentBridgeSettings(localData[KEY_AGENT_BRIDGE_CONFIG], bridgeToken),
  };
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  const cleanUrl = settings.apiBaseUrl.trim().replace(/\/+$/, '');
  const cleanKey = settings.apiKey.trim();
  const cleanImageUrl = (settings.imageApiBaseUrl ?? '').trim().replace(/\/+$/, '');
  const cleanImageKey = (settings.imageApiKey ?? '').trim();
  const cleanEnhancerKey = settings.enhancer.apiKey.trim();
  const promptGuides = hydratePromptGuides(
    settings.enhancer.promptGuides,
    settings.enhancer.systemPrompt,
  );
  const enhancerConfig: Omit<EnhancerSettings, 'apiKey'> = {
    endpointUrl: settings.enhancer.endpointUrl.trim().replace(/\/+$/, ''),
    model: settings.enhancer.model.trim() || DEFAULT_ENHANCER_SETTINGS.model,
    maxTokens: clampMaxTokens(settings.enhancer.maxTokens),
    temperature: clampTemperature(settings.enhancer.temperature),
    systemPrompt: promptGuides.fl2va,
    promptGuides,
  };
  const storageConfig = hydrateStorageSettings(settings.storage);
  const bridgeFull = hydrateAgentBridgeSettings(settings.agentBridge, settings.agentBridge.token);
  const bridgeConfig: Omit<AgentBridgeSettings, 'token'> = {
    enabled: bridgeFull.enabled,
    port: bridgeFull.port,
    mode: bridgeFull.mode,
  };
  const cleanBridgeToken = bridgeFull.token;

  if (!hasChromeStorage()) {
    localStorage.setItem(KEY_BASE_URL, cleanUrl);
    localStorage.setItem(KEY_API_KEY, cleanKey);
    localStorage.setItem(KEY_IMAGE_BASE_URL, cleanImageUrl);
    localStorage.setItem(KEY_IMAGE_API_KEY, cleanImageKey);
    localStorage.setItem(KEY_SESSION_ONLY, String(settings.sessionOnlyKey));
    localStorage.setItem(KEY_CONFIRM_DELETE, String(settings.confirmBeforeDelete !== false));
    localStorage.setItem(KEY_ENHANCER_CONFIG, JSON.stringify(enhancerConfig));
    localStorage.setItem(KEY_ENHANCER_API_KEY, cleanEnhancerKey);
    localStorage.setItem(KEY_STORAGE_CONFIG, JSON.stringify(storageConfig));
    localStorage.setItem(KEY_AGENT_BRIDGE_CONFIG, JSON.stringify(bridgeConfig));
    localStorage.setItem(KEY_AGENT_BRIDGE_TOKEN, cleanBridgeToken);
    return;
  }

  await chrome.storage.local.set({
    [KEY_BASE_URL]: cleanUrl,
    [KEY_IMAGE_BASE_URL]: cleanImageUrl,
    [KEY_SESSION_ONLY]: settings.sessionOnlyKey,
    [KEY_CONFIRM_DELETE]: settings.confirmBeforeDelete !== false,
    [KEY_ENHANCER_CONFIG]: enhancerConfig,
    [KEY_STORAGE_CONFIG]: storageConfig,
    [KEY_AGENT_BRIDGE_CONFIG]: bridgeConfig,
  });

  if (settings.sessionOnlyKey && chrome.storage.session) {
    await chrome.storage.session.set({
      [KEY_API_KEY]: cleanKey,
      [KEY_IMAGE_API_KEY]: cleanImageKey,
      [KEY_ENHANCER_API_KEY]: cleanEnhancerKey,
      [KEY_AGENT_BRIDGE_TOKEN]: cleanBridgeToken,
    });
    await chrome.storage.local.remove([
      KEY_API_KEY,
      KEY_IMAGE_API_KEY,
      KEY_ENHANCER_API_KEY,
      KEY_AGENT_BRIDGE_TOKEN,
    ]);
  } else {
    await chrome.storage.local.set({
      [KEY_API_KEY]: cleanKey,
      [KEY_IMAGE_API_KEY]: cleanImageKey,
      [KEY_ENHANCER_API_KEY]: cleanEnhancerKey,
      [KEY_AGENT_BRIDGE_TOKEN]: cleanBridgeToken,
    });
    if (chrome.storage.session) {
      await chrome.storage.session.remove([
        KEY_API_KEY,
        KEY_IMAGE_API_KEY,
        KEY_ENHANCER_API_KEY,
        KEY_AGENT_BRIDGE_TOKEN,
      ]);
    }
  }
}

export async function loadComposeDraft(): Promise<ComposeDraftState> {
  if (!hasChromeStorage()) {
    try {
      const raw = localStorage.getItem(KEY_DRAFT);
      return raw ? { ...DEFAULT_COMPOSE_DRAFT, ...JSON.parse(raw) } : DEFAULT_COMPOSE_DRAFT;
    } catch {
      return DEFAULT_COMPOSE_DRAFT;
    }
  }
  const data = await chrome.storage.local.get<{ [KEY_DRAFT]?: Partial<ComposeDraftState> }>([
    KEY_DRAFT,
  ]);
  const stored = data[KEY_DRAFT];
  if (!stored || typeof stored !== 'object') return DEFAULT_COMPOSE_DRAFT;
  return {
    ...DEFAULT_COMPOSE_DRAFT,
    ...stored,
    idea: typeof stored.idea === 'string' ? stored.idea : '',
    promptSource: stored.promptSource === 'ai' ? 'ai' : 'direct',
    draftedSig: typeof stored.draftedSig === 'string' ? stored.draftedSig : null,
    fl2va: {
      firstFrameId: stored.fl2va?.firstFrameId ?? null,
      lastFrameId: stored.fl2va?.lastFrameId ?? null,
      refSlots: [
        stored.fl2va?.refSlots?.[0] ?? null,
        stored.fl2va?.refSlots?.[1] ?? null,
      ],
    },
    ref2va: {
      slots: [
        stored.ref2va?.slots?.[0] ?? null,
        stored.ref2va?.slots?.[1] ?? null,
        stored.ref2va?.slots?.[2] ?? null,
      ],
    },
    imageRefs: {
      slots: [
        stored.imageRefs?.slots?.[0] ?? null,
        stored.imageRefs?.slots?.[1] ?? null,
        stored.imageRefs?.slots?.[2] ?? null,
      ],
    },
  };
}

export async function saveComposeDraft(draft: ComposeDraftState): Promise<void> {
  if (!hasChromeStorage()) {
    localStorage.setItem(KEY_DRAFT, JSON.stringify(draft));
    return;
  }
  await chrome.storage.local.set({ [KEY_DRAFT]: draft });
}

/** Legacy v1 job cache loader (used once to migrate jobs into IndexedDB `job_records`). */
export async function loadLegacyCachedJobs(): Promise<ProviderJob[]> {
  if (!hasChromeStorage()) {
    try {
      const raw = localStorage.getItem(KEY_JOBS);
      return raw ? (JSON.parse(raw) as ProviderJob[]) : [];
    } catch {
      return [];
    }
  }
  const data = await chrome.storage.local.get<{ [KEY_JOBS]?: ProviderJob[] }>([KEY_JOBS]);
  return Array.isArray(data[KEY_JOBS]) ? data[KEY_JOBS] : [];
}

export async function clearLegacyCachedJobs(): Promise<void> {
  if (!hasChromeStorage()) {
    localStorage.removeItem(KEY_JOBS);
    return;
  }
  await chrome.storage.local.remove([KEY_JOBS]);
}
