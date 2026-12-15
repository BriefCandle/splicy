import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  Clock,
  Images,
  Menu,
  Sparkles,
  Terminal,
} from 'lucide-react';
import {
  normalizeUserEndpointUrl,
  probeOpenAiChatModel,
  ProviderClient,
  resolveEffectiveVideoMode,
  shortenEndpointHost,
  type ParsedMultiSetupToken,
} from '../lib/api';
import {
  formatBytes,
  planCachePrune,
  resolveImageNormalizeOptions,
} from '../lib/cache-policy';
import {
  clearJobRecords,
  clearTrayItems,
  computeStorageUsage,
  deleteCachedOutput,
  deleteJobRecord,
  deleteTrayItem,
  getCachedOutputBlobs,
  listCachedOutputSummaries,
  listJobRecords,
  listTrayItems,
  pruneCachedMediaBlobs,
  requestBrowserPersistentStorage,
  saveCachedMediaBlob,
  saveJobRecord,
  saveJobRecordsBatch,
  saveTrayItem,
  setCachedOutputPinned,
  setTrayItemPinned,
} from '../lib/db';
import {
  buildIdeaSignature,
  enhancePromptWithVisionLlm,
  estimatePromptTokens,
  isEnhancerConfigured,
  MAX_PROMPT_TOKENS,
  VISION_MAX_PX,
  type EnhancerInputImage,
} from '../lib/enhancer';
import { expandSlotMentionsForLlm } from '../lib/slot-mentions';
import { JobEventsManager } from '../lib/events';
import {
  buildExportFilename,
  buildHistoryBackupJson,
  exportMediaAsZip,
  exportMediaToDirectory,
  parseHistoryBackupJson,
  type ExportMediaItem,
} from '../lib/exporter';
import {
  blobToDataUri,
  blobToVisionDataUri,
  createTinyThumbDataUri,
  deriveImageLabel,
  extractDroppedWebImage,
  normalizeImageBlob,
  type DroppedMediaPayload,
} from '../lib/image-prep';
import {
  areVideoAndImageSameEndpoint,
  clearLegacyCachedJobs,
  DEFAULT_COMPOSE_DRAFT,
  DEFAULT_EXTENSION_SETTINGS,
  loadComposeDraft,
  loadLegacyCachedJobs,
  loadSettings,
  resolveModalityEndpoint,
  saveComposeDraft,
  saveSettings,
} from '../lib/storage';
import {
  CANVAS_BY_ASPECT,
  isTerminalStatus,
  VIDEO_DURATIONS,
  type AgentBridgeRuntimeState,
  type AspectPreset,
  type CachedOutputSummary,
  type ComposeDraftState,
  type ExtensionSettings,
  type SplicyRuntimeMessage,
  type LiveConnectionState,
  type LocalJobInputRef,
  type MediaTrayItem,
  type ProviderBalance,
  type ProviderJob,
  type ProviderQuote,
  type StorageUsageStats,
  type VideoDuration,
  type VideoMode,
} from '../lib/types';
import { mergeProviderJobs, normalizeJobStatusAndStage } from '../lib/progress';
import { ConfirmDialog, type ConfirmDialogRequest } from './components/ConfirmDialog';
import { HistoryView } from './components/HistoryView';
import { ImagesView } from './components/ImagesView';
import { MediaLightbox, type LightboxTarget } from './components/MediaLightbox';
import {
  parentSettingsCategory,
  SETTINGS_PAGE_TITLES,
  SettingsTab,
  type ApiSubTab,
  type SettingsCategory,
} from './components/SettingsTab';
import type { ExportProgressState } from './components/StorageAlertBanner';
import { StudioView } from './components/StudioView';

type BottomTab = 'studio' | 'images' | 'history';

function mergeJobPreservingLocalMeta(
  existing: ProviderJob | undefined,
  incoming: ProviderJob,
  endpointOrigin?: string | null,
): ProviderJob {
  return mergeProviderJobs(existing, incoming, endpointOrigin);
}

function aspectFromCanvas(
  canvas: [number, number] | null | undefined,
  modality: 'video' | 'image',
): AspectPreset {
  if (canvas && canvas.length === 2) {
    const [w, h] = canvas;
    if (w > h) return '16:9';
    if (w === h && modality === 'image') return '1:1';
  }
  return '9:16';
}

export function App() {
  const [activeTab, setActiveTab] = useState<BottomTab>('studio');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory>('menu');
  const [settingsNavDir, setSettingsNavDir] = useState<'forward' | 'back'>('forward');
  const [settingsOpenedDirect, setSettingsOpenedDirect] = useState(false);
  const [settingsApiTab, setSettingsApiTab] = useState<ApiSubTab>('vid');

  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_EXTENSION_SETTINGS);
  const [draft, setDraft] = useState<ComposeDraftState>(DEFAULT_COMPOSE_DRAFT);
  const [trayItems, setTrayItems] = useState<MediaTrayItem[]>([]);
  const [jobs, setJobs] = useState<ProviderJob[]>([]);
  const [cacheSummaries, setCacheSummaries] = useState<CachedOutputSummary[]>([]);
  const [storageUsage, setStorageUsage] = useState<StorageUsageStats | null>(null);
  const [warningDismissed, setWarningDismissed] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgressState | null>(null);

  const [lightboxTarget, setLightboxTarget] = useState<LightboxTarget | null>(null);
  const [detailJob, setDetailJob] = useState<ProviderJob | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogRequest | null>(null);
  const [cachingJobIds, setCachingJobIds] = useState<ReadonlySet<string>>(() => new Set());

  const [videoBalance, setVideoBalance] = useState<ProviderBalance | null>(null);
  const [imageBalance, setImageBalance] = useState<ProviderBalance | null>(null);
  const [quote, setQuote] = useState<ProviderQuote | null>(null);
  const [videoLiveState, setVideoLiveState] = useState<LiveConnectionState>('idle');
  const [imageLiveState, setImageLiveState] = useState<LiveConnectionState>('idle');
  const [agentBridgeState, setAgentBridgeState] = useState<AgentBridgeRuntimeState>({
    status: 'disabled',
    lastError: null,
  });
  const [submitting, setSubmitting] = useState(false);
  const [submittingStage, setSubmittingStage] = useState<'idle' | 'enhancing' | 'submitting'>('idle');
  const [enhancing, setEnhancing] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [recentlyAddedIds, setRecentlyAddedIds] = useState<Set<string>>(() => new Set());
  const [refreshing, setRefreshing] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    id: number;
    message: string;
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const videoEndpoint = useMemo(() => resolveModalityEndpoint(settings, 'video'), [settings]);
  const imageEndpoint = useMemo(() => resolveModalityEndpoint(settings, 'image'), [settings]);
  const sameVidPicEndpoint = useMemo(() => areVideoAndImageSameEndpoint(settings), [settings]);

  const videoClient = useMemo(
    () => (videoEndpoint.apiBaseUrl ? new ProviderClient(videoEndpoint) : null),
    [videoEndpoint],
  );
  const imageClient = useMemo(
    () => (imageEndpoint.apiBaseUrl ? new ProviderClient(imageEndpoint) : null),
    [imageEndpoint],
  );

  const activeClient = draft.modality === 'image' ? imageClient : videoClient;
  const isConfigured = Boolean(activeClient?.isConfigured());
  const anyGenerationConfigured = Boolean(videoClient?.isConfigured() || imageClient?.isConfigured());
  const isEnhancerReady = isEnhancerConfigured(settings.enhancer);

  const videoOrigin = useMemo(() => {
    try {
      return videoEndpoint.apiBaseUrl ? new URL(videoEndpoint.apiBaseUrl).origin : null;
    } catch {
      return null;
    }
  }, [videoEndpoint.apiBaseUrl]);

  const imageOrigin = useMemo(() => {
    try {
      return imageEndpoint.apiBaseUrl ? new URL(imageEndpoint.apiBaseUrl).origin : null;
    } catch {
      return null;
    }
  }, [imageEndpoint.apiBaseUrl]);

  const activeBaseUrl =
    draft.modality === 'image' ? imageEndpoint.apiBaseUrl : videoEndpoint.apiBaseUrl;
  const shortHost = useMemo(() => shortenEndpointHost(activeBaseUrl), [activeBaseUrl]);

  const activeBalance =
    draft.modality === 'image'
      ? sameVidPicEndpoint
        ? videoBalance
        : imageBalance
      : videoBalance;

  const liveState: LiveConnectionState = useMemo(() => {
    if (draft.modality === 'image' && !sameVidPicEndpoint) {
      return imageLiveState;
    }
    if (videoLiveState === 'live' || imageLiveState === 'live') return 'live';
    if (videoLiveState === 'fallback' || imageLiveState === 'fallback') return 'fallback';
    if (videoLiveState === 'connecting' || imageLiveState === 'connecting') return 'connecting';
    return videoLiveState;
  }, [draft.modality, imageLiveState, sameVidPicEndpoint, videoLiveState]);

  const resolveClientForJob = useCallback(
    (job: ProviderJob): ProviderClient | null => {
      if (job.modality === 'image') {
        if (imageClient?.isConfigured()) return imageClient;
        if (job.endpointOrigin && videoOrigin && job.endpointOrigin === videoOrigin && videoClient?.isConfigured()) {
          return videoClient;
        }
        return null;
      }
      if (videoClient?.isConfigured()) return videoClient;
      if (job.endpointOrigin && imageOrigin && job.endpointOrigin === imageOrigin && imageClient?.isConfigured()) {
        return imageClient;
      }
      return null;
    },
    [imageClient, imageOrigin, videoClient, videoOrigin],
  );

  const jobsRef = useRef<ProviderJob[]>(jobs);
  jobsRef.current = jobs;

  const settingsRef = useRef<ExtensionSettings>(settings);
  settingsRef.current = settings;

  const eventsRef = useRef<JobEventsManager[]>([]);
  const inFlightCacheRef = useRef<Set<string>>(new Set());
  const hasClipboardPermRef = useRef<boolean>(false);

  const cacheSummaryMap = useMemo(
    () => new Map(cacheSummaries.map((s) => [s.jobId, s])),
    [cacheSummaries],
  );

  const jobsById = useMemo(() => new Map(jobs.map((j) => [j.jobId, j])), [jobs]);

  const prunePlan = useMemo(
    () =>
      planCachePrune({
        summaries: cacheSummaries,
        jobsById,
        limitMb: settings.storage.cacheLimitMb,
        warnThresholdPct: settings.storage.warnThresholdPct,
      }),
    [cacheSummaries, jobsById, settings.storage.cacheLimitMb, settings.storage.warnThresholdPct],
  );

  const markRecentlyAdded = useCallback((itemId: string) => {
    setRecentlyAddedIds((prev) => {
      const next = new Set(prev);
      next.add(itemId);
      return next;
    });
    window.setTimeout(() => {
      setRecentlyAddedIds((prev) => {
        if (!prev.has(itemId)) return prev;
        const next = new Set(prev);
        next.delete(itemId);
        return next;
      });
    }, 950);
  }, []);

  const showToast = useCallback(
    (
      message: string,
      action?: { label: string; onAction: () => void; durationMs?: number },
    ) => {
      const id = Date.now() + Math.random();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({
        id,
        message,
        actionLabel: action?.label,
        onAction: action?.onAction,
      });
      const ttl = action?.durationMs ?? (action ? 9500 : 3600);
      toastTimerRef.current = window.setTimeout(() => {
        setToast((curr) => (curr?.id === id ? null : curr));
      }, ttl);
    },
    [],
  );

  const refreshStorageStats = useCallback(async (overrideLimitMb?: number) => {
    const limitMb = overrideLimitMb ?? settingsRef.current.storage.cacheLimitMb;
    const [summaries, usage] = await Promise.all([
      listCachedOutputSummaries(),
      computeStorageUsage(limitMb),
    ]);
    setCacheSummaries(summaries);
    setStorageUsage(usage);
    return { summaries, usage };
  }, []);

  const updateDraft = useCallback((updater: (prev: ComposeDraftState) => ComposeDraftState) => {
    setDraft((prev) => {
      const next = updater(prev);
      void saveComposeDraft(next);
      return next;
    });
  }, []);

  const cacheCompletedMediaBlob = useCallback(
    async (job: ProviderJob, blob: Blob, pinned?: boolean) => {
      const storageCfg = settingsRef.current.storage;
      if (storageCfg.cacheLimitMb <= 0 && !pinned) return;

      await saveCachedMediaBlob({
        jobId: job.jobId,
        modality: job.modality,
        blob,
        pinned,
      });

      const { summaries } = await refreshStorageStats();
      const currentJobsMap = new Map(jobsRef.current.map((j) => [j.jobId, j]));
      currentJobsMap.set(job.jobId, job);

      const plan = planCachePrune({
        summaries,
        jobsById: currentJobsMap,
        limitMb: storageCfg.cacheLimitMb,
        warnThresholdPct: storageCfg.warnThresholdPct,
      });

      if (plan.status === 'over_limit') {
        if (storageCfg.prunePolicy === 'auto' && plan.candidates.length > 0) {
          const idsToPrune = plan.candidates.map((c) => c.jobId);
          const { prunedCount, freedBytes } = await pruneCachedMediaBlobs(idsToPrune);
          await refreshStorageStats();
          if (prunedCount > 0) {
            showToast(
              `Auto-pruned ${prunedCount} old file${prunedCount === 1 ? '' : 's'} (${formatBytes(freedBytes)})`,
            );
          }
        } else if (storageCfg.prunePolicy === 'ask') {
          setWarningDismissed(false);
          showToast('Local cache limit reached — review & export old media in History or Storage.');
        }
      }
    },
    [refreshStorageStats, showToast],
  );

  const maybeAutoCacheLocalJob = useCallback(
    (job: ProviderJob) => {
      const storageCfg = settingsRef.current.storage;
      const jobClient = resolveClientForJob(job);
      if (!jobClient || !jobClient.isConfigured()) return;
      if (job.status !== 'completed' || job.source !== 'local') return;
      if (!storageCfg.autoCacheNewOutputs || storageCfg.cacheLimitMb <= 0) return;

      const sourcePath = job.dataUri || job.outputUrl;
      if (!sourcePath) return;
      if (inFlightCacheRef.current.has(job.jobId)) return;

      inFlightCacheRef.current.add(job.jobId);
      setCachingJobIds(new Set(inFlightCacheRef.current));
      void (async () => {
        try {
          const existing = await getCachedOutputBlobs(job.jobId).catch(() => null);
          if (existing?.blob) return;
          const blob = await jobClient.fetchMediaBlob(sourcePath);
          await cacheCompletedMediaBlob(job, blob);
        } catch {
          // Non-fatal: card can still load on demand
        } finally {
          inFlightCacheRef.current.delete(job.jobId);
          setCachingJobIds(new Set(inFlightCacheRef.current));
        }
      })();
    },
    [resolveClientForJob, cacheCompletedMediaBlob],
  );

  const mergeJobUpdate = useCallback(
    (updated: ProviderJob, originOverride?: string | null) => {
      const fallbackOrigin =
        originOverride !== undefined
          ? originOverride
          : updated.modality === 'image'
            ? imageOrigin
            : videoOrigin;
      let mergedResult: ProviderJob = updated;
      setJobs((prev) => {
        const idx = prev.findIndex((j) => j.jobId === updated.jobId);
        const existing = idx >= 0 ? prev[idx] : undefined;
        mergedResult = mergeJobPreservingLocalMeta(existing, updated, fallbackOrigin);
        const next =
          idx >= 0
            ? prev.map((j, i) => (i === idx ? mergedResult : j))
            : [mergedResult, ...prev];
        void saveJobRecord(mergedResult);
        return next;
      });
      if (mergedResult.status === 'completed' && mergedResult.source === 'local') {
        maybeAutoCacheLocalJob(mergedResult);
      }
    },
    [imageOrigin, maybeAutoCacheLocalJob, videoOrigin],
  );

  const mergeBatchJobs = useCallback(
    (incoming: ProviderJob[], originOverride?: string | null) => {
      const newlyCompletedLocal: ProviderJob[] = [];
      setJobs((prev) => {
        const byId = new Map(prev.map((j) => [j.jobId, j]));
        const toPersist: ProviderJob[] = [];
        for (const raw of incoming) {
          const existing = byId.get(raw.jobId);
          const fallbackOrigin =
            originOverride !== undefined
              ? originOverride
              : raw.modality === 'image'
                ? imageOrigin
                : videoOrigin;
          const merged = mergeJobPreservingLocalMeta(existing, raw, fallbackOrigin);
          byId.set(raw.jobId, merged);
          toPersist.push(merged);
          if (merged.status === 'completed' && merged.source === 'local') {
            newlyCompletedLocal.push(merged);
          }
        }
        const sorted = Array.from(byId.values()).sort(
          (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0),
        );
        void saveJobRecordsBatch(toPersist);
        return sorted;
      });
      for (const localDone of newlyCompletedLocal) {
        maybeAutoCacheLocalJob(localDone);
      }
    },
    [imageOrigin, maybeAutoCacheLocalJob, videoOrigin],
  );

  const refreshTray = useCallback(
    async (newlyAddedId?: string) => {
      const items = await listTrayItems();
      setTrayItems(items);
      const validIds = new Set(items.map((i) => i.id));
      setDraft((prev) => {
        const first =
          prev.fl2va.firstFrameId && validIds.has(prev.fl2va.firstFrameId)
            ? prev.fl2va.firstFrameId
            : null;
        const last =
          prev.fl2va.lastFrameId && validIds.has(prev.fl2va.lastFrameId)
            ? prev.fl2va.lastFrameId
            : null;
        const flRefs: [string | null, string | null] = [
          prev.fl2va.refSlots?.[0] && validIds.has(prev.fl2va.refSlots[0])
            ? prev.fl2va.refSlots[0]
            : null,
          prev.fl2va.refSlots?.[1] && validIds.has(prev.fl2va.refSlots[1])
            ? prev.fl2va.refSlots[1]
            : null,
        ];
        const rSlots: [string | null, string | null, string | null] = [
          prev.ref2va.slots[0] && validIds.has(prev.ref2va.slots[0]) ? prev.ref2va.slots[0] : null,
          prev.ref2va.slots[1] && validIds.has(prev.ref2va.slots[1]) ? prev.ref2va.slots[1] : null,
          prev.ref2va.slots[2] && validIds.has(prev.ref2va.slots[2]) ? prev.ref2va.slots[2] : null,
        ];
        const iSlots: [string | null, string | null, string | null] = [
          prev.imageRefs.slots[0] && validIds.has(prev.imageRefs.slots[0])
            ? prev.imageRefs.slots[0]
            : null,
          prev.imageRefs.slots[1] && validIds.has(prev.imageRefs.slots[1])
            ? prev.imageRefs.slots[1]
            : null,
          prev.imageRefs.slots[2] && validIds.has(prev.imageRefs.slots[2])
            ? prev.imageRefs.slots[2]
            : null,
        ];

        // Auto-assign the first captured image if the active mode's primary slot is empty
        let nextFirst = first;
        const nextR = [...rSlots] as [string | null, string | null, string | null];
        const nextI = [...iSlots] as [string | null, string | null, string | null];
        if (newlyAddedId && validIds.has(newlyAddedId)) {
          if (prev.modality === 'video' && prev.videoMode === 'fl2va' && !nextFirst) {
            nextFirst = newlyAddedId;
          } else if (prev.modality === 'video' && prev.videoMode === 'ref2va') {
            const emptyIdx = nextR.findIndex((s) => !s);
            if (emptyIdx >= 0) nextR[emptyIdx] = newlyAddedId;
          } else if (prev.modality === 'image') {
            const emptyIdx = nextI.findIndex((s) => !s);
            if (emptyIdx >= 0) nextI[emptyIdx] = newlyAddedId;
          }
        }

        const next: ComposeDraftState = {
          ...prev,
          fl2va: { firstFrameId: nextFirst, lastFrameId: last, refSlots: flRefs },
          ref2va: { slots: nextR },
          imageRefs: { slots: nextI },
        };
        void saveComposeDraft(next);
        return next;
      });
      void refreshStorageStats();
    },
    [refreshStorageStats],
  );

  // Initial load & v1 -> v2 job migration
  useEffect(() => {
    void (async () => {
      const [loadedSettings, loadedDraft, idbJobs, legacyJobs] = await Promise.all([
        loadSettings(),
        loadComposeDraft(),
        listJobRecords().catch(() => [] as ProviderJob[]),
        loadLegacyCachedJobs().catch(() => [] as ProviderJob[]),
      ]);

      setSettings(loadedSettings);
      settingsRef.current = loadedSettings;
      setDraft(loadedDraft);

      const mergedMap = new Map<string, ProviderJob>();
      let migrated = false;
      for (const j of idbJobs) {
        const norm = normalizeJobStatusAndStage(j.status, j.stage);
        if (norm.status !== j.status || norm.stage !== j.stage) {
          migrated = true;
        }
        mergedMap.set(j.jobId, { ...j, status: norm.status, stage: norm.stage });
      }
      for (const oldJob of legacyJobs) {
        if (!mergedMap.has(oldJob.jobId)) {
          const norm = normalizeJobStatusAndStage(oldJob.status, oldJob.stage);
          mergedMap.set(oldJob.jobId, {
            ...oldJob,
            status: norm.status,
            stage: norm.stage,
            source: oldJob.source ?? 'local',
          });
          migrated = true;
        }
      }
      const allJobs = Array.from(mergedMap.values()).sort(
        (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0),
      );
      if (migrated) {
        await saveJobRecordsBatch(allJobs).catch(() => {});
      }
      if (legacyJobs.length > 0) {
        await clearLegacyCachedJobs().catch(() => {});
      }

      setJobs(allJobs);
      await refreshTray();
      await refreshStorageStats(loadedSettings.storage.cacheLimitMb);
      const hasVid = Boolean(loadedSettings.apiBaseUrl && loadedSettings.apiKey);
      const hasPic = Boolean(loadedSettings.imageApiBaseUrl && loadedSettings.imageApiKey);
      if (!hasVid && !hasPic) {
        setSettingsCategory('api');
        setSettingsApiTab(loadedDraft.modality === 'image' ? 'pic' : 'vid');
        setSettingsOpen(true);
      }
    })();
  }, [refreshTray, refreshStorageStats]);

  // Hydrate initial local agent bridge status from service worker
  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    void chrome.runtime
      .sendMessage({ type: 'AGENT_BRIDGE_GET_STATUS' })
      .then((res) => {
        const state = (res as { state?: AgentBridgeRuntimeState } | undefined)?.state;
        if (state && typeof state.status === 'string') {
          setAgentBridgeState(state);
        }
      })
      .catch(() => {});
  }, []);

  // Listen for background capture & local agent bridge broadcasts
  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;
    const listener = (raw: unknown) => {
      const msg = raw as SplicyRuntimeMessage | null;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'TRAY_UPDATED') {
        if (msg.addedId) markRecentlyAdded(msg.addedId);
        void refreshTray(msg.addedId);
        setSettingsOpen(false);
        setActiveTab((prev) => (prev === 'images' ? 'images' : 'studio'));
        if (msg.toast) showToast(msg.toast);
      } else if (msg.type === 'AGENT_BRIDGE_STATUS') {
        setAgentBridgeState(msg.state);
      } else if (msg.type === 'AGENT_STATE_CHANGED') {
        const areas = new Set(msg.areas ?? []);
        if (areas.has('tray')) void refreshTray();
        if (areas.has('draft')) void loadComposeDraft().then(setDraft);
        if (areas.has('jobs')) {
          void listJobRecords().then((records) => {
            setJobs(records);
            if (msg.focus?.jobId) {
              const found = records.find((j) => j.jobId === msg.focus?.jobId);
              if (found) setDetailJob(found);
            }
          });
        } else if (msg.focus?.jobId) {
          const found = jobsRef.current.find((j) => j.jobId === msg.focus?.jobId);
          if (found) setDetailJob(found);
        }
        if (areas.has('settings')) {
          void loadSettings().then((next) => {
            setSettings(next);
            void refreshStorageStats(next.storage.cacheLimitMb);
          });
        } else if (areas.has('storage')) {
          void refreshStorageStats();
        }
        if (areas.has('balance')) {
          if (videoClient?.isConfigured()) {
            void videoClient
              .getBalance()
              .then((b) => b && setVideoBalance(b))
              .catch(() => {});
          }
          if (imageClient?.isConfigured() && !sameVidPicEndpoint) {
            void imageClient
              .getBalance()
              .then((b) => b && setImageBalance(b))
              .catch(() => {});
          }
        }
        if (msg.focus?.tab) {
          setSettingsOpen(false);
          setActiveTab(msg.focus.tab);
        }
        if (msg.toast) showToast(msg.toast);
      } else if (msg.type === 'CAPTURE_ERROR') {
        if (
          msg.message.includes('less than the existing version') &&
          typeof chrome !== 'undefined' &&
          typeof chrome.runtime?.reload === 'function'
        ) {
          showToast('Background worker is on an older version — reload Splicy to fix.', {
            label: 'Reload',
            onAction: () => chrome.runtime.reload(),
          });
        } else {
          showToast(msg.message);
        }
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [imageClient, markRecentlyAdded, refreshStorageStats, refreshTray, sameVidPicEndpoint, showToast, videoClient]);

  const refreshRemoteState = useCallback(async () => {
    const hasVid = Boolean(videoClient?.isConfigured());
    const hasPic = Boolean(imageClient?.isConfigured());
    if (!hasVid && !hasPic) return;
    setRefreshing(true);
    try {
      const storageCfg = settingsRef.current.storage;
      const tasks: Promise<void>[] = [];

      if (hasVid && videoClient) {
        tasks.push(
          Promise.all([
            videoClient.getBalance().catch(() => null),
            storageCfg.syncRemoteHistory
              ? videoClient.listJobs({ limit: storageCfg.remoteHistoryLimit }).catch(() => null)
              : Promise.resolve(null),
          ]).then(([bal, remoteJobs]) => {
            if (bal) setVideoBalance(bal);
            if (remoteJobs) {
              mergeBatchJobs(
                remoteJobs.map((j) => ({ ...j, source: 'remote' })),
                videoOrigin,
              );
            }
          }),
        );
      }

      if (hasPic && imageClient && !sameVidPicEndpoint) {
        tasks.push(
          Promise.all([
            imageClient.getBalance().catch(() => null),
            storageCfg.syncRemoteHistory
              ? imageClient.listJobs({ limit: storageCfg.remoteHistoryLimit }).catch(() => null)
              : Promise.resolve(null),
          ]).then(([bal, remoteJobs]) => {
            if (bal) setImageBalance(bal);
            if (remoteJobs) {
              mergeBatchJobs(
                remoteJobs.map((j) => ({ ...j, source: 'remote' })),
                imageOrigin,
              );
            }
          }),
        );
      }

      await Promise.all(tasks);
    } finally {
      setRefreshing(false);
    }
  }, [imageClient, imageOrigin, mergeBatchJobs, sameVidPicEndpoint, videoClient, videoOrigin]);

  useEffect(() => {
    if (!videoClient?.isConfigured()) {
      setVideoBalance(null);
      setVideoLiveState('idle');
    }
    if (!imageClient?.isConfigured()) {
      setImageBalance(null);
      setImageLiveState('idle');
    }
    if (!anyGenerationConfigured) return;
    void refreshRemoteState();
  }, [anyGenerationConfigured, imageClient, refreshRemoteState, videoClient]);

  useEffect(() => {
    const managers: JobEventsManager[] = [];

    if (videoClient?.isConfigured()) {
      const vidManager = new JobEventsManager({
        client: videoClient,
        getActiveJobIds: () =>
          jobsRef.current
            .filter(
              (j) =>
                !isTerminalStatus(j.status) &&
                (sameVidPicEndpoint || j.modality === 'video'),
            )
            .map((j) => j.jobId),
        onJobUpdate: (job) => {
          mergeJobUpdate(job, videoOrigin);
          if (isTerminalStatus(job.status)) {
            void videoClient
              .getBalance()
              .then((b) => b && setVideoBalance(b))
              .catch(() => {});
          }
        },
        onBatchSync: (synced) => mergeBatchJobs(synced, videoOrigin),
        onStateChange: setVideoLiveState,
      });
      managers.push(vidManager);
    }

    if (imageClient?.isConfigured() && !sameVidPicEndpoint) {
      const imgManager = new JobEventsManager({
        client: imageClient,
        getActiveJobIds: () =>
          jobsRef.current
            .filter((j) => !isTerminalStatus(j.status) && j.modality === 'image')
            .map((j) => j.jobId),
        onJobUpdate: (job) => {
          mergeJobUpdate(job, imageOrigin);
          if (isTerminalStatus(job.status)) {
            void imageClient
              .getBalance()
              .then((b) => b && setImageBalance(b))
              .catch(() => {});
          }
        },
        onBatchSync: (synced) => mergeBatchJobs(synced, imageOrigin),
        onStateChange: setImageLiveState,
      });
      managers.push(imgManager);
    }

    eventsRef.current = managers;
    for (const m of managers) m.start();

    const onVisibility = () => {
      for (const m of managers) m.setVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      for (const m of managers) m.stop();
      eventsRef.current = [];
    };
  }, [imageClient, imageOrigin, mergeBatchJobs, mergeJobUpdate, sameVidPicEndpoint, videoClient, videoOrigin]);

  const activeCount = useMemo(
    () => jobs.filter((j) => !isTerminalStatus(j.status)).length,
    [jobs],
  );
  useEffect(() => {
    for (const m of eventsRef.current) m.notifyActiveJobsChanged();
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      void chrome.runtime
        .sendMessage({ type: 'ACTIVE_JOBS_COUNT', count: activeCount })
        .catch(() => {});
    }
  }, [activeCount]);

  const effectiveVideoMode = useMemo(() => resolveEffectiveVideoMode(draft), [draft]);

  // Debounced pre-submit credit quote
  useEffect(() => {
    if (!activeClient || !activeClient.isConfigured() || activeTab !== 'studio' || settingsOpen) {
      setQuote(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const payload =
        draft.modality === 'video'
          ? {
              version: 1,
              requestId: 'quote_preview',
              modality: 'video',
              spec: {
                mode: effectiveVideoMode,
                duration: draft.duration,
                canvas: CANVAS_BY_ASPECT[draft.videoAspect],
                prompt: 'preview',
              },
            }
          : {
              version: 1,
              requestId: 'quote_preview',
              modality: 'image',
              spec: {
                canvas: CANVAS_BY_ASPECT[draft.imageAspect],
                prompt: 'preview',
              },
            };
      void activeClient
        .quoteJob(payload, controller.signal)
        .then((q) => {
          if (!controller.signal.aborted) setQuote(q);
        })
        .catch(() => {
          if (!controller.signal.aborted) setQuote(null);
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    activeClient,
    activeTab,
    settingsOpen,
    draft.modality,
    effectiveVideoMode,
    draft.duration,
    draft.videoAspect,
    draft.imageAspect,
  ]);

  const addLocalBlobToTray = useCallback(
    async (
      blob: Blob,
      labelSource: string,
      captureKind: MediaTrayItem['captureKind'],
      meta?: { sourceJobId?: string; sourceUrl?: string },
    ) => {
      const storageCfg = settingsRef.current.storage;
      const normOpts = resolveImageNormalizeOptions(storageCfg);
      const prepared = await normalizeImageBlob(blob, normOpts);
      const item: MediaTrayItem = {
        id: `img_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        blob: prepared.blob,
        thumbnailBlob: prepared.thumbnailBlob,
        mimeType: prepared.mimeType,
        width: prepared.width,
        height: prepared.height,
        bytes: prepared.bytes,
        label: deriveImageLabel(labelSource, 'Image'),
        captureKind,
        addedAt: Date.now(),
        pinned: false,
        ...(meta?.sourceJobId ? { sourceJobId: meta.sourceJobId } : {}),
        ...(meta?.sourceUrl ? { sourceUrl: meta.sourceUrl } : {}),
      };
      await saveTrayItem(item, storageCfg.maxTrayItems);
      markRecentlyAdded(item.id);
      await refreshTray(item.id);
      return item;
    },
    [markRecentlyAdded, refreshTray],
  );

  // Global Cmd/Ctrl+V image paste support inside Side Panel
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const entry of Array.from(items)) {
        if (entry.type.startsWith('image/')) {
          const file = entry.getAsFile();
          if (file) {
            e.preventDefault();
            void addLocalBlobToTray(file, 'Pasted image', 'paste')
              .then((saved) => {
                setSettingsOpen(false);
                setActiveTab((prev) => (prev === 'images' ? 'images' : 'studio'));
                showToast(`Pasted image (${saved.width}×${saved.height})`);
              })
              .catch(() => showToast('Could not read pasted image.'));
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [addLocalBlobToTray, showToast]);

  // Pre-check optional clipboardRead permission so clicking Paste can request it synchronously inside the user gesture
  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.permissions?.contains) return;
    void chrome.permissions
      .contains({ permissions: ['clipboardRead'] })
      .then((granted) => {
        hasClipboardPermRef.current = Boolean(granted);
      })
      .catch(() => {});
  }, []);

  const handlePasteFromClipboard = useCallback(async () => {
    if (pasting) return;
    if (typeof navigator === 'undefined' || !navigator.clipboard?.read) {
      showToast('Clipboard read unavailable — click here and press ⌘/Ctrl+V.');
      return;
    }

    if (
      typeof chrome !== 'undefined' &&
      chrome.permissions?.request &&
      !hasClipboardPermRef.current
    ) {
      try {
        const granted = await chrome.permissions.request({ permissions: ['clipboardRead'] });
        hasClipboardPermRef.current = Boolean(granted);
        if (!granted) {
          showToast('Clipboard permission not granted — press ⌘/Ctrl+V instead.');
          return;
        }
      } catch {
        // Fall through and try navigator.clipboard.read() directly
      }
    }

    setPasting(true);
    try {
      const clipboardItems = await navigator.clipboard.read();
      let addedCount = 0;
      let lastSaved: MediaTrayItem | null = null;
      const preferredOrder = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'];

      for (const entry of clipboardItems) {
        const imageType =
          preferredOrder.find((t) => entry.types.includes(t)) ??
          entry.types.find((t) => t.startsWith('image/'));
        if (!imageType) continue;
        try {
          const blob = await entry.getType(imageType);
          if (blob && blob.size > 0) {
            lastSaved = await addLocalBlobToTray(blob, 'Pasted image', 'paste');
            addedCount += 1;
          }
        } catch {
          // skip unreadable clipboard item
        }
      }

      if (addedCount > 0 && lastSaved) {
        showToast(
          addedCount === 1
            ? `Pasted image (${lastSaved.width}×${lastSaved.height})`
            : `Pasted ${addedCount} images`,
        );
      } else {
        showToast('No image found in clipboard — copy an image first.');
      }
    } catch (err) {
      const isDenied =
        err instanceof DOMException &&
        (err.name === 'NotAllowedError' || err.name === 'SecurityError');
      if (isDenied) {
        hasClipboardPermRef.current = false;
      }
      showToast(
        isDenied
          ? 'Clipboard access blocked — click inside Splicy and press ⌘/Ctrl+V.'
          : 'Could not read clipboard — try ⌘/Ctrl+V.',
      );
    } finally {
      setPasting(false);
    }
  }, [addLocalBlobToTray, pasting, showToast]);

  const handleUploadFiles = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (list.length === 0) return;
    let added = 0;
    for (const file of list) {
      try {
        await addLocalBlobToTray(file, file.name, 'local_upload');
        added += 1;
      } catch {
        // skip unreadable file
      }
    }
    if (added > 0) {
      showToast(added === 1 ? `Added ${list[0].name}` : `Added ${added} images`);
    }
  };

  const handleDropMedia = useCallback(
    async (payload: DroppedMediaPayload) => {
      // 1) Local image files dropped from Finder / Explorer / Desktop
      if (payload.files.length > 0) {
        const imageFiles = payload.files.filter(
          (f) =>
            f.size > 0 &&
            (f.type.startsWith('image/') ||
              /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(f.name)),
        );
        if (imageFiles.length > 0) {
          let added = 0;
          for (const file of imageFiles) {
            try {
              await addLocalBlobToTray(file, file.name, 'local_upload');
              added += 1;
            } catch {
              // skip unreadable file and allow fallback to web URL if present
            }
          }
          if (added > 0) {
            showToast(added === 1 ? `Added ${imageFiles[0].name}` : `Added ${added} images`);
            return;
          }
        }
      }

      // 2) Web image dragged directly from a browser tab
      const dropped = extractDroppedWebImage({
        html: payload.html,
        uriList: payload.uriList,
        text: payload.text,
      });
      if (!dropped) {
        showToast(
          payload.files.length > 0
            ? 'Could not read dropped file — try Upload or Copy & Paste.'
            : 'No image URL found in drop — right-click image → Add to Splicy, or Copy & Paste.',
        );
        return;
      }

      // Fast direct fetch (handles data: URIs & CORS-enabled image hosts immediately)
      try {
        const signal =
          typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(10_000)
            : undefined;
        const res = await fetch(dropped.url, { method: 'GET', ...(signal ? { signal } : {}) });
        if (res.ok) {
          const blob = await res.blob();
          if (blob.size > 0 && (!blob.type || blob.type.startsWith('image/'))) {
            const saved = await addLocalBlobToTray(
              blob,
              dropped.label || dropped.url,
              'context_fetch',
            );
            showToast(`Added ${saved.label} (${saved.width}×${saved.height})`);
            return;
          }
        }
      } catch {
        // Cross-origin / hotlink-protected CDN: fall back to background capture pipeline
      }

      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        try {
          const res = (await chrome.runtime.sendMessage({
            type: 'CAPTURE_DROPPED_URL',
            srcUrl: dropped.url,
            label: dropped.label,
          })) as { ok?: boolean; addedId?: string; toast?: string; error?: string } | undefined;
          if (res?.ok) {
            if (res.addedId) markRecentlyAdded(res.addedId);
            void refreshTray(res.addedId);
            if (res.toast) showToast(res.toast);
          } else {
            showToast(
              res?.error ||
                'Site blocks direct drag — right-click image → Add to Splicy, or Copy & Paste.',
            );
          }
        } catch {
          showToast('Could not read dropped image — try Right-click → Add image to Splicy.');
        }
        return;
      }

      showToast('Site blocked direct drag — copy the image and click Paste.');
    },
    [addLocalBlobToTray, markRecentlyAdded, refreshTray, showToast],
  );

  const requestDeleteConfirm = useCallback(
    (opts: {
      title: string;
      message: string;
      confirmLabel?: string;
      bulk?: boolean;
      onConfirm: () => void | Promise<void>;
    }) => {
      // Bulk / whole-storage clears ALWAYS require confirmation (never skippable).
      // Individual deletes respect the user's `confirmBeforeDelete` preference.
      if (!opts.bulk && settingsRef.current.confirmBeforeDelete === false) {
        void opts.onConfirm();
        return;
      }
      setConfirmDialog({
        title: opts.title,
        message: opts.message,
        confirmLabel: opts.confirmLabel ?? 'Delete',
        tone: 'danger',
        allowDontAskAgain: !opts.bulk,
        onConfirm: opts.onConfirm,
      });
    },
    [],
  );

  const handleRemoveTrayItem = async (id: string) => {
    const item = trayItems.find((i) => i.id === id);
    requestDeleteConfirm({
      title: 'Delete image?',
      message: item?.pinned
        ? `"${item.label}" is pinned. Delete it from your local Splicy library anyway?`
        : 'Remove this image from your local Splicy library? Any Studio slot using it will clear.',
      confirmLabel: 'Delete',
      bulk: false,
      onConfirm: async () => {
        await deleteTrayItem(id);
        setLightboxTarget((prev) =>
          prev && prev.kind === 'tray' && prev.item.id === id ? null : prev,
        );
        await refreshTray();
      },
    });
  };

  const handleTogglePinTrayItem = async (id: string, nextPinned: boolean) => {
    await setTrayItemPinned(id, nextPinned);
    await refreshTray();
    // Keep lightbox state in sync if open
    setLightboxTarget((prev) =>
      prev && prev.kind === 'tray' && prev.item.id === id
        ? { kind: 'tray', item: { ...prev.item, pinned: nextPinned } }
        : prev,
    );
    showToast(nextPinned ? 'Pinned image' : 'Unpinned image');
  };

  const handleClearUnpinnedTray = async () => {
    const unpinnedCount = trayItems.filter((i) => !i.pinned).length;
    if (unpinnedCount === 0) {
      showToast('All images are pinned');
      return;
    }
    requestDeleteConfirm({
      title: `Clear ${unpinnedCount} unpinned image${unpinnedCount === 1 ? '' : 's'}?`,
      message: 'Pinned images stay safe. This removes all unpinned images from local storage.',
      confirmLabel: 'Clear All',
      bulk: true,
      onConfirm: async () => {
        const removed = await clearTrayItems({ keepPinned: true });
        await refreshTray();
        showToast(
          removed > 0
            ? `Cleared ${removed} unpinned image${removed === 1 ? '' : 's'}`
            : 'All images are pinned',
        );
      },
    });
  };

  const handleClearUnusedTrayRefs = async () => {
    const assignedIds = new Set<string>();
    if (draft.fl2va.firstFrameId) assignedIds.add(draft.fl2va.firstFrameId);
    if (draft.fl2va.lastFrameId) assignedIds.add(draft.fl2va.lastFrameId);
    for (const id of draft.fl2va.refSlots ?? []) if (id) assignedIds.add(id);
    for (const id of draft.ref2va.slots) if (id) assignedIds.add(id);
    for (const id of draft.imageRefs.slots) if (id) assignedIds.add(id);

    const removed = await clearTrayItems({ keepPinned: true, keepIds: assignedIds });
    await refreshTray();
    showToast(
      removed > 0
        ? `Cleared ${removed} unused reference${removed === 1 ? '' : 's'}`
        : 'No unused unpinned references to clear',
    );
  };

  const handleUseImageInStudio = (itemId: string) => {
    updateDraft((prev) => {
      if (prev.modality === 'video' && prev.videoMode === 'fl2va') {
        const flRefs: [string | null, string | null] = [
          prev.fl2va.refSlots?.[0] ?? null,
          prev.fl2va.refSlots?.[1] ?? null,
        ];
        if (!prev.fl2va.firstFrameId) {
          return { ...prev, fl2va: { ...prev.fl2va, firstFrameId: itemId, refSlots: flRefs } };
        }
        if (!prev.fl2va.lastFrameId && !flRefs[1] && prev.fl2va.firstFrameId !== itemId) {
          return { ...prev, fl2va: { ...prev.fl2va, lastFrameId: itemId, refSlots: flRefs } };
        }
        if (!flRefs[0]) {
          flRefs[0] = itemId;
          return { ...prev, fl2va: { ...prev.fl2va, refSlots: flRefs } };
        }
        if (!prev.fl2va.lastFrameId && !flRefs[1]) {
          flRefs[1] = itemId;
          return { ...prev, fl2va: { ...prev.fl2va, refSlots: flRefs } };
        }
        return { ...prev, fl2va: { ...prev.fl2va, firstFrameId: itemId, refSlots: flRefs } };
      }
      const key = prev.modality === 'image' ? 'imageRefs' : 'ref2va';
      const slots: [string | null, string | null, string | null] = [...prev[key].slots];
      const emptyIdx = slots.findIndex((s) => !s);
      slots[emptyIdx >= 0 ? emptyIdx : 0] = itemId;
      return { ...prev, [key]: { slots } };
    });
    setActiveTab('studio');
  };

  const collectAssignedVisionImages = useCallback(
    async (
      byId: Map<string, MediaTrayItem>,
    ): Promise<{ images: EnhancerInputImage[]; sigIds: string[] }> => {
      const images: EnhancerInputImage[] = [];
      const sigIds: string[] = [];

      if (draft.modality === 'video') {
        if (draft.videoMode === 'fl2va') {
          const firstItem = draft.fl2va.firstFrameId ? byId.get(draft.fl2va.firstFrameId) : null;
          if (firstItem) {
            images.push({
              role: 'first_frame',
              dataUri: await blobToVisionDataUri(firstItem.blob, VISION_MAX_PX),
              sourceId: firstItem.id,
            });
            sigIds.push(`f:${firstItem.id}`);
          }
          const lastItem = draft.fl2va.lastFrameId ? byId.get(draft.fl2va.lastFrameId) : null;
          if (lastItem) {
            images.push({
              role: 'last_frame',
              dataUri: await blobToVisionDataUri(lastItem.blob, VISION_MAX_PX),
              sourceId: lastItem.id,
            });
            sigIds.push(`l:${lastItem.id}`);
          }
          const flRefIds = [
            draft.fl2va.refSlots?.[0] ?? null,
            !draft.fl2va.lastFrameId ? (draft.fl2va.refSlots?.[1] ?? null) : null,
          ];
          for (const refId of flRefIds) {
            const refItem = refId ? byId.get(refId) : null;
            if (refItem) {
              images.push({
                role: 'reference_image',
                dataUri: await blobToVisionDataUri(refItem.blob, VISION_MAX_PX),
                sourceId: refItem.id,
              });
              sigIds.push(`fr:${refItem.id}`);
            }
          }
        } else if (draft.videoMode === 'ref2va') {
          for (const slotId of draft.ref2va.slots) {
            const refItem = slotId ? byId.get(slotId) : null;
            if (refItem) {
              images.push({
                role: 'reference_image',
                dataUri: await blobToVisionDataUri(refItem.blob, VISION_MAX_PX),
                sourceId: refItem.id,
              });
              sigIds.push(`r:${refItem.id}`);
            }
          }
        }
      } else {
        for (const slotId of draft.imageRefs.slots) {
          const refItem = slotId ? byId.get(slotId) : null;
          if (refItem) {
            images.push({
              role: 'reference_image',
              dataUri: await blobToVisionDataUri(refItem.blob, VISION_MAX_PX),
              sourceId: refItem.id,
            });
            sigIds.push(`i:${refItem.id}`);
          }
        }
      }

      return { images, sigIds };
    },
    [draft.modality, draft.videoMode, draft.fl2va, draft.ref2va, draft.imageRefs],
  );

  const handleEnhancePrompt = async () => {
    if (!isEnhancerReady) {
      setSettingsCategory('api');
      setSettingsApiTab('llm');
      setSettingsOpen(true);
      return;
    }
    setEnhancing(true);
    setSubmitError(null);
    try {
      const byId = new Map(trayItems.map((i) => [i.id, i]));
      const { images } = await collectAssignedVisionImages(byId);
      // In Direct Mode, preserve the user's original prompt in `idea` when first enhancing,
      // and reuse `idea` on subsequent re-enhances so Original is never overwritten.
      const originalBrief =
        draft.promptSource === 'ai'
          ? draft.idea
          : draft.prompt.trim() || draft.idea;
      const ideaSig = buildIdeaSignature({ ...draft, idea: originalBrief });
      const drafted = await enhancePromptWithVisionLlm({
        settings: settings.enhancer,
        modality: draft.modality,
        videoMode: effectiveVideoMode,
        duration: draft.duration,
        brief: originalBrief,
        images,
      });
      updateDraft((p) => ({
        ...p,
        idea: originalBrief,
        prompt: drafted,
        promptSource: 'ai',
        draftedSig: ideaSig,
      }));
      showToast('Prompt enhanced');
    } catch (err) {
      setSubmitError(
        err instanceof Error ? `Prompt enhancer failed: ${err.message}` : 'Prompt enhancer failed',
      );
    } finally {
      setEnhancing(false);
    }
  };

  const handleSubmit = async () => {
    const targetClient = draft.modality === 'image' ? imageClient : videoClient;
    if (!targetClient || !targetClient.isConfigured()) {
      setSettingsCategory('api');
      setSettingsApiTab(draft.modality === 'image' ? 'pic' : 'vid');
      setSettingsOpen(true);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);

    try {
      const byId = new Map(trayItems.map((i) => [i.id, i]));
      const parsedSeed = draft.seedText.trim() ? Number(draft.seedText.trim()) : undefined;
      const seed =
        parsedSeed !== undefined && Number.isInteger(parsedSeed) && parsedSeed >= 0
          ? parsedSeed
          : undefined;

      const isMultimodalOn = isEnhancerReady && draft.autoEnhance !== false;
      let finalPrompt = draft.prompt.trim();
      if (isMultimodalOn) {
        const { images } = await collectAssignedVisionImages(byId);
        const currentIdeaSig = buildIdeaSignature(draft);
        setSubmittingStage('enhancing');
        finalPrompt = await enhancePromptWithVisionLlm({
          settings: settings.enhancer,
          modality: draft.modality,
          videoMode: effectiveVideoMode,
          duration: draft.duration,
          brief: draft.idea,
          images,
        });
        updateDraft((p) => ({
          ...p,
          prompt: finalPrompt,
          promptSource: 'ai',
          draftedSig: currentIdeaSig,
        }));
      }

      const tokenCount = estimatePromptTokens(finalPrompt);
      if (tokenCount > MAX_PROMPT_TOKENS) {
        throw new Error(
          `Prompt exceeds ${MAX_PROMPT_TOKENS.toLocaleString()} tokens (~${tokenCount.toLocaleString()}). Shorten it before generating.`,
        );
      }

      setSubmittingStage('submitting');
      let submitted: ProviderJob;
      const localInputRefs: LocalJobInputRef[] = [];

      if (draft.modality === 'video') {
        const inputs: Array<{ role: 'first_frame' | 'last_frame' | 'reference_image'; url: string }> =
          [];
        if (effectiveVideoMode === 'fl2va') {
          const firstItem = draft.fl2va.firstFrameId ? byId.get(draft.fl2va.firstFrameId) : null;
          if (!firstItem) throw new Error('Select a 1st Frame from your Images first.');
          inputs.push({ role: 'first_frame', url: await blobToDataUri(firstItem.blob) });
          localInputRefs.push({
            role: 'first_frame',
            trayItemId: firstItem.id,
            label: firstItem.label,
            thumbDataUri: await createTinyThumbDataUri(firstItem.thumbnailBlob ?? firstItem.blob),
          });

          const lastItem = draft.fl2va.lastFrameId ? byId.get(draft.fl2va.lastFrameId) : null;
          if (lastItem) {
            inputs.push({ role: 'last_frame', url: await blobToDataUri(lastItem.blob) });
            localInputRefs.push({
              role: 'last_frame',
              trayItemId: lastItem.id,
              label: lastItem.label,
              thumbDataUri: await createTinyThumbDataUri(lastItem.thumbnailBlob ?? lastItem.blob),
            });
          }

          // FL2VA strictly caps total inputs at 3: (1st + Last + R1) OR (1st + R1 + R2)
          const flRefIds = [
            draft.fl2va.refSlots?.[0] ?? null,
            !lastItem ? (draft.fl2va.refSlots?.[1] ?? null) : null,
          ];
          for (const refId of flRefIds) {
            const refItem = refId ? byId.get(refId) : null;
            if (refItem) {
              inputs.push({ role: 'reference_image', url: await blobToDataUri(refItem.blob) });
              localInputRefs.push({
                role: 'reference_image',
                trayItemId: refItem.id,
                label: refItem.label,
                thumbDataUri: await createTinyThumbDataUri(refItem.thumbnailBlob ?? refItem.blob),
              });
            }
          }
        } else if (effectiveVideoMode === 'ref2va') {
          for (const slotId of draft.ref2va.slots) {
            const refItem = slotId ? byId.get(slotId) : null;
            if (refItem) {
              inputs.push({ role: 'reference_image', url: await blobToDataUri(refItem.blob) });
              localInputRefs.push({
                role: 'reference_image',
                trayItemId: refItem.id,
                label: refItem.label,
                thumbDataUri: await createTinyThumbDataUri(refItem.thumbnailBlob ?? refItem.blob),
              });
            }
          }
          if (inputs.length === 0) throw new Error('Select at least one Reference image first.');
        }

        if (!isMultimodalOn && finalPrompt.includes('@')) {
          finalPrompt = expandSlotMentionsForLlm(finalPrompt, 'video', effectiveVideoMode, inputs, {
            includeRoleHint: false,
          });
        }

        submitted = await targetClient.submitVideoJob({
          mode: effectiveVideoMode,
          duration: draft.duration,
          canvas: CANVAS_BY_ASPECT[draft.videoAspect],
          prompt: finalPrompt,
          seed,
          inputs,
        });
      } else {
        const references: Array<{ role: 'reference_image'; url: string }> = [];
        for (const slotId of draft.imageRefs.slots) {
          const refItem = slotId ? byId.get(slotId) : null;
          if (refItem) {
            references.push({ role: 'reference_image', url: await blobToDataUri(refItem.blob) });
            localInputRefs.push({
              role: 'reference_image',
              trayItemId: refItem.id,
              label: refItem.label,
              thumbDataUri: await createTinyThumbDataUri(refItem.thumbnailBlob ?? refItem.blob),
            });
          }
        }
        if (!isMultimodalOn && finalPrompt.includes('@')) {
          finalPrompt = expandSlotMentionsForLlm(finalPrompt, 'image', effectiveVideoMode, references, {
            includeRoleHint: false,
          });
        }
        submitted = await targetClient.submitImageJob({
          canvas: CANVAS_BY_ASPECT[draft.imageAspect],
          prompt: finalPrompt,
          seed,
          references,
        });
      }

      const targetOrigin = draft.modality === 'image' ? imageOrigin : videoOrigin;
      const enrichedLocalJob: ProviderJob = {
        ...submitted,
        prompt: finalPrompt || submitted.prompt,
        idea: draft.idea.trim() || null,
        seed: seed ?? submitted.seed ?? null,
        source: 'local',
        endpointOrigin: targetOrigin,
        inputRefs: localInputRefs.length > 0 ? localInputRefs : null,
      };

      mergeJobUpdate(enrichedLocalJob, targetOrigin);
      setActiveTab('history'); // Auto-switch to History on submit
      showToast('Generation started');
      void targetClient
        .getBalance()
        .then((b) => {
          if (!b) return;
          if (draft.modality === 'image' && !sameVidPicEndpoint) {
            setImageBalance(b);
          } else {
            setVideoBalance(b);
          }
        })
        .catch(() => {});
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to submit job');
    } finally {
      setSubmitting(false);
      setSubmittingStage('idle');
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    const job = jobsRef.current.find((j) => j.jobId === jobId);
    const kindLabel = job?.modality === 'image' ? 'image' : 'video';
    requestDeleteConfirm({
      title: `Delete ${kindLabel}?`,
      message: `Remove this ${kindLabel} from History and delete its local cached file.`,
      confirmLabel: 'Delete',
      bulk: false,
      onConfirm: async () => {
        const jobClient = job ? resolveClientForJob(job) : activeClient;
        if (jobClient?.isConfigured()) {
          await jobClient.deleteJob(jobId).catch(() => {});
        }
        await Promise.all([
          deleteJobRecord(jobId).catch(() => {}),
          deleteCachedOutput(jobId).catch(() => {}),
        ]);
        setJobs((prev) => prev.filter((j) => j.jobId !== jobId));
        setDetailJob((prev) => (prev?.jobId === jobId ? null : prev));
        setLightboxTarget((prev) =>
          prev && prev.kind === 'job' && prev.job.jobId === jobId ? null : prev,
        );
        await refreshStorageStats();
      },
    });
  };

  const handleTogglePinOutput = async (jobId: string, pinned: boolean) => {
    await setCachedOutputPinned(jobId, pinned);
    await refreshStorageStats();
    showToast(pinned ? 'Pinned locally' : 'Unpinned');
  };

  const handleEvictLocalBlob = async (jobId: string) => {
    const summary = cacheSummaryMap.get(jobId);
    const sizeText = summary ? formatBytes(summary.bytes) : 'cached file';
    requestDeleteConfirm({
      title: `Free ${sizeText}?`,
      message: 'Removes the cached media file from browser storage; prompt and history entry stay.',
      confirmLabel: 'Free Space',
      bulk: false,
      onConfirm: async () => {
        const { freedBytes } = await pruneCachedMediaBlobs([jobId]);
        await refreshStorageStats();
        showToast(`Freed ${formatBytes(freedBytes)} (history preserved)`);
      },
    });
  };

  const handlePruneCacheIds = async (jobIds: string[]) => {
    const { prunedCount, freedBytes } = await pruneCachedMediaBlobs(jobIds);
    await refreshStorageStats();
    showToast(
      prunedCount > 0
        ? `Pruned ${prunedCount} file${prunedCount === 1 ? '' : 's'} (${formatBytes(freedBytes)} freed)`
        : 'Nothing to prune',
    );
  };

  const handleExportMedia = async (
    mode: 'folder' | 'zip',
    jobIds: string[],
    pruneAfter: boolean,
  ) => {
    if (jobIds.length === 0) return;
    setExportProgress({
      active: true,
      completed: 0,
      total: jobIds.length,
      label: 'Preparing cached files…',
    });

    try {
      const items: ExportMediaItem[] = [];
      for (const jobId of jobIds) {
        const rec = await getCachedOutputBlobs(jobId).catch(() => null);
        if (!rec?.blob) continue;
        const job = jobsById.get(jobId);
        const summary = cacheSummaryMap.get(jobId);
        const modality =
          job?.modality ??
          summary?.modality ??
          (rec.blob.type.startsWith('video/') ? 'video' : 'image');
        const mimeType =
          rec.blob.type || summary?.mimeType || (modality === 'video' ? 'video/mp4' : 'image/png');
        items.push({
          jobId,
          filename: buildExportFilename(jobId, modality, mimeType, job),
          blob: rec.blob,
          mimeType,
          job,
        });
      }

      if (items.length === 0) {
        showToast('No locally cached files found for this selection.');
        return;
      }

      const includeManifest = settingsRef.current.storage.includeHistoryJsonOnExport;

      if (mode === 'folder') {
        const res = await exportMediaToDirectory(items, {
          includeManifest,
          onProgress: (completed, total, current) =>
            setExportProgress({
              active: true,
              completed,
              total,
              label: current ? `Saving ${completed + 1}/${total}: ${current}` : 'Finishing…',
            }),
        });
        if (res.cancelled) {
          showToast('Folder export cancelled (nothing pruned).');
          return;
        }
        let freedBytes = 0;
        if (pruneAfter && res.savedJobIds.length > 0) {
          const pruned = await pruneCachedMediaBlobs(res.savedJobIds);
          freedBytes = pruned.freedBytes;
          await refreshStorageStats();
        }
        showToast(
          pruneAfter
            ? `Saved ${res.savedJobIds.length} files to ${res.directoryName || 'folder'} & freed ${formatBytes(freedBytes)}`
            : `Saved ${res.savedJobIds.length} files to ${res.directoryName || 'folder'}`,
        );
      } else {
        const res = await exportMediaAsZip(items, {
          includeManifest,
          onProgress: (completed, total, current) =>
            setExportProgress({
              active: true,
              completed,
              total,
              label: current ? `Packing ${completed + 1}/${total}: ${current}` : 'Creating .zip…',
            }),
        });
        let freedBytes = 0;
        if (pruneAfter && res.savedJobIds.length > 0) {
          const pruned = await pruneCachedMediaBlobs(res.savedJobIds);
          freedBytes = pruned.freedBytes;
          await refreshStorageStats();
        }
        showToast(
          pruneAfter
            ? `Downloaded ${res.zipFilename} & freed ${formatBytes(freedBytes)}`
            : `Downloaded ${res.zipFilename}`,
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExportProgress(null);
    }
  };

  const handleReuseJob = (job: ProviderJob) => {
    const validTrayIds = new Set(trayItems.map((i) => i.id));
    const aspect = aspectFromCanvas(job.canvas, job.modality);
    const validMode: VideoMode =
      job.mode === 'fl2va' || job.mode === 'ref2va' || job.mode === 'text2va'
        ? job.mode
        : 'fl2va';
    const validDur: VideoDuration = VIDEO_DURATIONS.includes(job.duration as VideoDuration)
      ? (job.duration as VideoDuration)
      : 5;

    let firstId: string | null = null;
    let lastId: string | null = null;
    const flRefs: [string | null, string | null] = [null, null];
    const refSlots: [string | null, string | null, string | null] = [null, null, null];
    let flRefCursor = 0;
    let refCursor = 0;

    if (job.inputRefs) {
      for (const ref of job.inputRefs) {
        if (!validTrayIds.has(ref.trayItemId)) continue;
        if (ref.role === 'first_frame' && !firstId) {
          firstId = ref.trayItemId;
        } else if (ref.role === 'last_frame' && !lastId) {
          lastId = ref.trayItemId;
        } else {
          if (flRefCursor < 2) {
            flRefs[flRefCursor] = ref.trayItemId;
            flRefCursor += 1;
          }
          if (refCursor < 3) {
            refSlots[refCursor] = ref.trayItemId;
            refCursor += 1;
          }
        }
      }
    }

    if (lastId) {
      flRefs[1] = null;
    }

    const restoredPrompt = job.prompt && job.prompt !== '[purged]' ? job.prompt : '';
    const restoredIdea = job.idea?.trim() ?? '';
    const hasBothIdeaAndPrompt = Boolean(restoredIdea && restoredPrompt && restoredIdea !== restoredPrompt);

    const restoredMode: VideoMode = validMode === 'ref2va' ? 'ref2va' : 'fl2va';
    updateDraft((prev) => ({
      ...prev,
      modality: job.modality,
      videoMode: job.modality === 'video' ? restoredMode : prev.videoMode,
      // If remixing a job that only has a finished prompt (no quick idea), show it cleanly in Direct Mode
      autoEnhance: !restoredIdea && Boolean(restoredPrompt) ? false : prev.autoEnhance,
      idea: restoredIdea,
      prompt: restoredPrompt,
      promptSource: hasBothIdeaAndPrompt ? 'ai' : 'direct',
      draftedSig: null,
      duration: validDur,
      videoAspect: aspect === '16:9' ? '16:9' : '9:16',
      imageAspect: aspect,
      seedText: typeof job.seed === 'number' ? String(job.seed) : '',
      fl2va:
        job.modality === 'video' && validMode === 'text2va'
          ? { firstFrameId: null, lastFrameId: null, refSlots: [null, null] }
          : job.modality === 'video' &&
              validMode === 'fl2va' &&
              (firstId || lastId || flRefs.some(Boolean))
            ? { firstFrameId: firstId, lastFrameId: lastId, refSlots: flRefs }
            : prev.fl2va,
      ref2va:
        job.modality === 'video' && validMode === 'ref2va' && refSlots.some(Boolean)
          ? { slots: refSlots }
          : prev.ref2va,
      imageRefs:
        job.modality === 'image' && refSlots.some(Boolean)
          ? { slots: refSlots }
          : prev.imageRefs,
    }));

    setSettingsOpen(false);
    setActiveTab('studio');
    showToast('Loaded recipe into Studio');
  };

  const handleSaveSettings = async (next: ExtensionSettings) => {
    await saveSettings(next);
    setSettings(next);
    settingsRef.current = next;
    await refreshStorageStats(next.storage.cacheLimitMb);
  };

  const handleRequestPersistentStorage = async () => {
    const granted = await requestBrowserPersistentStorage();
    await refreshStorageStats();
    showToast(
      granted
        ? 'Persistent browser storage enabled'
        : 'Browser kept standard storage mode (export important videos to disk)',
    );
  };

  const handleExportHistoryJson = () => {
    const jsonText = buildHistoryBackupJson(jobs);
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 10);
    const a = document.createElement('a');
    a.href = url;
    a.download = `splicy-history-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    showToast(`Exported ${jobs.length} job records`);
  };

  const handleImportHistoryJson = async (rawText: string) => {
    try {
      const imported = parseHistoryBackupJson(rawText);
      if (imported.length === 0) {
        showToast('No valid job records found in JSON file.');
        return;
      }
      mergeBatchJobs(imported);
      await refreshStorageStats();
      showToast(`Imported ${imported.length} job record${imported.length === 1 ? '' : 's'}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to import history JSON');
    }
  };

  const handleClearLocalHistory = async () => {
    await clearJobRecords();
    setJobs([]);
    await refreshStorageStats();
    showToast('Cleared local job history metadata');
  };

  const handleReconnectAgentBridge = async () => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    const res = (await chrome.runtime
      .sendMessage({ type: 'AGENT_BRIDGE_RECONNECT' })
      .catch(() => null)) as { state?: AgentBridgeRuntimeState } | null;
    if (res?.state) {
      setAgentBridgeState(res.state);
    }
  };

  const navigateSettings = (next: SettingsCategory, dir: 'forward' | 'back' = 'forward') => {
    setSettingsNavDir(dir);
    setSettingsCategory(next);
    if (next === 'menu') setSettingsOpenedDirect(false);
  };

  const openSettingsCategory = (cat: SettingsCategory = 'menu', apiTab?: ApiSubTab) => {
    setSettingsNavDir('forward');
    setSettingsCategory(cat);
    setSettingsOpenedDirect(cat !== 'menu');
    if (apiTab) setSettingsApiTab(apiTab);
    setSettingsOpen(true);
  };

  const handleSettingsBack = () => {
    const parent = parentSettingsCategory(settingsCategory);
    if (parent && !(parent === 'menu' && settingsOpenedDirect)) {
      navigateSettings(parent, 'back');
      return;
    }
    setSettingsOpen(false);
  };

  /**
   * Unified 1-step connect used by first-launch onboarding and Settings Quick Connect.
   * Connects Vid + Pic to the same endpoint and silently auto-detects OpenAI-compat LLM (`/v1/models`)
   * or applies a multi-endpoint bundle token when pasted.
   */
  const handleQuickConnectUnified = async (input: {
    url: string;
    key: string;
    bundle?: ParsedMultiSetupToken | null;
  }): Promise<{ ok: boolean; message: string; llmDetected?: boolean }> => {
    const curr = settingsRef.current;

    // Bundle token path (e.g. {"vid":..., "pic":..., "llm":...})
    if (input.bundle && (input.bundle.video || input.bundle.image || input.bundle.llm)) {
      const vidUrl = input.bundle.video?.url ?? curr.apiBaseUrl;
      const vidKey = input.bundle.video?.key ?? curr.apiKey;
      const picUrl = input.bundle.image?.url ?? input.bundle.video?.url ?? curr.imageApiBaseUrl;
      const picKey = input.bundle.image?.key ?? input.bundle.video?.key ?? curr.imageApiKey;
      const nextEnhancer = input.bundle.llm
        ? {
            ...curr.enhancer,
            endpointUrl: input.bundle.llm.url,
            apiKey: input.bundle.llm.key,
            ...(input.bundle.llm.model ? { model: input.bundle.llm.model } : {}),
          }
        : curr.enhancer;

      const testUrl = vidUrl || picUrl;
      const testKey = vidKey || picKey;
      if (testUrl && testKey) {
        try {
          const client = new ProviderClient({ apiBaseUrl: testUrl, apiKey: testKey });
          await client.listRuntimes().catch(() => null);
          const bal = await client.getBalance().catch(() => null);
          if (!bal) {
            await client.listJobs({ limit: 1 });
          }
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Unable to reach endpoint.',
          };
        }
      }

      await handleSaveSettings({
        ...curr,
        apiBaseUrl: vidUrl,
        apiKey: vidKey,
        imageApiBaseUrl: picUrl,
        imageApiKey: picKey,
        enhancer: nextEnhancer,
      });
      const connectedNames = [
        vidUrl && vidKey ? 'Vid' : null,
        picUrl && picKey ? 'Pic' : null,
        input.bundle.llm ? 'LLM' : null,
      ].filter(Boolean);
      showToast(`Connected ${connectedNames.join(' + ')}`);
      return {
        ok: true,
        message: `Connected ${connectedNames.join(' + ')}`,
        llmDetected: Boolean(input.bundle.llm),
      };
    }

    const normalizedUrl = normalizeUserEndpointUrl(input.url);
    const trimmedKey = input.key.trim();
    if (!normalizedUrl) {
      return { ok: false, message: 'Enter a valid endpoint domain or https:// URL.' };
    }
    if (!trimmedKey) {
      return { ok: false, message: 'Enter your API token.' };
    }

    try {
      const client = new ProviderClient({ apiBaseUrl: normalizedUrl, apiKey: trimmedKey });
      const runtimes = await client.listRuntimes().catch(() => null);
      const balance = await client.getBalance().catch((err) => {
        if (err instanceof Error && /401|403|unauthorized/i.test(err.message)) throw err;
        return null;
      });
      if (!runtimes && !balance) {
        await client.listJobs({ limit: 1 });
      }
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Connection failed — check URL & token.',
      };
    }

    // Silently check if this unified endpoint also exposes OpenAI-compat /v1/models for Vision LLM
    const detectedLlm = await probeOpenAiChatModel(normalizedUrl, trimmedKey);
    const nextEnhancer = detectedLlm
      ? {
          ...curr.enhancer,
          endpointUrl: detectedLlm.endpointUrl,
          apiKey: trimmedKey,
          model: detectedLlm.model,
        }
      : curr.enhancer;

    await handleSaveSettings({
      ...curr,
      apiBaseUrl: normalizedUrl,
      apiKey: trimmedKey,
      imageApiBaseUrl: normalizedUrl,
      imageApiKey: trimmedKey,
      enhancer: nextEnhancer,
    });

    const msg = detectedLlm
      ? `Connected Vid + Pic + AI (${detectedLlm.model.split('/').pop()})`
      : 'Connected Vid + Pic API';
    showToast(msg);
    return { ok: true, message: msg, llmDetected: Boolean(detectedLlm) };
  };

  const hasStorageAlert = prunePlan.status === 'over_limit' || prunePlan.status === 'warning';

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-white text-[#222120]">
      {/* Slim 46px Top Context Bar */}
      <header className="flex h-[46px] shrink-0 items-center justify-between gap-2 border-b border-[#ece8e3] bg-white px-3">
        {settingsOpen ? (
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={handleSettingsBack}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[#222120] transition hover:bg-[#f0efed]"
              aria-label={
                settingsCategory !== 'menu' && !settingsOpenedDirect
                  ? 'Back to Settings menu'
                  : 'Close Settings'
              }
            >
              <ArrowLeft className="h-4.5 w-4.5" />
            </button>
            <span className="truncate text-[17px] font-semibold tracking-tight text-[#222120]">
              {SETTINGS_PAGE_TITLES[settingsCategory]}
            </span>
          </div>
        ) : isConfigured ? (
          <button
            type="button"
            onClick={() => openSettingsCategory('api', draft.modality === 'image' ? 'pic' : 'vid')}
            className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-[#f5f3f0] px-3 py-1.5 text-[13px] font-semibold text-[#222120] transition hover:bg-[#ebe7e3]"
            title={
              activeBaseUrl ||
              `Configure ${draft.modality === 'image' ? 'Pic' : 'Vid'} API Endpoint`
            }
          >
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                liveState === 'live'
                  ? 'bg-emerald-500'
                  : liveState === 'fallback'
                    ? 'bg-amber-400'
                    : 'bg-[#8c8488]'
              }`}
            />
            {!sameVidPicEndpoint && (
              <span className="rounded bg-[#e6e1db] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#5a5356]">
                {draft.modality === 'image' ? 'Pic' : 'Vid'}
              </span>
            )}
            <span className="truncate">{shortHost}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#7c7277]" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => openSettingsCategory('api', draft.modality === 'image' ? 'pic' : 'vid')}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#f4f1ff] px-3 py-1.5 text-[12.5px] font-semibold text-[#5a39e8] ring-1 ring-[#6d4aff]/20 transition hover:bg-[#ebe6ff]"
            title="Connect your API endpoint"
          >
            <span className="h-2 w-2 rounded-full bg-[#6d4aff]" />
            <span>Connect API</span>
          </button>
        )}

        <div className="flex shrink-0 items-center gap-1.5">
          {settings.agentBridge.enabled && !settingsOpen && (
            <button
              type="button"
              onClick={() => openSettingsCategory('agent')}
              className="inline-flex items-center gap-1 rounded-full bg-[#f5f3f0] px-2.5 py-1.5 text-[11.5px] font-semibold text-[#222120] transition hover:bg-[#ebe7e3]"
              title={`Local Agent Bridge (${agentBridgeState.status})`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  agentBridgeState.status === 'connected'
                    ? 'bg-emerald-500'
                    : agentBridgeState.status === 'auth_error'
                      ? 'bg-red-500'
                      : 'bg-amber-400'
                }`}
              />
              <Terminal className="h-3 w-3 text-[#665f62]" />
              <span>Agent</span>
            </button>
          )}
          {activeBalance && !settingsOpen && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-[#f5f3f0] px-3 py-1.5 text-[12.5px] font-semibold text-[#222120]"
              title={`${draft.modality === 'image' ? 'Pic' : 'Vid'} API credit balance`}
            >
              <span className="text-[#38bdf8]">◆</span>
              {activeBalance.displayText}
            </span>
          )}

          {(!settingsOpen || settingsCategory !== 'menu') && (
            <button
              type="button"
              onClick={() => {
                if (!settingsOpen) {
                  setSettingsNavDir('forward');
                  setSettingsCategory('menu');
                  setSettingsOpenedDirect(false);
                  setSettingsOpen(true);
                } else {
                  navigateSettings('menu', 'back');
                }
              }}
              className="relative grid h-9 w-9 place-items-center rounded-full text-[#222120] transition hover:bg-[#f0efed]"
              title={settingsOpen ? 'All Settings' : 'Settings'}
              aria-label={settingsOpen ? 'All Settings' : 'Settings'}
            >
              <Menu className="h-5 w-5" />
              {hasStorageAlert && !settingsOpen && (
                <span
                  className={`absolute top-1.5 right-1.5 h-2 w-2 rounded-full ring-2 ring-white ${
                    prunePlan.status === 'over_limit' ? 'bg-red-500' : 'bg-amber-400'
                  }`}
                />
              )}
            </button>
          )}
        </div>
      </header>

      {/* Main Flexible Content Region */}
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {settingsOpen ? (
          <div
            className={`min-h-0 flex-1 overflow-x-hidden overflow-y-auto ${
              settingsCategory === 'menu' ? 'bg-white' : 'bg-[#faf9f7]'
            }`}
          >
            <div
              key={settingsCategory}
              className={
                settingsNavDir === 'forward' ? 'splicy-plane-forward' : 'splicy-plane-back'
              }
            >
              <SettingsTab
                settings={settings}
                agentBridgeState={agentBridgeState}
                activeCategory={settingsCategory}
                onSelectCategory={(cat) => {
                  const isBack = parentSettingsCategory(settingsCategory) === cat || cat === 'menu';
                  navigateSettings(cat, isBack ? 'back' : 'forward');
                }}
                activeApiTab={settingsApiTab}
                onSelectApiTab={setSettingsApiTab}
                storageUsage={storageUsage}
                cacheSummaries={cacheSummaries}
                jobs={jobs}
                prunePlan={prunePlan}
                exportProgress={exportProgress}
                onSaveSettings={handleSaveSettings}
                onQuickConnectUnified={handleQuickConnectUnified}
                onReconnectAgentBridge={handleReconnectAgentBridge}
                onRequestPersistentStorage={handleRequestPersistentStorage}
                onExportMedia={handleExportMedia}
                onPruneCacheIds={handlePruneCacheIds}
                onClearUnusedTrayRefs={handleClearUnusedTrayRefs}
                onExportHistoryJson={handleExportHistoryJson}
                onImportHistoryJson={handleImportHistoryJson}
                onClearLocalHistory={handleClearLocalHistory}
              />
            </div>
          </div>
        ) : (
          <>
            {activeTab === 'studio' && (
              <StudioView
                items={trayItems}
                recentlyAddedIds={recentlyAddedIds}
                draft={draft}
                isConfigured={isConfigured}
                anyGenerationConfigured={anyGenerationConfigured}
                isEnhancerReady={isEnhancerReady}
                enhancerModel={settings.enhancer.model}
                submitting={submitting}
                submittingStage={submittingStage}
                enhancing={enhancing}
                quote={quote}
                errorMessage={submitError}
                onUpdateDraft={updateDraft}
                onUploadFiles={handleUploadFiles}
                onDropMedia={handleDropMedia}
                onPasteFromClipboard={handlePasteFromClipboard}
                pasting={pasting}
                onTogglePinItem={handleTogglePinTrayItem}
                onDeleteItem={handleRemoveTrayItem}
                onOpenLightbox={(item) => setLightboxTarget({ kind: 'tray', item })}
                onEnhancePrompt={handleEnhancePrompt}
                onSubmit={handleSubmit}
                onQuickConnect={handleQuickConnectUnified}
                onOpenSettings={(target) => {
                  if (target === 'prompts') {
                    openSettingsCategory('prompts');
                  } else {
                    openSettingsCategory('api', target ?? (draft.modality === 'image' ? 'pic' : 'vid'));
                  }
                }}
              />
            )}

            {activeTab === 'images' && (
              <ImagesView
                items={trayItems}
                jobs={jobs}
                recentlyAddedIds={recentlyAddedIds}
                onUploadFiles={handleUploadFiles}
                onDropMedia={handleDropMedia}
                onPasteFromClipboard={handlePasteFromClipboard}
                pasting={pasting}
                onTogglePinItem={handleTogglePinTrayItem}
                onDeleteItem={handleRemoveTrayItem}
                onClearUnpinned={handleClearUnpinnedTray}
                onOpenLightbox={(item) => setLightboxTarget({ kind: 'tray', item })}
                onOpenJobDetails={(job) => {
                  setActiveTab('history');
                  setDetailJob(job);
                }}
                onOpenJobLightbox={(job) => setLightboxTarget({ kind: 'job', job })}
                onUseInStudio={handleUseImageInStudio}
              />
            )}

            {activeTab === 'history' && (
              <HistoryView
                jobs={jobs}
                trayItems={trayItems}
                cacheSummaryMap={cacheSummaryMap}
                cachingJobIds={cachingJobIds}
                storageSettings={settings.storage}
                prunePlan={prunePlan}
                warningDismissed={warningDismissed}
                exportProgress={exportProgress}
                resolveClientForJob={resolveClientForJob}
                liveState={liveState}
                refreshing={refreshing}
                detailJob={detailJob ? (jobs.find((j) => j.jobId === detailJob.jobId) ?? detailJob) : null}
                onSelectDetailJob={setDetailJob}
                onOpenLightbox={(job) => setLightboxTarget({ kind: 'job', job })}
                onRefresh={refreshRemoteState}
                onDeleteJob={handleDeleteJob}
                onAddBlobToTray={async (blob, label, sourceJobId) => {
                  await addLocalBlobToTray(blob, label, 'generated', { sourceJobId });
                  showToast('Saved image to Images library');
                }}
                onCacheMediaBlob={cacheCompletedMediaBlob}
                onTogglePinOutput={handleTogglePinOutput}
                onEvictLocalBlob={handleEvictLocalBlob}
                onReuseJob={handleReuseJob}
                onExportAndPrune={(mode, ids) => handleExportMedia(mode, ids, true)}
                onPruneOnly={handlePruneCacheIds}
                onOpenStorageSettings={() => openSettingsCategory('storage')}
                onDismissWarning={() => setWarningDismissed(true)}
              />
            )}
          </>
        )}
      </main>

      {/* Fixed Bottom Navigation (Studio · Images · History) */}
      {!settingsOpen && (
        <nav className="grid h-[56px] shrink-0 grid-cols-3 border-t border-[#ece8e3] bg-white px-2">
          <BottomNavButton
            active={activeTab === 'studio'}
            icon={<Sparkles className="h-5 w-5" />}
            label="Studio"
            onClick={() => setActiveTab('studio')}
          />
          <BottomNavButton
            active={activeTab === 'images'}
            icon={<Images className="h-5 w-5" />}
            label="Images"
            onClick={() => setActiveTab('images')}
          />
          <BottomNavButton
            active={activeTab === 'history'}
            icon={<Clock className="h-5 w-5" />}
            label="History"
            badge={activeCount > 0 ? activeCount : undefined}
            alertDot={prunePlan.status === 'over_limit'}
            onClick={() => setActiveTab('history')}
          />
        </nav>
      )}

      {/* Full-Size Lightbox for both Images & History Videos */}
      <MediaLightbox
        target={lightboxTarget}
        jobs={jobs}
        client={
          lightboxTarget?.kind === 'job' ? resolveClientForJob(lightboxTarget.job) : null
        }
        cacheSummary={
          lightboxTarget?.kind === 'job'
            ? cacheSummaryMap.get(lightboxTarget.job.jobId)
            : undefined
        }
        storageSettings={settings.storage}
        onClose={() => setLightboxTarget(null)}
        onTogglePinTrayItem={handleTogglePinTrayItem}
        onDeleteTrayItem={handleRemoveTrayItem}
        onCacheMediaBlob={cacheCompletedMediaBlob}
        onTogglePinOutput={handleTogglePinOutput}
        onAddBlobToTray={async (blob, label, sourceJobId) => {
          await addLocalBlobToTray(blob, label, 'generated', { sourceJobId });
          showToast('Saved image to Images library');
        }}
        onOpenJobDetails={(job) => {
          setLightboxTarget(null);
          setActiveTab('history');
          setDetailJob(job);
        }}
        onOpenJobLightbox={(job) => setLightboxTarget({ kind: 'job', job })}
      />

      {/* Unified Confirmation Popup for Destructive Actions */}
      <ConfirmDialog
        request={confirmDialog}
        onClose={() => setConfirmDialog(null)}
        onDisableFuturePrompts={() => {
          void handleSaveSettings({
            ...settingsRef.current,
            confirmBeforeDelete: false,
          });
        }}
      />

      {/* High-Contrast Floating Toast (top below header so it never blocks bottom CTA) */}
      {toast && (
        <div className="pointer-events-none fixed inset-x-3 top-[54px] z-50 flex justify-center">
          <div className="pointer-events-auto flex max-w-[94%] items-center gap-2.5 rounded-2xl bg-[#222120]/95 px-3.5 py-2 text-[12.5px] font-medium text-white shadow-lg backdrop-blur">
            <span className="leading-snug">{toast.message}</span>
            {toast.actionLabel && toast.onAction && (
              <button
                type="button"
                onClick={() => {
                  const fn = toast.onAction;
                  setToast(null);
                  fn?.();
                }}
                className="shrink-0 rounded-full bg-[#6d4aff] px-2.5 py-1 text-[11.5px] font-semibold text-white transition hover:bg-[#5c39f2]"
              >
                {toast.actionLabel}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function BottomNavButton({
  active,
  icon,
  label,
  badge,
  alertDot,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  badge?: number;
  alertDot?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition ${
        active ? 'text-[#222120]' : 'text-[#8c8488] hover:text-[#4a4447]'
      }`}
    >
      <span className="relative">
        {icon}
        {badge !== undefined && (
          <span className="absolute -top-1.5 -right-2.5 flex h-4.5 min-w-[18px] items-center justify-center rounded-full bg-[#6d4aff] px-1 text-[10px] font-bold text-white shadow-xs">
            {badge}
          </span>
        )}
        {alertDot && badge === undefined && (
          <span className="absolute -top-0.5 -right-1 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-white" />
        )}
      </span>
      <span className={active ? 'font-semibold' : ''}>{label}</span>
    </button>
  );
}
