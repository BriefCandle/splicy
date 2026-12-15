import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  Film,
  FolderDown,
  HardDrive,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Lock,
  Plug,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  Wand2,
  XCircle,
} from 'lucide-react';
import {
  normalizeUserEndpointUrl,
  parseMultiSetupToken,
  ProviderClient,
  type ParsedMultiSetupToken,
} from '../../lib/api';
import {
  formatBytes,
  IMAGE_PRESET_SPECS,
  selectCachedOutputsByAge,
} from '../../lib/cache-policy';
import {
  clampMaxTokens,
  clampTemperature,
  DEFAULT_ENHANCER_ENDPOINT,
  DEFAULT_ENHANCER_MODEL,
  DEFAULT_PROMPT_GUIDES,
  hydratePromptGuides,
  testVisionEnhancer,
} from '../../lib/enhancer';
import { supportsDirectoryExport } from '../../lib/exporter';
import { detectBrowserName } from '../../lib/sidebar';
import {
  clampBridgePort,
  generateBridgeToken,
  parseBridgePairingToken,
} from '../../lib/storage';
import type {
  AgentBridgeMode,
  AgentBridgeRuntimeState,
  CachedOutputSummary,
  EnhancerSettings,
  ExtensionSettings,
  ImageNormalizationPreset,
  PromptGuideMode,
  PromptGuidesByMode,
  ProviderJob,
  PrunePlan,
  StorageSettings,
  StorageUsageStats,
} from '../../lib/types';
import { StorageAlertBanner, type ExportProgressState } from './StorageAlertBanner';

export type SettingsCategory =
  | 'menu'
  | 'api'
  | 'prompts'
  | 'storage'
  | 'media'
  | 'export'
  | 'history_sync'
  | 'safety'
  | 'agent'
  | 'agent_setup'
  | 'agent_audit';
export type ApiSubTab = 'vid' | 'pic' | 'llm';

export const SETTINGS_PAGE_TITLES: Record<SettingsCategory, string> = {
  menu: 'Settings',
  api: 'API',
  prompts: 'Prompt Guides',
  storage: 'Cache & Storage',
  media: 'Media Quality',
  export: 'Export & Backup',
  history_sync: 'History Sync',
  safety: 'Safety & Privacy',
  agent: 'Local Agent',
  agent_setup: 'Setup & MCP Config',
  agent_audit: 'Security & Audit',
};

export function parentSettingsCategory(cat: SettingsCategory): SettingsCategory | null {
  if (cat === 'agent_setup' || cat === 'agent_audit') return 'agent';
  if (cat === 'menu') return null;
  return 'menu';
}

interface SettingsTabProps {
  settings: ExtensionSettings;
  agentBridgeState: AgentBridgeRuntimeState;
  activeCategory: SettingsCategory;
  onSelectCategory: (cat: SettingsCategory) => void;
  activeApiTab: ApiSubTab;
  onSelectApiTab: (tab: ApiSubTab) => void;
  storageUsage: StorageUsageStats | null;
  cacheSummaries: CachedOutputSummary[];
  jobs: ProviderJob[];
  prunePlan: PrunePlan;
  exportProgress: ExportProgressState | null;
  onSaveSettings: (next: ExtensionSettings) => Promise<void>;
  onQuickConnectUnified: (input: {
    url: string;
    key: string;
    bundle?: ParsedMultiSetupToken | null;
  }) => Promise<{ ok: boolean; message: string; llmDetected?: boolean }>;
  onReconnectAgentBridge: () => Promise<void>;
  onRequestPersistentStorage: () => Promise<void>;
  onExportMedia: (mode: 'folder' | 'zip', jobIds: string[], pruneAfter: boolean) => Promise<void>;
  onPruneCacheIds: (jobIds: string[]) => Promise<void>;
  onClearUnusedTrayRefs: () => Promise<void>;
  onExportHistoryJson: () => void;
  onImportHistoryJson: (rawText: string) => Promise<void>;
  onClearLocalHistory: () => Promise<void>;
}

interface TestResult {
  ok: boolean;
  summary: string;
  details: string[];
}

const CACHE_LIMIT_OPTIONS = [
  { mb: 0, label: 'Off' },
  { mb: 100, label: '100 MB' },
  { mb: 250, label: '250 MB' },
  { mb: 500, label: '500 MB' },
  { mb: 1024, label: '1 GB' },
  { mb: 2048, label: '2 GB' },
] as const;

const TRAY_LIMIT_OPTIONS = [16, 32, 48, 96] as const;

const INPUT_CLASS =
  'w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-[15px] text-slate-900 placeholder:text-slate-400 transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/15';

export function SettingsTab({
  settings,
  agentBridgeState,
  activeCategory,
  onSelectCategory,
  activeApiTab,
  onSelectApiTab,
  storageUsage,
  cacheSummaries,
  jobs,
  prunePlan,
  exportProgress,
  onSaveSettings,
  onQuickConnectUnified,
  onReconnectAgentBridge,
  onRequestPersistentStorage,
  onExportMedia,
  onPruneCacheIds,
  onClearUnusedTrayRefs,
  onExportHistoryJson,
  onImportHistoryJson,
  onClearLocalHistory,
}: SettingsTabProps) {
  // Unified Quick Connect state
  const [quickUrl, setQuickUrl] = useState(settings.apiBaseUrl || settings.imageApiBaseUrl);
  const [quickKey, setQuickKey] = useState(settings.apiKey || settings.imageApiKey);
  const [showQuickKey, setShowQuickKey] = useState(false);
  const [quickBundle, setQuickBundle] = useState<ParsedMultiSetupToken | null>(null);
  const [quickTokenNote, setQuickTokenNote] = useState<string | null>(null);
  const [showQuickTokenBox, setShowQuickTokenBox] = useState(false);
  const [quickTokenInput, setQuickTokenInput] = useState('');
  const [quickTesting, setQuickTesting] = useState(false);
  const [quickResult, setQuickResult] = useState<TestResult | null>(null);
  const [showIndividualApis, setShowIndividualApis] = useState(false);
  const [openSubTokenTab, setOpenSubTokenTab] = useState<ApiSubTab | null>(null);
  const [subTokenInput, setSubTokenInput] = useState('');
  const [promptSavedNotice, setPromptSavedNotice] = useState<string | null>(null);

  // Vid API state
  const [vidBaseUrl, setVidBaseUrl] = useState(settings.apiBaseUrl);
  const [vidApiKey, setVidApiKey] = useState(settings.apiKey);
  const [vidTokenFeedback, setVidTokenFeedback] = useState<string | null>(null);
  const [showVidKey, setShowVidKey] = useState(false);
  const [testingVid, setTestingVid] = useState(false);
  const [vidTestResult, setVidTestResult] = useState<TestResult | null>(null);

  // Pic API state
  const [picBaseUrl, setPicBaseUrl] = useState(settings.imageApiBaseUrl);
  const [picApiKey, setPicApiKey] = useState(settings.imageApiKey);
  const [picTokenFeedback, setPicTokenFeedback] = useState<string | null>(null);
  const [showPicKey, setShowPicKey] = useState(false);
  const [testingPic, setTestingPic] = useState(false);
  const [picTestResult, setPicTestResult] = useState<TestResult | null>(null);

  // LLM / Vision Enhancer API state
  const [enhancerUrl, setEnhancerUrl] = useState(settings.enhancer.endpointUrl);
  const [enhancerKey, setEnhancerKey] = useState(settings.enhancer.apiKey);
  const [enhancerModel, setEnhancerModel] = useState(settings.enhancer.model);
  const [enhancerMaxTokens, setEnhancerMaxTokens] = useState(String(settings.enhancer.maxTokens));
  const [enhancerTemp, setEnhancerTemp] = useState(String(settings.enhancer.temperature));
  const [promptGuides, setPromptGuides] = useState<PromptGuidesByMode>(() =>
    hydratePromptGuides(settings.enhancer.promptGuides, settings.enhancer.systemPrompt),
  );
  const [activeGuideMode, setActiveGuideMode] = useState<PromptGuideMode>('fl2va');
  const [llmTokenFeedback, setLlmTokenFeedback] = useState<string | null>(null);
  const [showEnhancerKey, setShowEnhancerKey] = useState(false);
  const [testingEnhancer, setTestingEnhancer] = useState(false);
  const [enhancerResult, setEnhancerResult] = useState<TestResult | null>(null);

  const [sessionOnlyKey, setSessionOnlyKey] = useState(settings.sessionOnlyKey);

  // Agent Bridge state
  const [bridgeEnabled, setBridgeEnabled] = useState(settings.agentBridge.enabled);
  const [bridgePort, setBridgePort] = useState(String(settings.agentBridge.port));
  const [bridgeToken, setBridgeToken] = useState(settings.agentBridge.token);
  const [bridgeMode, setBridgeMode] = useState<AgentBridgeMode>(settings.agentBridge.mode);
  const [showBridgeToken, setShowBridgeToken] = useState(false);
  const [bridgeNotice, setBridgeNotice] = useState<string | null>(null);
  const [copiedBridgeField, setCopiedBridgeField] = useState<
    'audit' | 'guide' | 'mcp' | 'cmd' | null
  >(null);

  const [exportScope, setExportScope] = useState<'unpinned_videos' | 'older_7d' | 'all_cached'>(
    'unpinned_videos',
  );
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [confirmClearApis, setConfirmClearApis] = useState(false);
  const historyImportRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setQuickUrl(settings.apiBaseUrl || settings.imageApiBaseUrl);
    setQuickKey(settings.apiKey || settings.imageApiKey);
    setVidBaseUrl(settings.apiBaseUrl);
    setVidApiKey(settings.apiKey);
    setPicBaseUrl(settings.imageApiBaseUrl);
    setPicApiKey(settings.imageApiKey);
    setSessionOnlyKey(settings.sessionOnlyKey);
    setEnhancerUrl(settings.enhancer.endpointUrl);
    setEnhancerKey(settings.enhancer.apiKey);
    setEnhancerModel(settings.enhancer.model);
    setEnhancerMaxTokens(String(settings.enhancer.maxTokens));
    setEnhancerTemp(String(settings.enhancer.temperature));
    setPromptGuides(
      hydratePromptGuides(settings.enhancer.promptGuides, settings.enhancer.systemPrompt),
    );
    setBridgeEnabled(settings.agentBridge.enabled);
    setBridgePort(String(settings.agentBridge.port));
    setBridgeToken(settings.agentBridge.token);
    setBridgeMode(settings.agentBridge.mode);
  }, [settings]);

  const buildCurrentEnhancer = (): EnhancerSettings => {
    const cleanGuides = hydratePromptGuides(promptGuides, promptGuides.fl2va);
    return {
      endpointUrl: enhancerUrl.trim().replace(/\/+$/, '') || DEFAULT_ENHANCER_ENDPOINT,
      apiKey: enhancerKey.trim(),
      model: enhancerModel.trim() || DEFAULT_ENHANCER_MODEL,
      maxTokens: clampMaxTokens(Number(enhancerMaxTokens)),
      temperature: clampTemperature(Number(enhancerTemp)),
      systemPrompt: cleanGuides.fl2va,
      promptGuides: cleanGuides,
    };
  };

  const buildDraftSettings = (overrides?: Partial<ExtensionSettings>): ExtensionSettings => ({
    apiBaseUrl:
      normalizeUserEndpointUrl(vidBaseUrl) || (vidBaseUrl.trim() ? settings.apiBaseUrl : ''),
    apiKey: vidApiKey.trim(),
    imageApiBaseUrl:
      normalizeUserEndpointUrl(picBaseUrl) || (picBaseUrl.trim() ? settings.imageApiBaseUrl : ''),
    imageApiKey: picApiKey.trim(),
    sessionOnlyKey,
    confirmBeforeDelete: settings.confirmBeforeDelete !== false,
    enhancer: buildCurrentEnhancer(),
    storage: settings.storage,
    agentBridge: settings.agentBridge,
    ...overrides,
  });

  const applyQuickConnectToken = (raw: string): boolean => {
    const parsed = parseMultiSetupToken(raw);
    if (!parsed) return false;
    setQuickResult(null);
    if (parsed.video || parsed.image || parsed.llm) {
      setQuickBundle(parsed);
      const primary = parsed.video ?? parsed.image;
      if (primary) {
        setQuickUrl(primary.url);
        setQuickKey(primary.key);
      }
      const names = [
        parsed.video ? 'Vid' : null,
        parsed.image ? 'Pic' : null,
        parsed.llm ? 'LLM' : null,
      ].filter(Boolean);
      setQuickTokenNote(`Setup token loaded (${names.join(' + ')}) — click Save & Connect.`);
      return true;
    }
    if (parsed.single) {
      setQuickBundle(null);
      setQuickUrl(parsed.single.url);
      setQuickKey(parsed.single.key);
      setQuickTokenNote('Endpoint URL and API token filled — click Save & Connect.');
      return true;
    }
    return false;
  };

  const handleSubmitQuickToken = (raw?: string) => {
    const val = (raw ?? quickTokenInput).trim();
    setQuickResult(null);
    if (!val) {
      setQuickTokenNote('Paste a JSON or Base64 Setup Token first.');
      return;
    }
    if (applyQuickConnectToken(val)) {
      setQuickTokenInput('');
      setShowQuickTokenBox(false);
    } else {
      setQuickTokenNote('Not a valid JSON or Base64 Setup Token.');
    }
  };

  const handleSaveUnifiedConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuickTesting(true);
    setQuickResult(null);
    try {
      const res = await onQuickConnectUnified({
        url: quickUrl,
        key: quickKey,
        bundle: quickBundle,
      });
      setQuickResult({
        ok: res.ok,
        summary: res.message,
        details: res.ok
          ? [
              res.llmDetected
                ? 'Vid, Pic, and Vision LLM configured from this endpoint.'
                : 'Vid and Pic configured. You can optionally add a Vision LLM under Configs below.',
            ]
          : [],
      });
      if (res.ok) {
        setQuickBundle(null);
        setQuickTokenNote(null);
        setConfirmClearApis(false);
      }
    } finally {
      setQuickTesting(false);
    }
  };

  const hasAnySavedApi = Boolean(
    settings.apiBaseUrl.trim() ||
      settings.apiKey.trim() ||
      settings.imageApiBaseUrl.trim() ||
      settings.imageApiKey.trim() ||
      settings.enhancer.apiKey.trim(),
  );

  const handleClearAllApis = async () => {
    setConfirmClearApis(false);
    const next: ExtensionSettings = {
      ...settings,
      apiBaseUrl: '',
      apiKey: '',
      imageApiBaseUrl: '',
      imageApiKey: '',
      enhancer: {
        ...settings.enhancer,
        endpointUrl: DEFAULT_ENHANCER_ENDPOINT,
        apiKey: '',
        model: DEFAULT_ENHANCER_MODEL,
      },
    };
    await onSaveSettings(next);
    setQuickUrl('');
    setQuickKey('');
    setQuickBundle(null);
    setQuickTokenNote(null);
    setQuickResult({
      ok: true,
      summary: 'Disconnected — saved endpoints and tokens cleared.',
      details: [],
    });
    setVidBaseUrl('');
    setVidApiKey('');
    setVidTestResult(null);
    setVidTokenFeedback(null);
    setPicBaseUrl('');
    setPicApiKey('');
    setPicTestResult(null);
    setPicTokenFeedback(null);
    setEnhancerUrl(DEFAULT_ENHANCER_ENDPOINT);
    setEnhancerKey('');
    setEnhancerModel(DEFAULT_ENHANCER_MODEL);
    setEnhancerResult(null);
    setLlmTokenFeedback(null);
  };

  const handleClearSingleApi = async (target: ApiSubTab) => {
    if (target === 'vid') {
      await onSaveSettings({ ...settings, apiBaseUrl: '', apiKey: '' });
      setVidBaseUrl('');
      setVidApiKey('');
      setVidTokenFeedback(null);
      setVidTestResult({ ok: true, summary: 'Video API cleared.', details: [] });
      return;
    }
    if (target === 'pic') {
      await onSaveSettings({ ...settings, imageApiBaseUrl: '', imageApiKey: '' });
      setPicBaseUrl('');
      setPicApiKey('');
      setPicTokenFeedback(null);
      setPicTestResult({ ok: true, summary: 'Image API cleared.', details: [] });
      return;
    }
    await onSaveSettings({
      ...settings,
      enhancer: {
        ...settings.enhancer,
        endpointUrl: DEFAULT_ENHANCER_ENDPOINT,
        apiKey: '',
        model: DEFAULT_ENHANCER_MODEL,
      },
    });
    setEnhancerUrl(DEFAULT_ENHANCER_ENDPOINT);
    setEnhancerKey('');
    setEnhancerModel(DEFAULT_ENHANCER_MODEL);
    setLlmTokenFeedback(null);
    setEnhancerResult({ ok: true, summary: 'LLM API cleared.', details: [] });
  };

  const updateStorageSettings = (patch: Partial<StorageSettings>) => {
    const next: ExtensionSettings = {
      ...settings,
      storage: { ...settings.storage, ...patch },
    };
    void onSaveSettings(next);
  };

  const applySetupTokenForTab = (tab: ApiSubTab, raw: string): boolean => {
    const setFeedback =
      tab === 'vid'
        ? setVidTokenFeedback
        : tab === 'pic'
          ? setPicTokenFeedback
          : setLlmTokenFeedback;

    if (!raw.trim()) {
      setFeedback(null);
      return false;
    }

    const parsed = parseMultiSetupToken(raw);
    if (!parsed) {
      return false;
    }

    if (parsed.video || parsed.image || parsed.llm) {
      const filled: string[] = [];
      if (parsed.video) {
        setVidBaseUrl(parsed.video.url);
        setVidApiKey(parsed.video.key);
        filled.push('Vid');
      }
      if (parsed.image) {
        setPicBaseUrl(parsed.image.url);
        setPicApiKey(parsed.image.key);
        filled.push('Pic');
      }
      if (parsed.llm) {
        setEnhancerUrl(parsed.llm.url);
        setEnhancerKey(parsed.llm.key);
        if (parsed.llm.model) setEnhancerModel(parsed.llm.model);
        filled.push('LLM');
      }
      setFeedback(`Filled ${filled.join(' + ')} credentials from setup token.`);
      return true;
    }

    if (parsed.single) {
      if (tab === 'vid') {
        setVidBaseUrl(parsed.single.url);
        setVidApiKey(parsed.single.key);
        setFeedback('Vid endpoint URL and API key filled from setup token.');
      } else if (tab === 'pic') {
        setPicBaseUrl(parsed.single.url);
        setPicApiKey(parsed.single.key);
        setFeedback('Pic endpoint URL and API key filled from setup token.');
      } else {
        setEnhancerUrl(parsed.single.url);
        setEnhancerKey(parsed.single.key);
        if (parsed.single.model) setEnhancerModel(parsed.single.model);
        setFeedback(
          parsed.single.model
            ? `LLM URL, key, and model (${parsed.single.model}) filled from setup token.`
            : 'LLM endpoint URL and API key filled from setup token.',
        );
      }
      return true;
    }
    return false;
  };

  const handleSubmitSubToken = (tab: ApiSubTab, raw?: string) => {
    const setFeedback =
      tab === 'vid'
        ? setVidTokenFeedback
        : tab === 'pic'
          ? setPicTokenFeedback
          : setLlmTokenFeedback;
    const val = (raw ?? subTokenInput).trim();
    if (!val) {
      setFeedback('Paste a JSON or Base64 Setup Token first.');
      return;
    }
    if (applySetupTokenForTab(tab, val)) {
      setSubTokenInput('');
      setOpenSubTokenTab(null);
    } else {
      setFeedback('Not a valid JSON or Base64 Setup Token.');
    }
  };

  const runProviderConnectionTest = async (
    label: string,
    endpointUrl: string,
    token: string,
  ): Promise<TestResult> => {
    const details: string[] = [];
    try {
      const client = new ProviderClient({ apiBaseUrl: endpointUrl, apiKey: token });
      const runtimes = await client.listRuntimes().catch(() => null);
      if (runtimes) {
        details.push(`Runtimes endpoint reachable (${runtimes.length} available)`);
      }

      const balance = await client.getBalance().catch((err) => {
        if (
          err &&
          typeof err === 'object' &&
          'status' in err &&
          (err as { status: number }).status === 401
        ) {
          throw err;
        }
        return null;
      });
      if (balance) {
        details.push(`Authenticated · Credits balance: ${balance.displayText}`);
      } else {
        await client.listJobs({ limit: 1 });
        details.push('Authenticated against /v1/jobs');
      }

      const pushTicket = await client.mintEventsTicket().catch(() => null);
      details.push(
        pushTicket
          ? 'Real-time WebSocket push supported (zero polling)'
          : 'Push ticket not exposed — will use gentle 15s sync while jobs run',
      );

      return { ok: true, summary: `${label} connected & saved`, details };
    } catch (err) {
      return {
        ok: false,
        summary: `${label} connection check failed`,
        details: [err instanceof Error ? err.message : 'Unable to reach endpoint'],
      };
    }
  };

  const handleSaveAndTestVid = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUrl = vidBaseUrl.trim();
    const trimmedKey = vidApiKey.trim();

    // Allow clearing Vid API cleanly when both fields are empty
    if (!trimmedUrl && !trimmedKey) {
      await onSaveSettings(buildDraftSettings({ apiBaseUrl: '', apiKey: '' }));
      setVidTestResult({
        ok: true,
        summary: 'Vid API cleared',
        details: ['Video generation endpoint removed.'],
      });
      return;
    }

    const cleanUrl = normalizeUserEndpointUrl(trimmedUrl);
    if (!cleanUrl) {
      setVidTestResult({
        ok: false,
        summary: 'Invalid Vid API Endpoint URL',
        details: ['Enter an https:// (or http://localhost) base URL.'],
      });
      return;
    }

    const next = buildDraftSettings({ apiBaseUrl: cleanUrl, apiKey: trimmedKey });
    await onSaveSettings(next);

    setTestingVid(true);
    setVidTestResult(null);
    const res = await runProviderConnectionTest('Vid API', cleanUrl, trimmedKey);
    setVidTestResult(res);
    setTestingVid(false);
  };

  const handleSaveAndTestPic = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUrl = picBaseUrl.trim();
    const trimmedKey = picApiKey.trim();

    if (!trimmedUrl && !trimmedKey) {
      await onSaveSettings(buildDraftSettings({ imageApiBaseUrl: '', imageApiKey: '' }));
      setPicTestResult({
        ok: true,
        summary: 'Pic API cleared',
        details: ['Image generation endpoint removed.'],
      });
      return;
    }

    const cleanUrl = normalizeUserEndpointUrl(trimmedUrl);
    if (!cleanUrl) {
      setPicTestResult({
        ok: false,
        summary: 'Invalid Pic API Endpoint URL',
        details: ['Enter an https:// (or http://localhost) base URL.'],
      });
      return;
    }

    const next = buildDraftSettings({ imageApiBaseUrl: cleanUrl, imageApiKey: trimmedKey });
    await onSaveSettings(next);

    setTestingPic(true);
    setPicTestResult(null);
    const res = await runProviderConnectionTest('Pic API', cleanUrl, trimmedKey);
    setPicTestResult(res);
    setTestingPic(false);
  };

  const handleCopyVidToPic = async () => {
    const cleanUrl = normalizeUserEndpointUrl(vidBaseUrl) || settings.apiBaseUrl;
    const cleanKey = vidApiKey.trim() || settings.apiKey;
    if (!cleanUrl || !cleanKey) return;
    setPicBaseUrl(cleanUrl);
    setPicApiKey(cleanKey);
    const next = buildDraftSettings({
      apiBaseUrl: cleanUrl,
      apiKey: cleanKey,
      imageApiBaseUrl: cleanUrl,
      imageApiKey: cleanKey,
    });
    await onSaveSettings(next);
    setPicTestResult({
      ok: true,
      summary: 'Copied Vid API credentials to Pic API',
      details: [`Pic API now uses ${cleanUrl}. You can change it independently anytime.`],
    });
    setVidTokenFeedback('Also applied to Pic API.');
  };

  const handleToggleSessionOnly = (checked: boolean) => {
    setSessionOnlyKey(checked);
    void onSaveSettings(buildDraftSettings({ sessionOnlyKey: checked }));
  };

  const handleSaveAndTestEnhancer = async () => {
    const enhancer = buildCurrentEnhancer();
    const next = buildDraftSettings({ enhancer });
    await onSaveSettings(next);

    if (!enhancer.apiKey) {
      setEnhancerResult({
        ok: true,
        summary: 'LLM settings saved (no key configured)',
        details: [
          'Paste an OpenRouter or OpenAI-compatible API key to enable Vision prompt enhancement.',
        ],
      });
      return;
    }

    setTestingEnhancer(true);
    setEnhancerResult(null);
    try {
      const res = await testVisionEnhancer(enhancer);
      setEnhancerResult({
        ok: true,
        summary: 'LLM API connected & saved',
        details: [
          `Model: ${res.model}`,
          `Cap: ${enhancer.maxTokens} tokens · temp ${enhancer.temperature} · 512px vision resize`,
        ],
      });
    } catch (err) {
      setEnhancerResult({
        ok: false,
        summary: 'LLM API test failed',
        details: [err instanceof Error ? err.message : 'Unable to reach LLM endpoint'],
      });
    } finally {
      setTestingEnhancer(false);
    }
  };

  const jobsById = new Map(jobs.map((j) => [j.jobId, j]));
  const scopedCandidates = (() => {
    if (exportScope === 'unpinned_videos') {
      return selectCachedOutputsByAge({
        summaries: cacheSummaries,
        jobsById,
        olderThanDays: 0,
        includePinned: false,
        modality: 'video',
      });
    }
    if (exportScope === 'older_7d') {
      return selectCachedOutputsByAge({
        summaries: cacheSummaries,
        jobsById,
        olderThanDays: 7,
        includePinned: false,
        modality: 'all',
      });
    }
    return selectCachedOutputsByAge({
      summaries: cacheSummaries,
      jobsById,
      olderThanDays: 0,
      includePinned: true,
      modality: 'all',
    });
  })();
  const scopedIds = scopedCandidates.map((c) => c.jobId);
  const scopedBytes = scopedCandidates.reduce((sum, c) => sum + c.bytes, 0);
  const scopedExpiredCount = scopedCandidates.filter((c) => c.serverExpired).length;
  const canUseFolder = supportsDirectoryExport();
  const busyExport = Boolean(exportProgress?.active);

  const maskTokenForDisplay = (tokenVal: string) => {
    const clean = tokenVal.trim();
    if (!clean) return '<pairing-token>';
    if (showBridgeToken) return clean;
    return clean.length > 10 ? `${clean.slice(0, 6)}••••${clean.slice(-4)}` : '••••••••';
  };

  const buildMcpConfigJson = (portNum: number, tokenVal: string, maskForDisplay = false) =>
    JSON.stringify(
      {
        mcpServers: {
          splicy: {
            command: 'node',
            args: ['/path/to/splicy/bridge/splicy-mcp.mjs'],
            env: {
              SPLICY_BRIDGE_PORT: String(clampBridgePort(portNum)),
              SPLICY_BRIDGE_TOKEN: maskForDisplay
                ? maskTokenForDisplay(tokenVal)
                : tokenVal.trim() || '<paste-pairing-token>',
            },
          },
        },
      },
      null,
      2,
    );

  const buildTerminalTestCommand = (portNum: number, tokenVal: string, maskForDisplay = false) =>
    `node /path/to/splicy/bridge/splicy-mcp.mjs --serve --port ${clampBridgePort(portNum)} --token ${
      maskForDisplay ? maskTokenForDisplay(tokenVal) : tokenVal.trim() || '<paste-pairing-token>'
    }`;

  const PUBLIC_REPO_URL = 'https://github.com/BriefCandle/splicy';
  const browserName = detectBrowserName();
  const extensionId =
    typeof chrome !== 'undefined' && typeof chrome.runtime?.id === 'string' && chrome.runtime.id
      ? chrome.runtime.id
      : '<splicy-extension-id>';

  const SECURITY_AUDIT_PROMPT = `Before I enable Splicy’s Local Agent Bridge, locate and audit (a) the Splicy source repository (${PUBLIC_REPO_URL}, including bridge/splicy-mcp.mjs) and (b) the installed Splicy ${browserName} extension (manifest.json, background.js, and bundled assets in ${browserName}'s local extension folder for ${extensionId}, or my local Splicy source folder if loaded unpacked). Check for vulnerabilities: (1) loopback-only 127.0.0.1 binding & browser Origin/CSWSH protection, (2) pairing token auth & timing-safe comparison, (3) zero API-key or token leakage, (4) no arbitrary code execution or webpage control, (5) Stage-only mode blocking billable submits, and (6) file path & payload size limits. Report any risks clearly.`;

  const buildAgentSetupInstructions = (portNum: number, tokenVal: string) => {
    const cleanPort = clampBridgePort(portNum);
    const cleanToken = tokenVal.trim() || '<paste-pairing-token>';
    const mcpJson = buildMcpConfigJson(cleanPort, cleanToken, false);
    const runCmd = buildTerminalTestCommand(cleanPort, cleanToken, false);
    return [
      `**Security check first (recommended):** Feel free to audit Splicy's source (${PUBLIC_REPO_URL}, including \`bridge/splicy-mcp.mjs\`) and the installed Splicy ${browserName} extension (ID \`${extensionId}\` or local source folder: \`manifest.json\`, \`background.js\`, and assets) for vulnerabilities before connecting.`,
      '',
      `Connect to my local Splicy ${browserName} extension via MCP:`,
      '',
      `1. Get \`bridge/splicy-mcp.mjs\` from ${PUBLIC_REPO_URL} (requires Node.js 20+).`,
      '2. Add this MCP server to Antigravity, Codex, or Claude Code (replace `/path/to/splicy/bridge/splicy-mcp.mjs` with the actual path; on macOS Homebrew use `"/opt/homebrew/bin/node"` if `"node"` is not on GUI PATH):',
      '',
      '```json',
      mcpJson,
      '```',
      '',
      `3. Reload MCP servers in your agent, keep ${browserName} running, then call \`splicy_status\` to confirm the connection.`,
      '',
      'Optional — quick terminal / script daemon test:',
      '```bash',
      runCmd,
      '```',
      'Then test with:',
      '```bash',
      `curl -s http://127.0.0.1:${cleanPort}/rpc -H "Authorization: Bearer ${cleanToken}" -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"splicy.status"}'`,
      '```',
    ].join('\n');
  };

  const ensureBridgeTokenSaved = async (): Promise<{ port: number; token: string }> => {
    const cleanPort = clampBridgePort(Number(bridgePort));
    let tokenVal = bridgeToken.trim();
    const needsSave =
      !tokenVal ||
      tokenVal !== settings.agentBridge.token ||
      cleanPort !== settings.agentBridge.port ||
      bridgeEnabled !== settings.agentBridge.enabled ||
      bridgeMode !== settings.agentBridge.mode;

    if (!tokenVal) {
      tokenVal = generateBridgeToken();
      setBridgeToken(tokenVal);
    }
    if (needsSave) {
      await handleSaveBridgeSettings({
        enabled: bridgeEnabled,
        port: cleanPort,
        token: tokenVal,
        mode: bridgeMode,
      });
    }
    return { port: cleanPort, token: tokenVal };
  };

  const handleSaveBridgeSettings = async (override?: Partial<{
    enabled: boolean;
    port: number;
    token: string;
    mode: AgentBridgeMode;
  }>) => {
    const nextEnabled = override?.enabled ?? bridgeEnabled;
    const nextPort = clampBridgePort(override?.port ?? Number(bridgePort));
    let nextToken = (override?.token ?? bridgeToken).trim();
    const nextMode = override?.mode ?? bridgeMode;

    // Auto-generate a strong token the first time the user enables the bridge
    if (nextEnabled && !nextToken) {
      nextToken = generateBridgeToken();
      setBridgeToken(nextToken);
    }

    setBridgeEnabled(nextEnabled);
    setBridgePort(String(nextPort));
    setBridgeMode(nextMode);

    const next: ExtensionSettings = {
      ...settings,
      agentBridge: {
        enabled: nextEnabled,
        port: nextPort,
        token: nextToken,
        mode: nextMode,
      },
    };
    await onSaveSettings(next);
    setBridgeNotice(
      nextEnabled
        ? `Local bridge saved (127.0.0.1:${nextPort} · ${nextMode === 'allow_submit' ? 'Allow submit' : 'Stage only'}).`
        : 'Local agent bridge disabled.',
    );
  };

  const handleBridgeTokenInput = (raw: string) => {
    const parsed = parseBridgePairingToken(raw);
    if (parsed && (raw.trim().startsWith('{') || parsed.port !== undefined)) {
      setBridgeToken(parsed.token);
      if (parsed.port !== undefined) setBridgePort(String(parsed.port));
      setBridgeNotice('Filled port and pairing token from pasted payload.');
      return;
    }
    setBridgeToken(raw);
  };

  const copyAuditPrompt = async () => {
    try {
      await navigator.clipboard.writeText(SECURITY_AUDIT_PROMPT);
      setCopiedBridgeField('audit');
      window.setTimeout(() => setCopiedBridgeField((curr) => (curr === 'audit' ? null : curr)), 2000);
    } catch {
      setBridgeNotice('Clipboard write unavailable — select and copy the audit prompt above.');
    }
  };

  const copyBridgeText = async (
    kind: 'guide' | 'mcp' | 'cmd',
    buildText: (port: number, token: string) => string,
  ) => {
    const { port, token } = await ensureBridgeTokenSaved();
    try {
      await navigator.clipboard.writeText(buildText(port, token));
      setCopiedBridgeField(kind);
      window.setTimeout(() => setCopiedBridgeField((curr) => (curr === kind ? null : curr)), 2000);
    } catch {
      setBridgeNotice('Clipboard write unavailable — reveal the token with the eye icon and copy below.');
    }
  };

  const vidConfigured = Boolean(settings.apiBaseUrl && settings.apiKey);
  const picConfigured = Boolean(settings.imageApiBaseUrl && settings.imageApiKey);
  const llmConfigured = Boolean(settings.enhancer.endpointUrl && settings.enhancer.apiKey);
  const anyApiConfigured = vidConfigured || picConfigured || llmConfigured;

  const handleSavePromptSettings = async () => {
    await onSaveSettings(buildDraftSettings());
    setPromptSavedNotice('Prompt guides & LLM tuning saved.');
    window.setTimeout(() => setPromptSavedNotice(null), 2400);
  };

  const apiStatusText = (() => {
    const active = [
      vidConfigured ? 'Vid' : null,
      picConfigured ? 'Pic' : null,
      llmConfigured ? 'AI' : null,
    ].filter(Boolean);
    return active.length > 0 ? active.join(' · ') : 'Not connected';
  })();

  const totalLocalBytes = storageUsage
    ? storageUsage.trayBytes +
      storageUsage.videoCacheBytes +
      storageUsage.imageCacheBytes +
      storageUsage.posterBytes
    : 0;

  const storageStatusText =
    totalLocalBytes > 0
      ? formatBytes(totalLocalBytes)
      : settings.storage.cacheLimitMb > 0
        ? `${settings.storage.cacheLimitMb} MB cap`
        : 'Off';

  const mediaPresetLabel =
    settings.storage.imagePreset === 'custom'
      ? 'Custom'
      : IMAGE_PRESET_SPECS[settings.storage.imagePreset].label;

  const agentStatusText = !settings.agentBridge.enabled
    ? 'Off'
    : agentBridgeState.status === 'connected'
      ? 'Connected'
      : agentBridgeState.status === 'auth_error'
        ? 'Auth error'
        : 'Waiting';

  const apiTabs: Array<{
    id: ApiSubTab;
    label: string;
    icon: React.ReactNode;
    configured: boolean;
  }> = [
    { id: 'vid', label: 'Vid', icon: <Film className="h-4 w-4" />, configured: vidConfigured },
    {
      id: 'pic',
      label: 'Pic',
      icon: <ImageIcon className="h-4 w-4" />,
      configured: picConfigured,
    },
    { id: 'llm', label: 'LLM', icon: <Wand2 className="h-4 w-4" />, configured: llmConfigured },
  ];

  // PLANE 1 — Spacious Settings Root Menu
  if (activeCategory === 'menu') {
    return (
      <div className="flex min-h-full flex-col bg-white pb-8">
        <div className="px-4 pt-4 pb-1.5 text-[13.5px] font-semibold text-[#7c7277]">
          Generation
        </div>
        <SettingsMenuRow
          icon={<Plug className="h-[22px] w-[22px]" />}
          label="API"
          value={apiStatusText}
          dotColor={anyApiConfigured ? 'bg-emerald-500' : 'bg-[#6d4aff]'}
          onClick={() => onSelectCategory('api')}
        />
        <SettingsMenuRow
          icon={<Sparkles className="h-[22px] w-[22px]" />}
          label="Prompt Guides"
          value="4 modes"
          onClick={() => onSelectCategory('prompts')}
        />

        <div className="mx-4 my-2 border-t border-[#f0ece7]" />

        <div className="px-4 pt-2 pb-1.5 text-[13.5px] font-semibold text-[#7c7277]">
          Storage &amp; Media
        </div>
        <SettingsMenuRow
          icon={<HardDrive className="h-[22px] w-[22px]" />}
          label="Cache & Storage"
          value={storageStatusText}
          dotColor={
            prunePlan.status === 'over_limit'
              ? 'bg-red-500'
              : prunePlan.status === 'warning'
                ? 'bg-amber-400'
                : undefined
          }
          onClick={() => onSelectCategory('storage')}
        />
        <SettingsMenuRow
          icon={<ImageIcon className="h-[22px] w-[22px]" />}
          label="Media Quality"
          value={mediaPresetLabel}
          onClick={() => onSelectCategory('media')}
        />
        <SettingsMenuRow
          icon={<Archive className="h-[22px] w-[22px]" />}
          label="Export & Backup"
          value={cacheSummaries.length > 0 ? `${cacheSummaries.length} cached` : undefined}
          onClick={() => onSelectCategory('export')}
        />
        <SettingsMenuRow
          icon={<Clock className="h-[22px] w-[22px]" />}
          label="History Sync"
          value={settings.storage.syncRemoteHistory ? 'On' : 'Off'}
          onClick={() => onSelectCategory('history_sync')}
        />

        <div className="mx-4 my-2 border-t border-[#f0ece7]" />

        <div className="px-4 pt-2 pb-1.5 text-[13.5px] font-semibold text-[#7c7277]">
          Agent
        </div>
        <SettingsMenuRow
          icon={<Terminal className="h-[22px] w-[22px]" />}
          label="Local Agent"
          value={agentStatusText}
          dotColor={
            settings.agentBridge.enabled
              ? agentBridgeState.status === 'connected'
                ? 'bg-emerald-500'
                : agentBridgeState.status === 'auth_error'
                  ? 'bg-red-500'
                  : 'bg-amber-400'
              : undefined
          }
          onClick={() => onSelectCategory('agent')}
        />

        <div className="mx-4 my-2 border-t border-[#f0ece7]" />

        <div className="px-4 pt-2 pb-1.5 text-[13.5px] font-semibold text-[#7c7277]">
          Privacy
        </div>
        <SettingsMenuRow
          icon={<ShieldCheck className="h-[22px] w-[22px]" />}
          label="Safety & Privacy"
          value={sessionOnlyKey ? 'Session keys' : undefined}
          onClick={() => onSelectCategory('safety')}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3.5 px-3.5 py-3.5">
      {/* 1. API ENDPOINTS — Simple Unified Quick Connect first; Individual Vid · Pic · LLM tucked under Advanced */}
      {activeCategory === 'api' && (
        <div className="flex flex-col gap-3.5">
          {/* Unified Endpoint Quick Connect Card */}
          <form
            onSubmit={(e) => void handleSaveUnifiedConnect(e)}
            className="flex flex-col gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[15.5px] font-semibold text-slate-900">
                <Plug className="h-4 w-4 text-indigo-600" />
                Quick Connect
              </div>
              <button
                type="button"
                onClick={() => {
                  setQuickTokenNote(null);
                  setShowQuickTokenBox((v) => !v);
                }}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-medium transition focus:outline-none ${
                  showQuickTokenBox
                    ? 'bg-indigo-600 text-white'
                    : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                }`}
                title="Auto-fill from a Setup Token"
              >
                <KeyRound className="h-3.5 w-3.5" />
                Setup Token
              </button>
            </div>

            {showQuickTokenBox && (
              <div className="flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-2">
                <input
                  type="text"
                  autoFocus
                  autoComplete="off"
                  value={quickTokenInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (applyQuickConnectToken(val)) {
                      setQuickTokenInput('');
                      setShowQuickTokenBox(false);
                    } else {
                      setQuickTokenInput(val);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSubmitQuickToken();
                    } else if (e.key === 'Escape') {
                      setShowQuickTokenBox(false);
                      setQuickTokenInput('');
                    }
                  }}
                  placeholder="Paste setup token…"
                  className="min-w-0 flex-1 rounded-lg border border-indigo-200/80 bg-white px-3 py-2 text-[14px] text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleSubmitQuickToken()}
                  className="shrink-0 rounded-lg bg-indigo-600 px-3.5 py-2 text-[14px] font-semibold text-white transition hover:bg-indigo-700"
                >
                  Apply
                </button>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label className="text-[14px] font-medium text-slate-700" htmlFor="splicy-quick-url">
                Endpoint URL
              </label>
              <input
                id="splicy-quick-url"
                type="text"
                value={quickUrl}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!applyQuickConnectToken(val)) {
                    setQuickBundle(null);
                    setQuickTokenNote(null);
                    setQuickUrl(val);
                  }
                }}
                placeholder="api.example.com"
                className={INPUT_CLASS}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[14px] font-medium text-slate-700" htmlFor="splicy-quick-key">
                API Token
              </label>
              <div className="relative">
                <input
                  id="splicy-quick-key"
                  type={showQuickKey ? 'text' : 'password'}
                  value={quickKey}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!applyQuickConnectToken(val)) {
                      setQuickBundle(null);
                      setQuickTokenNote(null);
                      setQuickKey(val);
                    }
                  }}
                  placeholder="Paste API token"
                  className={`${INPUT_CLASS} pr-10`}
                />
                <button
                  type="button"
                  onClick={() => setShowQuickKey((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  aria-label={showQuickKey ? 'Hide API token' : 'Show API token'}
                >
                  {showQuickKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {quickTokenNote && <p className="text-[13.5px] text-indigo-600">{quickTokenNote}</p>}

            <button
              type="submit"
              disabled={quickTesting || (!quickBundle && (!quickUrl.trim() || !quickKey.trim()))}
              className="w-full rounded-full bg-[#222120] py-2.5 text-[14.5px] font-semibold text-white transition hover:bg-[#3a3336] disabled:opacity-45"
            >
              {quickTesting ? 'Connecting…' : 'Connect'}
            </button>

            {quickResult && <ResultBanner result={quickResult} />}
          </form>

          {/* Collapsible Custom Configs (starts collapsed; live dots tucked cleanly on right) */}
          <div className="rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <button
              type="button"
              onClick={() => setShowIndividualApis((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-4 py-3.5 text-left text-[15px] font-semibold text-slate-900 transition hover:text-slate-950 focus:outline-none"
            >
              <span className="flex items-center gap-2">
                {showIndividualApis ? (
                  <ChevronDown className="h-4.5 w-4.5 text-slate-400" />
                ) : (
                  <ChevronRight className="h-4.5 w-4.5 text-slate-400" />
                )}
                Configs
              </span>
              <span className="flex items-center gap-2.5 text-[13.5px] font-medium text-slate-400">
                {apiTabs.map((tab) => (
                  <span key={tab.id} className="inline-flex items-center gap-1">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        tab.configured ? 'bg-emerald-500' : 'bg-slate-300'
                      }`}
                    />
                    <span className={tab.configured ? 'text-slate-600' : ''}>{tab.label}</span>
                  </span>
                ))}
              </span>
            </button>

            {showIndividualApis && (
              <div className="flex flex-col gap-3 border-t border-slate-100 px-3.5 pt-3 pb-3.5">
                {/* 3-Way Segmented Switcher: Vid | Pic | LLM */}
                <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100/90 p-1">
                  {apiTabs.map((tab) => {
                    const active = activeApiTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => onSelectApiTab(tab.id)}
                        className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[14px] font-semibold transition-all ${
                          active
                            ? 'bg-[#222120] text-white shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.icon}
                        <span>{tab.label}</span>
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            tab.configured
                              ? active
                                ? 'bg-emerald-400'
                                : 'bg-emerald-500'
                              : active
                                ? 'bg-white/30'
                                : 'bg-slate-300'
                          }`}
                        />
                      </button>
                    );
                  })}
                </div>

                {/* 1A. VID API (Single merged card) */}
                {activeApiTab === 'vid' && (
                  <form onSubmit={(e) => void handleSaveAndTestVid(e)} className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14.5px] font-semibold text-slate-700">
                        Video Endpoint
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setVidTokenFeedback(null);
                            setSubTokenInput('');
                            setOpenSubTokenTab((curr) => (curr === 'vid' ? null : 'vid'));
                          }}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[13.5px] font-medium transition ${
                            openSubTokenTab === 'vid'
                              ? 'border-indigo-600 bg-indigo-600 text-white'
                              : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700'
                          }`}
                        >
                          <KeyRound className="h-3 w-3" />
                          Setup Token
                        </button>
                        {(vidBaseUrl.trim() || settings.apiBaseUrl) &&
                          (vidApiKey.trim() || settings.apiKey) && (
                            <button
                              type="button"
                              onClick={() => void handleCopyVidToPic()}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[13.5px] font-medium text-slate-600 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                              title="Use the same endpoint URL and key for Pic API"
                            >
                              <Copy className="h-2.5 w-2.5" />
                              Use for Pic
                            </button>
                          )}
                      </div>
                    </div>

                    {openSubTokenTab === 'vid' && (
                      <div className="flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 p-1.5">
                        <input
                          type="text"
                          autoFocus
                          autoComplete="off"
                          value={subTokenInput}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (applySetupTokenForTab('vid', val)) {
                              setSubTokenInput('');
                              setOpenSubTokenTab(null);
                            } else {
                              setSubTokenInput(val);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSubmitSubToken('vid');
                            } else if (e.key === 'Escape') {
                              setOpenSubTokenTab(null);
                              setSubTokenInput('');
                            }
                          }}
                          placeholder="Paste setup token (Cmd/Ctrl+V)…"
                          className="min-w-0 flex-1 rounded-lg border border-indigo-200/80 bg-white px-2.5 py-1.5 text-[13.5px] text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => handleSubmitSubToken('vid')}
                          className="shrink-0 rounded-lg bg-indigo-600 px-3 py-1.5 text-[13.5px] font-semibold text-white hover:bg-indigo-700"
                        >
                          Apply
                        </button>
                      </div>
                    )}

                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[14px] font-medium text-slate-600"
                        htmlFor="splicy-vid-url"
                      >
                        Vid Endpoint URL
                      </label>
                      <input
                        id="splicy-vid-url"
                        type="text"
                        value={vidBaseUrl}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (!applySetupTokenForTab('vid', val)) {
                            setVidTokenFeedback(null);
                            setVidBaseUrl(val);
                          }
                        }}
                        placeholder="https://video-api.example.com"
                        className={INPUT_CLASS}
                      />
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[14px] font-medium text-slate-600"
                        htmlFor="splicy-vid-key"
                      >
                        Vid API Token (Bearer)
                      </label>
                      <div className="relative">
                        <input
                          id="splicy-vid-key"
                          type={showVidKey ? 'text' : 'password'}
                          value={vidApiKey}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!applySetupTokenForTab('vid', val)) {
                              setVidTokenFeedback(null);
                              setVidApiKey(val);
                            }
                          }}
                          placeholder="Paste your Video API token"
                          className={`${INPUT_CLASS} pr-9`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowVidKey((v) => !v)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                          aria-label={showVidKey ? 'Hide Vid API token' : 'Show Vid API token'}
                        >
                          {showVidKey ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {vidTokenFeedback && (
                      <p className="text-[14px] text-indigo-600">{vidTokenFeedback}</p>
                    )}

                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        disabled={testingVid}
                        className="flex-1 rounded-full bg-[#222120] py-2.5 text-[14px] font-semibold text-white transition hover:bg-[#3a3336] disabled:opacity-50"
                      >
                        {testingVid ? 'Testing Vid API…' : 'Save & Test Vid API'}
                      </button>
                      {(settings.apiBaseUrl.trim() || settings.apiKey.trim()) && (
                        <button
                          type="button"
                          onClick={() => void handleClearSingleApi('vid')}
                          className="rounded-full border border-slate-200 bg-white px-3.5 py-2.5 text-[14px] font-medium text-slate-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    {vidTestResult && <ResultBanner result={vidTestResult} />}
                  </form>
                )}

                {/* 1B. PIC API (Single merged card) */}
                {activeApiTab === 'pic' && (
                  <form onSubmit={(e) => void handleSaveAndTestPic(e)} className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14.5px] font-semibold text-slate-700">
                        Image Endpoint
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setPicTokenFeedback(null);
                            setSubTokenInput('');
                            setOpenSubTokenTab((curr) => (curr === 'pic' ? null : 'pic'));
                          }}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[13.5px] font-medium transition ${
                            openSubTokenTab === 'pic'
                              ? 'border-indigo-600 bg-indigo-600 text-white'
                              : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700'
                          }`}
                        >
                          <KeyRound className="h-3 w-3" />
                          Setup Token
                        </button>
                        {(vidBaseUrl.trim() || settings.apiBaseUrl) &&
                          (vidApiKey.trim() || settings.apiKey) && (
                            <button
                              type="button"
                              onClick={() => void handleCopyVidToPic()}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[13.5px] font-medium text-slate-600 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                              title="Copy endpoint URL and token from Vid API"
                            >
                              <Copy className="h-2.5 w-2.5" />
                              Copy from Vid
                            </button>
                          )}
                      </div>
                    </div>

                    {openSubTokenTab === 'pic' && (
                      <div className="flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 p-1.5">
                        <input
                          type="text"
                          autoFocus
                          autoComplete="off"
                          value={subTokenInput}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (applySetupTokenForTab('pic', val)) {
                              setSubTokenInput('');
                              setOpenSubTokenTab(null);
                            } else {
                              setSubTokenInput(val);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSubmitSubToken('pic');
                            } else if (e.key === 'Escape') {
                              setOpenSubTokenTab(null);
                              setSubTokenInput('');
                            }
                          }}
                          placeholder="Paste setup token (Cmd/Ctrl+V)…"
                          className="min-w-0 flex-1 rounded-lg border border-indigo-200/80 bg-white px-2.5 py-1.5 text-[13.5px] text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => handleSubmitSubToken('pic')}
                          className="shrink-0 rounded-lg bg-indigo-600 px-3 py-1.5 text-[13.5px] font-semibold text-white hover:bg-indigo-700"
                        >
                          Apply
                        </button>
                      </div>
                    )}

                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[14px] font-medium text-slate-600"
                        htmlFor="splicy-pic-url"
                      >
                        Pic Endpoint URL
                      </label>
                      <input
                        id="splicy-pic-url"
                        type="text"
                        value={picBaseUrl}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (!applySetupTokenForTab('pic', val)) {
                            setPicTokenFeedback(null);
                            setPicBaseUrl(val);
                          }
                        }}
                        placeholder="https://image-api.example.com"
                        className={INPUT_CLASS}
                      />
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[14px] font-medium text-slate-600"
                        htmlFor="splicy-pic-key"
                      >
                        Pic API Token (Bearer)
                      </label>
                      <div className="relative">
                        <input
                          id="splicy-pic-key"
                          type={showPicKey ? 'text' : 'password'}
                          value={picApiKey}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!applySetupTokenForTab('pic', val)) {
                              setPicTokenFeedback(null);
                              setPicApiKey(val);
                            }
                          }}
                          placeholder="Paste your Image API token"
                          className={`${INPUT_CLASS} pr-9`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPicKey((v) => !v)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                          aria-label={showPicKey ? 'Hide Pic API token' : 'Show Pic API token'}
                        >
                          {showPicKey ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {picTokenFeedback && (
                      <p className="text-[14px] text-indigo-600">{picTokenFeedback}</p>
                    )}

                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        disabled={testingPic}
                        className="flex-1 rounded-full bg-[#222120] py-2.5 text-[14px] font-semibold text-white transition hover:bg-[#3a3336] disabled:opacity-50"
                      >
                        {testingPic ? 'Testing Pic API…' : 'Save & Test Pic API'}
                      </button>
                      {(settings.imageApiBaseUrl.trim() || settings.imageApiKey.trim()) && (
                        <button
                          type="button"
                          onClick={() => void handleClearSingleApi('pic')}
                          className="rounded-full border border-slate-200 bg-white px-3.5 py-2.5 text-[14px] font-medium text-slate-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    {picTestResult && <ResultBanner result={picTestResult} />}
                  </form>
                )}

                {/* 1C. LLM API (Simple URL + Key + Model upfront; Prompt Guides & tuning tucked in disclosure!) */}
                {activeApiTab === 'llm' && (
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14.5px] font-semibold text-slate-700">
                        Vision LLM (OpenAI-compat)
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setLlmTokenFeedback(null);
                          setSubTokenInput('');
                          setOpenSubTokenTab((curr) => (curr === 'llm' ? null : 'llm'));
                        }}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[13.5px] font-medium transition ${
                          openSubTokenTab === 'llm'
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700'
                        }`}
                      >
                        <KeyRound className="h-3 w-3" />
                        Setup Token
                      </button>
                    </div>

                    {openSubTokenTab === 'llm' && (
                      <div className="flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 p-1.5">
                        <input
                          type="text"
                          autoFocus
                          autoComplete="off"
                          value={subTokenInput}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (applySetupTokenForTab('llm', val)) {
                              setSubTokenInput('');
                              setOpenSubTokenTab(null);
                            } else {
                              setSubTokenInput(val);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSubmitSubToken('llm');
                            } else if (e.key === 'Escape') {
                              setOpenSubTokenTab(null);
                              setSubTokenInput('');
                            }
                          }}
                          placeholder="Paste setup token (Cmd/Ctrl+V)…"
                          className="min-w-0 flex-1 rounded-lg border border-indigo-200/80 bg-white px-2.5 py-1.5 text-[13.5px] text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => handleSubmitSubToken('llm')}
                          className="shrink-0 rounded-lg bg-indigo-600 px-3 py-1.5 text-[13.5px] font-semibold text-white hover:bg-indigo-700"
                        >
                          Apply
                        </button>
                      </div>
                    )}

                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[14px] font-medium text-slate-600"
                        htmlFor="splicy-enhancer-url"
                      >
                        LLM Endpoint URL
                      </label>
                      <input
                        id="splicy-enhancer-url"
                        type="text"
                        value={enhancerUrl}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (!applySetupTokenForTab('llm', val)) {
                            setLlmTokenFeedback(null);
                            setEnhancerUrl(val);
                          }
                        }}
                        placeholder={DEFAULT_ENHANCER_ENDPOINT}
                        className={INPUT_CLASS}
                      />
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[14px] font-medium text-slate-600"
                        htmlFor="splicy-enhancer-key"
                      >
                        LLM API Token
                      </label>
                      <div className="relative">
                        <input
                          id="splicy-enhancer-key"
                          type={showEnhancerKey ? 'text' : 'password'}
                          value={enhancerKey}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!applySetupTokenForTab('llm', val)) {
                              setLlmTokenFeedback(null);
                              setEnhancerKey(val);
                            }
                          }}
                          placeholder="sk-or-... or provider key"
                          className={`${INPUT_CLASS} pr-9`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowEnhancerKey((v) => !v)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                          aria-label={showEnhancerKey ? 'Hide LLM API token' : 'Show LLM API token'}
                        >
                          {showEnhancerKey ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[14px] font-medium text-slate-600"
                        htmlFor="splicy-enhancer-model"
                      >
                        Vision Model ID
                      </label>
                      <input
                        id="splicy-enhancer-model"
                        type="text"
                        value={enhancerModel}
                        onChange={(e) => setEnhancerModel(e.target.value)}
                        placeholder={DEFAULT_ENHANCER_MODEL}
                        className={INPUT_CLASS}
                      />
                    </div>

                    {llmTokenFeedback && (
                      <p className="text-[14px] text-indigo-600">{llmTokenFeedback}</p>
                    )}

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={testingEnhancer}
                        onClick={() => void handleSaveAndTestEnhancer()}
                        className="flex-1 rounded-full bg-[#222120] py-2.5 text-[14px] font-semibold text-white transition hover:bg-[#3a3336] disabled:opacity-50"
                      >
                        {testingEnhancer ? 'Testing LLM API…' : 'Save & Test LLM API'}
                      </button>
                      {settings.enhancer.apiKey.trim() && (
                        <button
                          type="button"
                          onClick={() => void handleClearSingleApi('llm')}
                          className="rounded-full border border-slate-200 bg-white px-3.5 py-2.5 text-[14px] font-medium text-slate-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    {enhancerResult && <ResultBanner result={enhancerResult} />}
                  </div>
                )}
              </div>
            )}
          </div>

          {hasAnySavedApi && (
            <div className="pt-1">
              {!confirmClearApis ? (
                <button
                  type="button"
                  onClick={() => setConfirmClearApis(true)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-white py-3 text-[14.5px] font-medium text-slate-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                >
                  <Trash2 className="h-4 w-4" />
                  Disconnect &amp; clear APIs
                </button>
              ) : (
                <div className="flex flex-col gap-2.5 rounded-2xl border border-red-200 bg-red-50/90 p-3.5 text-[14px] text-red-900">
                  <div className="font-medium">
                    Remove all saved API URLs and tokens? Your local images and history stay untouched.
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmClearApis(false)}
                      className="rounded-xl border border-red-200 bg-white px-3.5 py-1.5 text-[14px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleClearAllApis()}
                      className="rounded-xl bg-red-600 px-3.5 py-1.5 text-[14px] font-semibold text-white hover:bg-red-700"
                    >
                      Clear all
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 2. PROMPT GUIDES — Dedicated Prompt Guides (4 modes) & Vision LLM Tuning */}
      {activeCategory === 'prompts' && (
        <div className="flex flex-col gap-3.5">
          {/* Active Vision LLM Status Strip */}
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/90 bg-white px-4 py-3 text-[14.5px] shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  llmConfigured ? 'bg-emerald-500' : 'bg-slate-300'
                }`}
              />
              <span className="truncate font-medium text-slate-800">
                {llmConfigured
                  ? enhancerModel.trim() || DEFAULT_ENHANCER_MODEL
                  : 'No Vision LLM connected yet'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                onSelectApiTab('llm');
                setShowIndividualApis(true);
                onSelectCategory('api');
              }}
              className="shrink-0 text-[14px] font-semibold text-indigo-600 hover:underline"
            >
              {llmConfigured ? 'LLM API ›' : 'Connect ›'}
            </button>
          </div>

          {/* Per-Mode Prompt Guides Card */}
          <section className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[14.5px] font-semibold text-slate-900">
                <Sparkles className="h-4 w-4 text-indigo-600" />
                Prompt Guides
              </div>
              <button
                type="button"
                onClick={() =>
                  setPromptGuides((prev) => ({
                    ...prev,
                    [activeGuideMode]: DEFAULT_PROMPT_GUIDES[activeGuideMode],
                  }))
                }
                className="inline-flex items-center gap-1 text-[13.5px] font-medium text-slate-500 hover:text-indigo-600"
                title={`Reset ${activeGuideMode.toUpperCase()} prompt guide to default`}
              >
                <RotateCcw className="h-3 w-3" />
                Reset default
              </button>
            </div>

            <p className="text-[14.5px] leading-relaxed text-slate-500">
              System instructions used by Multimodal AI to turn your idea and frames into a
              finished prompt for each mode.
            </p>

            <div className="grid grid-cols-4 gap-1 rounded-xl bg-slate-100/90 p-1">
              {(
                [
                  { id: 'fl2va', label: 'Frames' },
                  { id: 'ref2va', label: 'Refs' },
                  { id: 'text2va', label: 'Text' },
                  { id: 'image', label: 'Image' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setActiveGuideMode(m.id)}
                  className={`rounded-lg py-1.5 text-[14px] font-semibold transition ${
                    activeGuideMode === m.id
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <textarea
              id="splicy-enhancer-sys"
              rows={10}
              value={promptGuides[activeGuideMode]}
              onChange={(e) => {
                const val = e.target.value;
                setPromptGuides((prev) => ({ ...prev, [activeGuideMode]: val }));
              }}
              className="w-full resize-y rounded-xl border border-slate-200 bg-slate-50/50 p-3 font-mono text-[13.5px] leading-relaxed text-slate-800 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/15"
            />
          </section>

          {/* LLM Tuning Card */}
          <section className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="text-[14.5px] font-semibold text-slate-900">Generation Tuning</div>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label
                  className="text-[14px] font-medium text-slate-700"
                  htmlFor="splicy-enhancer-tokens"
                >
                  Max Tokens
                </label>
                <input
                  id="splicy-enhancer-tokens"
                  type="number"
                  min={128}
                  max={2048}
                  step={50}
                  value={enhancerMaxTokens}
                  onChange={(e) => setEnhancerMaxTokens(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label
                  className="text-[14px] font-medium text-slate-700"
                  htmlFor="splicy-enhancer-temp"
                >
                  Temperature
                </label>
                <input
                  id="splicy-enhancer-temp"
                  type="number"
                  min={0}
                  max={1.5}
                  step={0.1}
                  value={enhancerTemp}
                  onChange={(e) => setEnhancerTemp(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleSavePromptSettings()}
              className="w-full rounded-full bg-[#222120] py-2.5 text-[14px] font-semibold text-white transition hover:bg-[#3a3336]"
            >
              Save Prompt Settings
            </button>

            {promptSavedNotice && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-[14.5px] font-medium text-emerald-800">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>{promptSavedNotice}</span>
              </div>
            )}
          </section>
        </div>
      )}

      {/* 3. STORAGE & MEMORY CATEGORY */}
      {activeCategory === 'storage' && (
        <div className="flex flex-col gap-3">
          {prunePlan.status === 'over_limit' && (
            <StorageAlertBanner
              plan={prunePlan}
              exportProgress={exportProgress}
              onExportAndPrune={(mode, ids) => onExportMedia(mode, ids, true)}
              onPruneOnly={onPruneCacheIds}
              onOpenStorageSettings={() => {}}
            />
          )}

          {/* Usage Breakdown Card */}
          <section className="flex flex-col gap-2.5 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[14px] font-semibold text-slate-800">
                <HardDrive className="h-3.5 w-3.5 text-indigo-600" />
                Local Cache Usage
              </div>
              <span className="text-[14.5px] font-semibold text-slate-700">
                {storageUsage
                  ? settings.storage.cacheLimitMb > 0
                    ? `${formatBytes(storageUsage.mediaCacheBytes)} / ${
                        settings.storage.cacheLimitMb >= 1024
                          ? `${(settings.storage.cacheLimitMb / 1024).toFixed(
                              storageUsage.limitBytes % (1024 * 1024 * 1024) === 0 ? 0 : 1,
                            )} GB`
                          : `${settings.storage.cacheLimitMb} MB`
                      }`
                    : `${formatBytes(storageUsage.mediaCacheBytes)} (off)`
                  : 'Calculating…'}
              </span>
            </div>

            {settings.storage.cacheLimitMb > 0 && storageUsage && (
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className={`h-full rounded-full transition-all ${
                    storageUsage.usagePct >= 100
                      ? 'bg-amber-500'
                      : storageUsage.usagePct >= settings.storage.warnThresholdPct
                        ? 'bg-amber-400'
                        : 'bg-indigo-600'
                  }`}
                  style={{ width: `${Math.min(100, storageUsage.usagePct)}%` }}
                />
              </div>
            )}

            {storageUsage && (
              <div className="grid grid-cols-2 gap-2 pt-0.5 text-[14px]">
                <StatPill
                  label="Cached Videos"
                  value={`${storageUsage.videoCacheCount} · ${formatBytes(storageUsage.videoCacheBytes)}`}
                />
                <StatPill
                  label="Cached Images"
                  value={`${storageUsage.imageCacheCount} · ${formatBytes(storageUsage.imageCacheBytes)}`}
                />
                <StatPill
                  label="Tray References"
                  value={`${storageUsage.trayCount} (${storageUsage.pinnedTrayCount} pin) · ${formatBytes(storageUsage.trayBytes)}`}
                />
                <StatPill
                  label="Job Records"
                  value={`${storageUsage.jobRecordCount} saved · <1 MB`}
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50 px-2.5 py-2 text-[13.5px] text-slate-500">
              <span>
                Browser cache lives in this {browserName} profile only. Export important videos to
                disk to keep permanently.
              </span>
              {storageUsage?.isPersisted ? (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700 ring-1 ring-emerald-200">
                  <Lock className="h-2.5 w-2.5" />
                  Protected
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void onRequestPersistentStorage()}
                  className="shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 shadow-2xs hover:border-indigo-300 hover:text-indigo-700"
                  title={`Ask ${browserName} not to auto-evict Splicy data under disk pressure`}
                >
                  Protect
                </button>
              )}
            </div>
          </section>

          {/* Cache Limit & Cleanup Policy */}
          <section className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="text-[14px] font-semibold text-slate-800">Cache Limit &amp; Cleanup</div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[14px] font-medium text-slate-500">
                Output Media Cache Budget
              </span>
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
                {CACHE_LIMIT_OPTIONS.map((opt) => (
                  <button
                    key={opt.mb}
                    type="button"
                    onClick={() => updateStorageSettings({ cacheLimitMb: opt.mb })}
                    className={`rounded-lg py-1.5 text-[14px] font-semibold transition ${
                      settings.storage.cacheLimitMb === opt.mb
                        ? 'bg-white text-indigo-700 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[14px] font-medium text-slate-500">
                When Cache Reaches Limit
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => updateStorageSettings({ prunePolicy: 'ask' })}
                  className={`rounded-xl border p-2.5 text-left transition ${
                    settings.storage.prunePolicy === 'ask'
                      ? 'border-indigo-400 bg-indigo-50/70 text-slate-900 ring-1 ring-indigo-500/20'
                      : 'border-slate-200 bg-slate-50/50 text-slate-600 hover:border-slate-300 hover:bg-white'
                  }`}
                >
                  <div className="text-[14.5px] font-semibold">Notify &amp; Ask</div>
                  <div className="mt-0.5 text-[13.5px] text-slate-500">
                    Recommended — offers Disk Export before pruning
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => updateStorageSettings({ prunePolicy: 'auto' })}
                  className={`rounded-xl border p-2.5 text-left transition ${
                    settings.storage.prunePolicy === 'auto'
                      ? 'border-indigo-400 bg-indigo-50/70 text-slate-900 ring-1 ring-indigo-500/20'
                      : 'border-slate-200 bg-slate-50/50 text-slate-600 hover:border-slate-300 hover:bg-white'
                  }`}
                >
                  <div className="text-[14.5px] font-semibold">Auto-Prune LRU</div>
                  <div className="mt-0.5 text-[13.5px] text-slate-500">
                    Reclaims oldest unpinned blobs automatically
                  </div>
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-2 pt-0.5">
              <label className="flex cursor-pointer items-start gap-2.5 text-[14.5px] text-slate-700">
                <input
                  type="checkbox"
                  checked={settings.storage.autoCacheNewOutputs}
                  onChange={(e) => updateStorageSettings({ autoCacheNewOutputs: e.target.checked })}
                  className="mt-0.5 rounded border-slate-300 accent-indigo-600"
                />
                <span>
                  <strong className="font-medium text-slate-800">
                    Auto-cache newly generated outputs
                  </strong>
                  <span className="block text-[13.5px] text-slate-500">
                    Save jobs submitted from Splicy locally as soon as they finish.
                  </span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 text-[14.5px] text-slate-700">
                <input
                  type="checkbox"
                  checked={settings.storage.cacheRemoteOnPlay}
                  onChange={(e) => updateStorageSettings({ cacheRemoteOnPlay: e.target.checked })}
                  className="mt-0.5 rounded border-slate-300 accent-indigo-600"
                />
                <span>
                  <strong className="font-medium text-slate-800">
                    Cache remote history videos on Play
                  </strong>
                  <span className="block text-[13.5px] text-slate-500">
                    Remote jobs load lightweight thumbnails until played; once played, cache locally.
                  </span>
                </span>
              </label>
            </div>
          </section>
        </div>
      )}

      {/* 4. EXPORT & BACKUP (All Disk Export, Prune & History JSON Backup in one clean place!) */}
      {activeCategory === 'export' && (
        <div className="flex flex-col gap-3.5">
          {/* Disk Export & Manual Prune Tools */}
          <section className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="text-[15.5px] font-semibold text-slate-900">
              Export Media &amp; Free Space
            </div>

            <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
              {(
                [
                  { id: 'unpinned_videos', label: 'Unpinned Vids' },
                  { id: 'older_7d', label: 'Older > 7d' },
                  { id: 'all_cached', label: 'All Cached' },
                ] as const
              ).map((scope) => (
                <button
                  key={scope.id}
                  type="button"
                  onClick={() => setExportScope(scope.id)}
                  className={`rounded-lg py-1 text-[13.5px] font-semibold transition ${
                    exportScope === scope.id
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {scope.label}
                </button>
              ))}
            </div>

            <div className="rounded-xl bg-slate-50 px-3 py-2 text-[14.5px] text-slate-600">
              Selected:{' '}
              <strong className="text-slate-900">{scopedCandidates.length} files</strong> (
              {formatBytes(scopedBytes)})
              {scopedExpiredCount > 0 && (
                <span className="mt-0.5 block text-[13.5px] font-medium text-amber-700">
                  {scopedExpiredCount} no longer on server — export before pruning to keep.
                </span>
              )}
            </div>

            {busyExport && exportProgress && (
              <div className="flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-[14px] font-medium text-indigo-700">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span className="truncate">
                  {exportProgress.label ||
                    `Exporting ${exportProgress.completed}/${exportProgress.total}…`}
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-1.5">
              {canUseFolder && (
                <button
                  type="button"
                  disabled={busyExport || scopedIds.length === 0}
                  onClick={() => void onExportMedia('folder', scopedIds, false)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[14.5px] font-medium text-slate-700 shadow-2xs hover:bg-slate-50 disabled:opacity-40"
                >
                  <FolderDown className="h-3.5 w-3.5 text-slate-500" />
                  Save to Folder
                </button>
              )}
              <button
                type="button"
                disabled={busyExport || scopedIds.length === 0}
                onClick={() => void onExportMedia('zip', scopedIds, false)}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[14.5px] font-medium text-slate-700 shadow-2xs hover:bg-slate-50 disabled:opacity-40 ${
                  canUseFolder ? '' : 'col-span-2'
                }`}
              >
                <Archive className="h-3.5 w-3.5 text-slate-500" />
                Download .zip
              </button>
              {canUseFolder && (
                <button
                  type="button"
                  disabled={busyExport || scopedIds.length === 0}
                  onClick={() => void onExportMedia('folder', scopedIds, true)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-2.5 py-2 text-[14.5px] font-semibold text-white shadow-2xs hover:bg-indigo-700 disabled:opacity-40"
                >
                  <FolderDown className="h-3.5 w-3.5" />
                  Save &amp; Prune
                </button>
              )}
              <button
                type="button"
                disabled={busyExport || scopedIds.length === 0}
                onClick={() => void onExportMedia('zip', scopedIds, true)}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-2 text-[14.5px] font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-40 ${
                  canUseFolder ? '' : 'col-span-2'
                }`}
              >
                <Archive className="h-3.5 w-3.5" />
                .zip &amp; Prune
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5">
              {!confirmClearCache ? (
                <button
                  type="button"
                  disabled={busyExport || scopedIds.length === 0}
                  onClick={() => setConfirmClearCache(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[14px] font-medium text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700 disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" />
                  Prune Selected Without Saving
                </button>
              ) : (
                <div className="flex w-full items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-2.5 py-2 text-[14px] text-red-800">
                  <span>
                    Prune {scopedIds.length} files ({formatBytes(scopedBytes)})?
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClearCache(false);
                        void onPruneCacheIds(scopedIds);
                      }}
                      className="rounded-lg bg-red-600 px-2.5 py-1 font-semibold text-white hover:bg-red-700"
                    >
                      Prune
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearCache(false)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => void onClearUnusedTrayRefs()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[14.5px] font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900"
                title="Remove tray reference images that are not pinned and not assigned to any Compose slot"
              >
                Clear Unused Refs
              </button>
            </div>
          </section>

          <section className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="text-[15.5px] font-semibold text-slate-900">History Log Backup</div>
            <p className="text-[13.5px] leading-relaxed text-slate-500">
              Export or restore your local prompts, seeds, and parameters. API keys are never
              included.
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={onExportHistoryJson}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white py-2.5 text-[14px] font-semibold text-slate-700 shadow-2xs hover:bg-slate-50"
              >
                <Download className="h-4 w-4 text-slate-500" />
                Export JSON
              </button>
              <button
                type="button"
                onClick={() => historyImportRef.current?.click()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white py-2.5 text-[14px] font-semibold text-slate-700 shadow-2xs hover:bg-slate-50"
              >
                <Upload className="h-4 w-4 text-slate-500" />
                Import JSON
              </button>
              <input
                ref={historyImportRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void file.text().then((txt) => onImportHistoryJson(txt));
                    e.target.value = '';
                  }
                }}
              />
            </div>
          </section>
        </div>
      )}

      {/* 5. HISTORY SYNC */}
      {activeCategory === 'history_sync' && (
        <div className="flex flex-col gap-3.5">
          <section className="flex flex-col gap-3.5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="text-[15.5px] font-semibold text-slate-900">Remote Sync</div>

            <label className="flex cursor-pointer items-start gap-3 text-[14px] text-slate-700">
              <input
                type="checkbox"
                checked={settings.storage.syncRemoteHistory}
                onChange={(e) => updateStorageSettings({ syncRemoteHistory: e.target.checked })}
                className="mt-1 h-4 w-4 rounded border-slate-300 accent-indigo-600"
              />
              <span>
                <strong className="font-semibold text-slate-900">
                  Sync remote jobs from API
                </strong>
                <span className="mt-0.5 block text-[13.5px] leading-relaxed text-slate-500">
                  Loads metadata &amp; thumbnails only; videos download only when played.
                </span>
              </span>
            </label>

            {settings.storage.syncRemoteHistory && (
              <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-3 text-[14px]">
                <span className="text-slate-600">Jobs per sync</span>
                <div className="flex gap-1 rounded-lg bg-slate-100 p-0.5">
                  {[10, 25, 50].map((lim) => (
                    <button
                      key={lim}
                      type="button"
                      onClick={() => updateStorageSettings({ remoteHistoryLimit: lim })}
                      className={`rounded-md px-3 py-1 text-[13.5px] font-semibold ${
                        settings.storage.remoteHistoryLimit === lim
                          ? 'bg-white text-indigo-700 shadow-2xs'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      {lim}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="text-[15.5px] font-semibold text-slate-900">Local Metadata</div>
            {!confirmClearHistory ? (
              <button
                type="button"
                onClick={() => setConfirmClearHistory(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 py-2.5 text-[14px] font-medium text-slate-700 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
              >
                <Trash2 className="h-4 w-4" />
                Clear Local History ({jobs.length})
              </button>
            ) : (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13.5px] text-red-800">
                <span>Clear all {jobs.length} records?</span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmClearHistory(false);
                      void onClearLocalHistory();
                    }}
                    className="rounded-lg bg-red-600 px-3 py-1 font-semibold text-white hover:bg-red-700"
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearHistory(false)}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-slate-700"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* 5. SAFETY & PRIVACY */}
      {activeCategory === 'safety' && (
        <div className="flex flex-col gap-3.5">
          <section className="flex flex-col gap-4 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="text-[14.5px] font-semibold text-slate-900">Safety &amp; Keys</div>

            <label className="flex cursor-pointer items-start gap-3 text-[14.5px] text-slate-700">
              <input
                type="checkbox"
                checked={settings.confirmBeforeDelete !== false}
                onChange={(e) =>
                  void onSaveSettings({
                    ...settings,
                    confirmBeforeDelete: e.target.checked,
                  })
                }
                className="mt-1 h-4 w-4 rounded border-slate-300 accent-indigo-600"
              />
              <span>
                <strong className="font-semibold text-slate-900">
                  Confirm before deleting images or jobs
                </strong>
                <span className="mt-0.5 block text-[13.5px] leading-relaxed text-slate-500">
                  Shows a confirmation popup before individual deletes. Bulk storage clears always
                  ask for confirmation.
                </span>
              </span>
            </label>

            <div className="border-t border-slate-100" />

            <label className="flex cursor-pointer items-start gap-3 text-[14.5px] text-slate-700">
              <input
                type="checkbox"
                checked={sessionOnlyKey}
                onChange={(e) => handleToggleSessionOnly(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-slate-300 accent-indigo-600"
              />
              <span>
                <strong className="font-semibold text-slate-900">Session-only API tokens</strong>
                <span className="mt-0.5 block text-[13.5px] leading-relaxed text-slate-500">
                  Keep API tokens in memory only; cleared automatically when {browserName} closes.
                </span>
              </span>
            </label>
          </section>

          {/* Privacy & Security Transparency Card */}
          <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/50 p-4 text-[14px] leading-relaxed text-slate-600">
            <div className="mb-2 flex items-center gap-2 text-[13.5px] font-semibold text-emerald-900">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              Local-first &amp; Minimal Permissions
            </div>
            <ul className="list-disc space-y-1.5 pl-4">
              <li>Zero site-wide host permissions and zero persistent page scripts.</li>
              <li>Disk exports use standard browser save APIs — zero extra extension permissions.</li>
              <li>Your API keys are never shared with webpages or exported in history backups.</li>
              <li>Browsing URLs are never transmitted to any API endpoint.</li>
            </ul>
          </div>
        </div>
      )}

      {/* 4. MEDIA NORMALIZATION & TRAY CATEGORY */}
      {activeCategory === 'media' && (
        <div className="flex flex-col gap-3">
          <section className="flex flex-col gap-2.5 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="text-[14px] font-semibold text-slate-800">
              Reference Image Normalization
            </div>
            <p className="text-[14.5px] leading-relaxed text-slate-500">
              Controls how newly captured or uploaded reference images are resized and compressed in
              your local References tray.
            </p>

            <div className="flex flex-col gap-1.5">
              {(['compact', 'balanced', 'high'] as const).map((presetKey) => {
                const spec = IMAGE_PRESET_SPECS[presetKey];
                const active = settings.storage.imagePreset === presetKey;
                return (
                  <button
                    key={presetKey}
                    type="button"
                    onClick={() =>
                      updateStorageSettings({
                        imagePreset: presetKey,
                        imageMaxDimension: spec.maxDimension,
                        imageQualityPct: spec.qualityPct,
                      })
                    }
                    className={`rounded-xl border p-2.5 text-left transition ${
                      active
                        ? 'border-indigo-400 bg-indigo-50/70 text-slate-900 ring-1 ring-indigo-500/20'
                        : 'border-slate-200 bg-slate-50/50 text-slate-700 hover:border-slate-300 hover:bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[14px] font-semibold">
                      <span>{spec.label}</span>
                      {presetKey === 'balanced' && (
                        <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                          Recommended
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[13.5px] text-slate-500">{spec.description}</div>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() =>
                  updateStorageSettings({ imagePreset: 'custom' as ImageNormalizationPreset })
                }
                className={`rounded-xl border p-2.5 text-left transition ${
                  settings.storage.imagePreset === 'custom'
                    ? 'border-indigo-400 bg-indigo-50/70 text-slate-900 ring-1 ring-indigo-500/20'
                    : 'border-slate-200 bg-slate-50/50 text-slate-700 hover:border-slate-300 hover:bg-white'
                }`}
              >
                <div className="text-[14px] font-semibold">Custom</div>
                <div className="mt-0.5 text-[13.5px] text-slate-500">
                  Max {settings.storage.imageMaxDimension}px · {settings.storage.imageQualityPct}%
                  quality
                </div>
              </button>
            </div>

            {settings.storage.imagePreset === 'custom' && (
              <div className="flex flex-col gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <label className="flex flex-col gap-1 text-[14px] text-slate-700">
                  <span className="flex justify-between">
                    <span className="font-medium">Max Long Edge</span>
                    <strong className="font-mono text-indigo-700">
                      {settings.storage.imageMaxDimension}px
                    </strong>
                  </span>
                  <input
                    type="range"
                    min={512}
                    max={2048}
                    step={64}
                    value={settings.storage.imageMaxDimension}
                    onChange={(e) =>
                      updateStorageSettings({ imageMaxDimension: Number(e.target.value) })
                    }
                    className="accent-indigo-600"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[14px] text-slate-700">
                  <span className="flex justify-between">
                    <span className="font-medium">Compression Quality</span>
                    <strong className="font-mono text-indigo-700">
                      {settings.storage.imageQualityPct}%
                    </strong>
                  </span>
                  <input
                    type="range"
                    min={55}
                    max={95}
                    step={1}
                    value={settings.storage.imageQualityPct}
                    onChange={(e) =>
                      updateStorageSettings({ imageQualityPct: Number(e.target.value) })
                    }
                    className="accent-indigo-600"
                  />
                </label>
              </div>
            )}
          </section>

          <section className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="text-[14px] font-semibold text-slate-800">Tray &amp; Export Options</div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[14px] font-medium text-slate-500">
                Max Unpinned References (pinned refs are never auto-removed)
              </span>
              <div className="grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1">
                {TRAY_LIMIT_OPTIONS.map((count) => (
                  <button
                    key={count}
                    type="button"
                    onClick={() => updateStorageSettings({ maxTrayItems: count })}
                    className={`rounded-lg py-1 text-[14px] font-semibold transition ${
                      settings.storage.maxTrayItems === count
                        ? 'bg-white text-indigo-700 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {count}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex cursor-pointer items-start gap-2.5 text-[14.5px] text-slate-700">
              <input
                type="checkbox"
                checked={settings.storage.includeHistoryJsonOnExport}
                onChange={(e) =>
                  updateStorageSettings({ includeHistoryJsonOnExport: e.target.checked })
                }
                className="mt-0.5 rounded border-slate-300 accent-indigo-600"
              />
              <span>
                <strong className="font-medium text-slate-800">
                  Include prompt &amp; seed manifest on export
                </strong>
                <span className="block text-[13.5px] text-slate-500">
                  Writes an splicy-history.json sidecar alongside exported videos and images.
                </span>
              </span>
            </label>
          </section>
        </div>
      )}

      {/* 7. LOCAL AGENT BRIDGE (Clean Plane 2: Toggle + Permissions + 2 Drill-down Rows!) */}
      {activeCategory === 'agent' && (
        <div className="flex flex-col gap-3.5">
          <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-[15.5px] font-semibold text-slate-900">
                  <Terminal className="h-4.5 w-4.5 text-indigo-600" />
                  Enable Bridge
                </div>
                <p className="mt-1 text-[13.5px] leading-relaxed text-slate-500">
                  Local-only (<code className="text-[14.5px]">127.0.0.1</code>) MCP bridge for coding
                  agents.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={bridgeEnabled}
                onClick={() => void handleSaveBridgeSettings({ enabled: !bridgeEnabled })}
                className={`relative mt-0.5 inline-flex h-6.5 w-12 shrink-0 items-center rounded-full transition-colors ${
                  bridgeEnabled ? 'bg-indigo-600' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                    bridgeEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {bridgeEnabled && (
              <div className="mt-3.5 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-[13.5px]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                        agentBridgeState.status === 'connected'
                          ? 'bg-emerald-500'
                          : agentBridgeState.status === 'auth_error'
                            ? 'bg-red-500'
                            : 'bg-amber-400'
                      }`}
                    />
                    <span className="truncate font-medium text-slate-800">
                      {agentBridgeState.status === 'connected'
                        ? `Connected · :${clampBridgePort(Number(bridgePort))}`
                        : agentBridgeState.status === 'auth_error'
                          ? agentBridgeState.lastError || 'Token rejected'
                          : `Waiting on :${clampBridgePort(Number(bridgePort))}`}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onReconnectAgentBridge()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[14.5px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Retry
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="text-[15.5px] font-semibold text-slate-900">Permissions</div>
            <div className="mt-3 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleSaveBridgeSettings({ mode: 'stage_only' })}
                className={`rounded-xl border px-3.5 py-2.5 text-left transition ${
                  bridgeMode === 'stage_only'
                    ? 'border-indigo-500 bg-indigo-50/70 text-indigo-950'
                    : 'border-slate-200 bg-slate-50/50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <div className="text-[14px] font-semibold">Stage only</div>
                <div className="mt-0.5 text-[14px] leading-snug opacity-80">
                  Prep drafts; you click Generate.
                </div>
              </button>
              <button
                type="button"
                onClick={() => void handleSaveBridgeSettings({ mode: 'allow_submit' })}
                className={`rounded-xl border px-3.5 py-2.5 text-left transition ${
                  bridgeMode === 'allow_submit'
                    ? 'border-indigo-500 bg-indigo-50/70 text-indigo-950'
                    : 'border-slate-200 bg-slate-50/50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <div className="text-[14px] font-semibold">Allow submit</div>
                <div className="mt-0.5 text-[14px] leading-snug opacity-80">
                  Agent can also submit jobs.
                </div>
              </button>
            </div>
          </section>

          {/* Plane 3 Drill-Down Rows */}
          <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <SettingsMenuRow
              icon={<KeyRound className="h-5 w-5" />}
              label="Setup & MCP Config"
              value={`:${clampBridgePort(Number(bridgePort))}`}
              onClick={() => onSelectCategory('agent_setup')}
            />
            <div className="mx-4 border-t border-slate-100" />
            <SettingsMenuRow
              icon={<ShieldCheck className="h-5 w-5" />}
              label="Security & Audit"
              onClick={() => onSelectCategory('agent_audit')}
            />
          </div>
        </div>
      )}

      {/* 7A. AGENT SETUP & MCP CONFIG (Plane 3) */}
      {activeCategory === 'agent_setup' && (
        <div className="flex flex-col gap-3.5">
          <section className="rounded-2xl border border-indigo-200/80 bg-indigo-50/40 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[15.5px] font-semibold text-slate-900">Quick Setup</div>
              <button
                type="button"
                onClick={() =>
                  void copyBridgeText('guide', (p, t) => buildAgentSetupInstructions(p, t))
                }
                className="inline-flex items-center gap-1.5 rounded-full bg-indigo-600 px-3 py-1.5 text-[14.5px] font-semibold text-white shadow-xs transition hover:bg-indigo-700"
              >
                <ClipboardCopy className="h-3.5 w-3.5" />
                {copiedBridgeField === 'guide' ? 'Copied!' : 'Copy Guide'}
              </button>
            </div>
            <ol className="mt-2.5 space-y-2 text-[13.5px] leading-relaxed text-slate-700">
              <li>
                <span className="font-semibold text-slate-900">
                  1. Keep {browserName} running
                </span>{' '}
                with the bridge enabled.
              </li>
              <li>
                <span className="font-semibold text-slate-900">2. Connect your agent:</span> paste
                the copied guide into your agent chat, or paste the MCP JSON below.
              </li>
              <li>
                <span className="font-semibold text-slate-900">3. Or test in Terminal:</span> run
                the command below, then tap Retry.
              </li>
            </ol>

            <div className="mt-3 rounded-xl bg-slate-900 p-3 text-[13.5px] text-slate-100">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px] font-semibold uppercase tracking-wide text-slate-400">
                <span>Terminal Test</span>
                <button
                  type="button"
                  onClick={() =>
                    void copyBridgeText('cmd', (p, t) => buildTerminalTestCommand(p, t, false))
                  }
                  className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[13.5px] font-medium normal-case text-slate-200 hover:bg-slate-700"
                >
                  <ClipboardCopy className="h-3 w-3" />
                  {copiedBridgeField === 'cmd' ? 'Copied!' : 'Copy'}
                </button>
              </div>
              <pre className="overflow-x-auto leading-relaxed">
                {buildTerminalTestCommand(Number(bridgePort), bridgeToken, true)}
              </pre>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="text-[15.5px] font-semibold text-slate-900">Connection &amp; MCP</div>
            <div className="mt-3 grid grid-cols-[110px_1fr] gap-2.5">
              <div>
                <label className="mb-1 block text-[13.5px] font-medium text-slate-700">Port</label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={bridgePort}
                  onChange={(e) => setBridgePort(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-[13.5px] font-medium text-slate-700">Token</label>
                  <button
                    type="button"
                    onClick={() => {
                      const tok = generateBridgeToken();
                      setBridgeToken(tok);
                      setBridgeNotice('New token ready — tap Save.');
                    }}
                    className="text-[14.5px] font-semibold text-indigo-600 hover:text-indigo-700"
                  >
                    Generate
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showBridgeToken ? 'text' : 'password'}
                    value={bridgeToken}
                    onChange={(e) => handleBridgeTokenInput(e.target.value)}
                    placeholder="Paste token"
                    className={`${INPUT_CLASS} pr-10`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowBridgeToken((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    aria-label={showBridgeToken ? 'Hide pairing token' : 'Show pairing token'}
                  >
                    {showBridgeToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-3.5 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSaveBridgeSettings()}
                className="flex-1 rounded-full bg-[#222120] py-2.5 text-[14px] font-semibold text-white transition hover:bg-[#383634]"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() =>
                  void copyBridgeText('mcp', (p, t) => buildMcpConfigJson(p, t, false))
                }
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-4 py-2.5 text-[14px] font-semibold text-slate-700 transition hover:bg-slate-100"
              >
                <ClipboardCopy className="h-4 w-4" />
                {copiedBridgeField === 'mcp' ? 'Copied!' : 'MCP JSON'}
              </button>
            </div>

            {bridgeNotice && (
              <p className="mt-2.5 text-[14.5px] font-medium text-indigo-700">{bridgeNotice}</p>
            )}

            <pre className="mt-3 overflow-x-auto rounded-xl bg-slate-900 p-3 text-[13.5px] leading-relaxed text-slate-100">
              {buildMcpConfigJson(Number(bridgePort), bridgeToken, true)}
            </pre>
          </section>
        </div>
      )}

      {/* 7B. AGENT SECURITY & AUDIT (Plane 3) */}
      {activeCategory === 'agent_audit' && (
        <div className="flex flex-col gap-3.5">
          <section className="rounded-2xl border border-amber-200/90 bg-amber-50/70 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-[14.5px] font-bold text-amber-950">
                <ShieldCheck className="h-4.5 w-4.5 shrink-0 text-amber-700" />
                <span>Audit Prompt</span>
              </div>
              <button
                type="button"
                onClick={() => void copyAuditPrompt()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-amber-900 px-3 py-1.5 text-[14.5px] font-semibold text-white transition hover:bg-amber-950"
              >
                <ClipboardCopy className="h-3.5 w-3.5" />
                {copiedBridgeField === 'audit' ? 'Copied!' : 'Copy'}
              </button>
            </div>
            <p className="mt-2.5 select-all rounded-xl border border-amber-200/80 bg-white/90 px-3 py-2.5 text-[13.5px] font-semibold leading-relaxed text-slate-900">
              {SECURITY_AUDIT_PROMPT}
            </p>
          </section>

          <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/50 p-4 text-[13.5px] leading-relaxed text-slate-600">
            <div className="mb-2 flex items-center gap-2 text-[14.5px] font-semibold text-emerald-900">
              <ShieldCheck className="h-4.5 w-4.5 text-emerald-600" />
              Security Boundary
            </div>
            <ul className="list-disc space-y-1.5 pl-4">
              <li>Off by default — zero localhost traffic until enabled.</li>
              <li>Bound to 127.0.0.1 only, with pairing token and Origin check.</li>
              <li>Never exposes API keys or runs arbitrary page scripts.</li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

function SettingsMenuRow({
  icon,
  label,
  value,
  dotColor,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  value?: string;
  dotColor?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center justify-between gap-3 px-4 py-4 text-left transition hover:bg-[#f7f5f2] active:bg-[#efece8]"
    >
      <div className="flex min-w-0 items-center gap-3.5">
        <span className="relative shrink-0 text-[#4a4447]">
          {icon}
          {dotColor && (
            <span
              className={`absolute -top-0.5 -right-1 h-2.5 w-2.5 rounded-full ring-2 ring-white ${dotColor}`}
            />
          )}
        </span>
        <span className="truncate text-[16px] font-medium text-[#222120]">{label}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {value && <span className="text-[14px] text-[#7c7277]">{value}</span>}
        <ChevronRight className="h-5 w-5 text-[#a19a9d]" />
      </div>
    </button>
  );
}

function StatPill({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-200/70 bg-slate-50/80 px-3 py-2.5">
      <div className="text-[14.5px] font-medium text-slate-500">{label}</div>
      <div className="mt-0.5 text-[14.5px] font-semibold text-slate-900">{value}</div>
    </div>
  );
}

function ResultBanner({ result }: { result: TestResult }) {
  return (
    <div
      className={`rounded-2xl border p-3.5 text-[14.5px] ${
        result.ok
          ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
          : 'border-red-200 bg-red-50 text-red-900'
      }`}
    >
      <div className="flex items-center gap-2 font-semibold">
        {result.ok ? (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
        ) : (
          <XCircle className="h-4 w-4 shrink-0 text-red-600" />
        )}
        {result.summary}
      </div>
      {result.details.length > 0 && (
        <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[13.5px] opacity-90">
          {result.details.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
