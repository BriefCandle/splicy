import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentBridgeClient } from '../src/lib/agent-bridge';
import {
  executeAgentCommand,
  RPC_METHOD_NOT_FOUND,
  RPC_SUBMIT_BLOCKED,
  type AgentCommandDeps,
} from '../src/lib/agent-commands';
import { ProviderClient } from '../src/lib/api';
import {
  buildBridgeWsUrl,
  clampBridgePort,
  DEFAULT_AGENT_BRIDGE_SETTINGS,
  DEFAULT_COMPOSE_DRAFT,
  DEFAULT_EXTENSION_SETTINGS,
  hydrateAgentBridgeSettings,
  parseBridgePairingToken,
} from '../src/lib/storage';
import type {
  AgentBridgeMode,
  CachedOutputSummary,
  ComposeDraftState,
  ExtensionSettings,
  MediaTrayItem,
  ProviderJob,
} from '../src/lib/types';
// @ts-expect-error ESM zero-dep bridge script
import { createSplicyBridgeServer, isForbiddenWebOrigin } from '../bridge/splicy-mcp.mjs';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==';
const TINY_PNG_DATA_URI = `data:image/png;base64,${TINY_PNG_BASE64}`;

function createInMemoryDeps(overrides?: {
  mode?: AgentBridgeMode;
  apiBaseUrl?: string;
  apiKey?: string;
}) {
  let settings: ExtensionSettings = {
    ...DEFAULT_EXTENSION_SETTINGS,
    apiBaseUrl: overrides?.apiBaseUrl ?? 'https://api.example.com',
    apiKey: overrides?.apiKey ?? 'sk_live_secret_do_not_leak',
    agentBridge: {
      ...DEFAULT_AGENT_BRIDGE_SETTINGS,
      enabled: true,
      token: 'idb_test_token_1234567890',
      mode: overrides?.mode ?? 'stage_only',
    },
  };
  let draft: ComposeDraftState = {
    ...DEFAULT_COMPOSE_DRAFT,
    fl2va: { firstFrameId: null, lastFrameId: null, refSlots: [null, null] },
    ref2va: { slots: [null, null, null] },
    imageRefs: { slots: [null, null, null] },
  };
  const tray = new Map<string, MediaTrayItem>();
  const jobs = new Map<string, ProviderJob>();
  const cacheBlobs = new Map<string, Blob>();
  const cacheMeta = new Map<string, CachedOutputSummary>();
  const uiEvents: Array<{ areas: string[]; focus?: unknown; toast?: string }> = [];

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/v1/runtimes')) {
      return new Response(
        JSON.stringify({
          runtimes: [{ runtime: 'wan22-fl2va', modality: 'video', durations: [3, 5, 7] }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/v1/credits/balance')) {
      return new Response(JSON.stringify({ balanceMicro: 2_500_000 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/v1/quote') && init?.method === 'POST') {
      return new Response(JSON.stringify({ quote: { amountMicro: 150_000 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/v1/jobs') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body || '{}')) as {
        modality?: 'video' | 'image';
        spec?: { prompt?: string; mode?: string; duration?: number };
      };
      return new Response(
        JSON.stringify({
          job: {
            jobId: 'job_agent_001',
            modality: body.modality ?? 'video',
            mode: body.spec?.mode ?? 'fl2va',
            prompt: body.spec?.prompt ?? '',
            status: 'queued',
            duration: body.spec?.duration ?? 5,
            createdAt: 1_700_000_000_000,
          },
        }),
        { status: 202, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.includes('/v1/jobs') && init?.method === 'GET' && !url.endsWith('/file')) {
      return new Response(
        JSON.stringify({
          jobs: [
            {
              jobId: 'job_remote_9',
              modality: 'video',
              mode: 'fl2va',
              prompt: 'remote render',
              status: 'completed',
              outputUrl: '/v1/jobs/job_remote_9/file',
              createdAt: 1_700_000_000_500,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/v1/jobs/job_remote_9/file')) {
      return new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]), {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const deps: AgentCommandDeps = {
    loadSettings: async () => settings,
    saveSettings: async (next) => {
      settings = next;
    },
    loadComposeDraft: async () => draft,
    saveComposeDraft: async (next) => {
      draft = next;
    },
    listTrayItems: async () => Array.from(tray.values()),
    getTrayItem: async (id) => tray.get(id) ?? null,
    saveTrayItem: async (item) => {
      tray.set(item.id, item);
      return item;
    },
    setTrayItemPinned: async (id, pinned) => {
      const existing = tray.get(id);
      if (!existing) return null;
      const updated = { ...existing, pinned };
      tray.set(id, updated);
      return updated;
    },
    deleteTrayItem: async (id) => {
      tray.delete(id);
    },
    clearTrayItems: async (options = {}) => {
      let removed = 0;
      for (const [id, item] of tray.entries()) {
        if (options.keepPinned && item.pinned) continue;
        if (options.keepIds?.has(id)) continue;
        tray.delete(id);
        removed += 1;
      }
      return removed;
    },
    listJobRecords: async () => Array.from(jobs.values()),
    saveJobRecord: async (job) => {
      jobs.set(job.jobId, job);
    },
    saveJobRecordsBatch: async (list) => {
      for (const j of list) jobs.set(j.jobId, j);
    },
    deleteJobRecord: async (jobId) => {
      jobs.delete(jobId);
    },
    listCachedOutputSummaries: async () => Array.from(cacheMeta.values()),
    getCachedOutputBlobs: async (jobId) => {
      const blob = cacheBlobs.get(jobId);
      return blob ? { jobId, blob, posterBlob: null } : null;
    },
    saveCachedMediaBlob: async ({ jobId, modality, blob, pinned }) => {
      cacheBlobs.set(jobId, blob);
      const summary: CachedOutputSummary = {
        jobId,
        modality,
        hasMedia: true,
        hasPoster: false,
        mimeType: blob.type || 'video/mp4',
        bytes: blob.size,
        posterBytes: 0,
        cachedAt: Date.now(),
        lastAccessedAt: Date.now(),
        pinned: Boolean(pinned),
      };
      cacheMeta.set(jobId, summary);
      return summary;
    },
    setCachedOutputPinned: async (jobId, pinned) => {
      const cur = cacheMeta.get(jobId);
      if (!cur) return null;
      const updated = { ...cur, pinned };
      cacheMeta.set(jobId, updated);
      return updated;
    },
    deleteCachedOutput: async (jobId) => {
      cacheBlobs.delete(jobId);
      cacheMeta.delete(jobId);
    },
    pruneCachedMediaBlobs: async (jobIds) => {
      let prunedCount = 0;
      let freedBytes = 0;
      for (const id of jobIds) {
        const meta = cacheMeta.get(id);
        if (meta?.hasMedia) {
          freedBytes += meta.bytes;
          prunedCount += 1;
          cacheBlobs.delete(id);
          cacheMeta.set(id, { ...meta, hasMedia: false, bytes: 0, pinned: false });
        }
      }
      return { prunedCount, freedBytes };
    },
    clearAllCachedMedia: async (options = {}) => {
      let prunedCount = 0;
      let freedBytes = 0;
      for (const [id, meta] of cacheMeta.entries()) {
        if (!meta.hasMedia) continue;
        if (options.keepPinned && meta.pinned) continue;
        freedBytes += meta.bytes;
        prunedCount += 1;
        cacheBlobs.delete(id);
        cacheMeta.set(id, { ...meta, hasMedia: false, bytes: 0 });
      }
      return { prunedCount, freedBytes };
    },
    computeStorageUsage: async (limitMb) => {
      const trayBytes = Array.from(tray.values()).reduce((s, i) => s + i.bytes, 0);
      let videoCacheBytes = 0;
      let videoCacheCount = 0;
      let imageCacheBytes = 0;
      let imageCacheCount = 0;
      let pinnedMediaCount = 0;
      let pinnedMediaBytes = 0;
      for (const meta of cacheMeta.values()) {
        if (!meta.hasMedia) continue;
        if (meta.modality === 'video') {
          videoCacheBytes += meta.bytes;
          videoCacheCount += 1;
        } else {
          imageCacheBytes += meta.bytes;
          imageCacheCount += 1;
        }
        if (meta.pinned) {
          pinnedMediaCount += 1;
          pinnedMediaBytes += meta.bytes;
        }
      }
      const mediaCacheBytes = videoCacheBytes + imageCacheBytes;
      const limitBytes = limitMb > 0 ? limitMb * 1024 * 1024 : 0;
      return {
        trayBytes,
        trayCount: tray.size,
        pinnedTrayCount: Array.from(tray.values()).filter((i) => i.pinned).length,
        videoCacheBytes,
        videoCacheCount,
        imageCacheBytes,
        imageCacheCount,
        posterBytes: 0,
        pinnedMediaCount,
        pinnedMediaBytes,
        jobRecordCount: jobs.size,
        mediaCacheBytes,
        totalLocalBytes: trayBytes + mediaCacheBytes,
        limitBytes,
        usagePct: limitBytes > 0 ? Math.round((mediaCacheBytes / limitBytes) * 100) : 0,
      };
    },
    normalizeImageBlob: async (blob) => ({
      blob,
      mimeType: 'image/png',
      width: 512,
      height: 512,
      bytes: blob.size,
    }),
    blobToDataUri: async () => TINY_PNG_DATA_URI,
    blobToVisionDataUri: async () => TINY_PNG_DATA_URI,
    createTinyThumbDataUri: async () => TINY_PNG_DATA_URI,
    enhancePrompt: async ({ brief }) => `Enhanced: ${brief}`,
    createProviderClient: (s) => new ProviderClient(s, mockFetch),
    notifyUi: (ev) => {
      uiEvents.push(ev);
    },
  };

  return {
    deps,
    uiEvents,
    setMode: (mode: AgentBridgeMode) => {
      settings = { ...settings, agentBridge: { ...settings.agentBridge, mode } };
    },
  };
}

describe('Local Agent Bridge settings & security helpers', () => {
  it('defaults to OFF, stage_only mode, and strictly loopback 127.0.0.1 URLs', () => {
    expect(DEFAULT_EXTENSION_SETTINGS.agentBridge.enabled).toBe(false);
    expect(DEFAULT_EXTENSION_SETTINGS.agentBridge.mode).toBe('stage_only');
    expect(buildBridgeWsUrl(17389)).toBe('ws://127.0.0.1:17389');
    expect(clampBridgePort(80)).toBe(17389);
    expect(clampBridgePort(99999)).toBe(17389);
    expect(clampBridgePort(18123)).toBe(18123);

    const hydrated = hydrateAgentBridgeSettings({ enabled: true, port: 18000, mode: 'stage_only' }, '  idb_abc12345  ');
    expect(hydrated).toEqual({
      enabled: true,
      port: 18000,
      token: 'idb_abc12345',
      mode: 'stage_only',
    });

    expect(parseBridgePairingToken(JSON.stringify({ port: 18500, token: 'idb_xyz99999' }))).toEqual({
      port: 18500,
      token: 'idb_xyz99999',
    });
    expect(parseBridgePairingToken('idb_rawtoken_12345')).toEqual({ token: 'idb_rawtoken_12345' });
  });

  it('rejects webpage origins while allowing extension and non-browser CLI clients', () => {
    expect(isForbiddenWebOrigin('https://evil.example')).toBe(true);
    expect(isForbiddenWebOrigin('http://localhost:3000')).toBe(true);
    expect(isForbiddenWebOrigin('null')).toBe(true);
    expect(isForbiddenWebOrigin('chrome-extension://abcdefghijklmnop')).toBe(false);
    expect(isForbiddenWebOrigin(undefined)).toBe(false);
  });
});

describe('Splicy closed agent command whitelist & safety gates', () => {
  it('rejects unknown/arbitrary methods and never exposes raw API keys in status', async () => {
    const { deps } = createInMemoryDeps();

    await expect(executeAgentCommand('eval.code', {}, deps)).rejects.toMatchObject({
      code: RPC_METHOD_NOT_FOUND,
    });
    await expect(executeAgentCommand('settings.get_api_key', {}, deps)).rejects.toMatchObject({
      code: RPC_METHOD_NOT_FOUND,
    });

    const status = (await executeAgentCommand('splicy.status', {}, deps)) as Record<string, unknown>;
    expect(status.configured).toBe(true);
    expect(status.endpointHost).toBe('api.example.com');
    expect(status.bridgeMode).toBe('stage_only');
    expect(status.allowSubmit).toBe(false);
    expect(JSON.stringify(status)).not.toContain('sk_live_secret_do_not_leak');
    expect(JSON.stringify(status)).not.toContain('idb_test_token_1234567890');
  });

  it('blocks studio.submit in stage_only mode and allows it when switched to allow_submit', async () => {
    const { deps, setMode, uiEvents } = createInMemoryDeps({ mode: 'stage_only' });

    // Add an image to tray and stage a Studio draft
    const added = (await executeAgentCommand(
      'tray.add',
      { dataUri: TINY_PNG_DATA_URI, label: 'hero.png', pin: true },
      deps,
    )) as { item: { id: string; pinned: boolean } };
    expect(added.item.pinned).toBe(true);

    await executeAgentCommand(
      'studio.set_draft',
      {
        modality: 'video',
        videoMode: 'fl2va',
        prompt: 'slow dolly in with gentle breeze',
        duration: 5,
        fl2va: { firstFrameId: added.item.id },
      },
      deps,
    );

    // Blocked by default stage_only mode
    await expect(executeAgentCommand('studio.submit', {}, deps)).rejects.toMatchObject({
      code: RPC_SUBMIT_BLOCKED,
    });

    // Switch to allow_submit -> succeeds
    setMode('allow_submit');
    const submitted = (await executeAgentCommand('studio.submit', {}, deps)) as {
      job: { jobId: string; status: string };
    };
    expect(submitted.job.jobId).toBe('job_agent_001');
    expect(submitted.job.status).toBe('queued');
    expect(uiEvents.some((e) => e.areas.includes('jobs'))).toBe(true);
  });

  it('syncs remote jobs, pins/caches locally, and exports binary output cleanly', async () => {
    const { deps } = createInMemoryDeps();

    const listed = (await executeAgentCommand('jobs.list', { sync: true }, deps)) as {
      jobs: Array<{ jobId: string; pinned: boolean }>;
    };
    expect(listed.jobs.map((j) => j.jobId)).toContain('job_remote_9');

    await executeAgentCommand('jobs.pin', { jobId: 'job_remote_9', pinned: true }, deps);

    const pinnedList = (await executeAgentCommand(
      'jobs.list',
      { sync: false, pinnedOnly: true },
      deps,
    )) as { jobs: Array<{ jobId: string; pinned: boolean; cached: boolean }> };
    expect(pinnedList.jobs).toHaveLength(1);
    expect(pinnedList.jobs[0].pinned).toBe(true);
    expect(pinnedList.jobs[0].cached).toBe(true);

    const exported = (await executeAgentCommand('jobs.export', { jobId: 'job_remote_9' }, deps)) as {
      bytes: number;
      mimeType: string;
      dataBase64: string;
    };
    expect(exported.bytes).toBe(8);
    expect(exported.mimeType).toBe('video/mp4');
    expect(Buffer.from(exported.dataBase64, 'base64').length).toBe(8);
  });

  it('manages storage settings, cache pruning, unused tray cleanup, job reuse, runtimes, and history backups safely', async () => {
    const { deps, setMode, uiEvents } = createInMemoryDeps({ mode: 'stage_only' });

    // 1) Runtimes discovery
    const rt = (await executeAgentCommand('splicy.runtimes', {}, deps)) as {
      runtimes: Array<{ runtime: string }>;
    };
    expect(rt.runtimes[0].runtime).toBe('wan22-fl2va');

    // 2) Increase cacheLimitMb and clamp oversize values, without altering secrets or bridge mode
    const updated = (await executeAgentCommand(
      'storage.update_settings',
      { cacheLimitMb: 2048, maxTrayItems: 96, imagePreset: 'high', prunePolicy: 'auto' },
      deps,
    )) as { settings: { cacheLimitMb: number; maxTrayItems: number; imagePreset: string; prunePolicy: string } };
    expect(updated.settings.cacheLimitMb).toBe(2048);
    expect(updated.settings.maxTrayItems).toBe(96);
    expect(updated.settings.imagePreset).toBe('high');
    expect(updated.settings.prunePolicy).toBe('auto');
    expect(uiEvents.some((e) => e.areas.includes('settings'))).toBe(true);

    // 3) Tray clear_unused preserves pinned and Studio-assigned images, removes unused unpinned
    const pinnedImg = (await executeAgentCommand(
      'tray.add',
      { dataUri: TINY_PNG_DATA_URI, label: 'pinned.png', pin: true },
      deps,
    )) as { item: { id: string } };
    const assignedImg = (await executeAgentCommand(
      'tray.add',
      { dataUri: TINY_PNG_DATA_URI, label: 'assigned.png', pin: false },
      deps,
    )) as { item: { id: string } };
    await executeAgentCommand(
      'tray.add',
      { dataUri: TINY_PNG_DATA_URI, label: 'disposable.png', pin: false },
      deps,
    );
    await executeAgentCommand(
      'studio.set_draft',
      { modality: 'video', videoMode: 'fl2va', fl2va: { firstFrameId: assignedImg.item.id } },
      deps,
    );

    const cleared = (await executeAgentCommand('tray.clear_unused', {}, deps)) as {
      removedCount: number;
    };
    expect(cleared.removedCount).toBe(1);
    const remainingTray = (await executeAgentCommand('tray.list', {}, deps)) as {
      items: Array<{ id: string }>;
    };
    expect(remainingTray.items.map((i) => i.id).sort()).toEqual(
      [pinnedImg.item.id, assignedImg.item.id].sort(),
    );

    // 4) Storage stats & prune preserve pinned cached outputs
    await deps.saveCachedMediaBlob({
      jobId: 'job_keep',
      modality: 'video',
      blob: new Blob([new Uint8Array(64)], { type: 'video/mp4' }),
      pinned: true,
    });
    await deps.saveCachedMediaBlob({
      jobId: 'job_drop',
      modality: 'video',
      blob: new Blob([new Uint8Array(128)], { type: 'video/mp4' }),
      pinned: false,
    });

    const stats = (await executeAgentCommand('storage.stats', {}, deps)) as {
      usage: { mediaCacheBytes: number; limitBytes: number };
    };
    expect(stats.usage.mediaCacheBytes).toBe(192);
    expect(stats.usage.limitBytes).toBe(2048 * 1024 * 1024);

    const pruned = (await executeAgentCommand(
      'storage.prune',
      { clearAllUnpinned: true },
      deps,
    )) as { prunedCount: number; freedBytes: number };
    expect(pruned.prunedCount).toBe(1);
    expect(pruned.freedBytes).toBe(128);

    // 5) Submit a job (after opt-in), then reuse it into Studio + export/import history backup
    setMode('allow_submit');
    await executeAgentCommand(
      'studio.set_draft',
      { prompt: 'cinematic glide', duration: 7, seed: 42 },
      deps,
    );
    const created = (await executeAgentCommand('studio.submit', {}, deps)) as {
      job: { jobId: string };
    };
    await executeAgentCommand('studio.set_draft', { prompt: 'something else', duration: 3 }, deps);
    const reused = (await executeAgentCommand(
      'jobs.reuse',
      { jobId: created.job.jobId },
      deps,
    )) as { draft: { prompt: string; duration: number; seedText: string }; restoredRefsCount: number };
    expect(reused.draft.prompt).toBe('cinematic glide');
    expect(reused.draft.duration).toBe(7);
    expect(reused.draft.seedText).toBe('42');
    expect(reused.restoredRefsCount).toBe(1);

    const backup = (await executeAgentCommand('data.export_history', {}, deps)) as {
      jobCount: number;
      jsonText: string;
    };
    expect(backup.jobCount).toBe(1);
    expect(backup.jsonText).not.toContain('sk_live_secret_do_not_leak');

    const imported = (await executeAgentCommand(
      'data.import_history',
      { jsonText: backup.jsonText },
      deps,
    )) as { importedCount: number };
    expect(imported.importedCount).toBe(1);
  });

  it('never connects to localhost when AgentBridgeClient is disabled', () => {
    const { deps } = createInMemoryDeps();
    const wsSpy = vi.fn();
    const bridge = new AgentBridgeClient({
      deps,
      webSocketCtor: wsSpy as unknown as typeof WebSocket,
    });
    bridge.configure({ ...DEFAULT_AGENT_BRIDGE_SETTINGS, enabled: false });
    bridge.ensureConnected();
    expect(wsSpy).not.toHaveBeenCalled();
    expect(bridge.getState().status).toBe('disabled');
    bridge.stop();
  });
});

describe('End-to-end local MCP bridge ↔ Splicy WebSocket roundtrip', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('authenticates over 127.0.0.1 WS, serves MCP initialize/tools/list/tools/call, exports to disk, and blocks web Origins', async () => {
    const token = 'idb_e2e_secret_token_9876543210';
    const bridgeServer = createSplicyBridgeServer({ port: 0, token, rpcTimeoutMs: 5000 });
    const { port } = await bridgeServer.listen();
    cleanups.push(() => bridgeServer.close());

    // 1) Webpage Origin must be rejected on HTTP /rpc with 403
    const evilRes = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: 'POST',
      headers: {
        origin: 'https://malicious.site',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'splicy.status' }),
    });
    expect(evilRes.status).toBe(403);

    // 2) Connect AgentBridgeClient (extension side) using native Node WebSocket
    const { deps } = createInMemoryDeps({ mode: 'stage_only' });
    const client = new AgentBridgeClient({ deps, pingIntervalMs: 60_000 });
    cleanups.push(async () => client.stop());

    const connected = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for bridge connect')), 4000);
      const poll = setInterval(() => {
        if (client.getState().status === 'connected' && bridgeServer.isExtensionConnected()) {
          clearTimeout(timer);
          clearInterval(poll);
          resolve();
        }
      }, 25);
    });

    client.configure({ enabled: true, port, token, mode: 'stage_only' });
    await connected;

    // 3) Standard MCP initialize + tools/list
    const initReply = await bridgeServer.handleMcpMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    expect(initReply.result.serverInfo.name).toBe('splicy-mcp');
    expect(initReply.result.protocolVersion).toBe('2025-03-26');

    const toolsReply = await bridgeServer.handleMcpMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const toolNames = toolsReply.result.tools.map((t: { name: string }) => t.name);
    expect(toolNames).toContain('splicy_status');
    expect(toolNames).toContain('splicy_runtimes');
    expect(toolNames).toContain('splicy_tray_add');
    expect(toolNames).toContain('splicy_tray_clear_unused');
    expect(toolNames).toContain('splicy_jobs_reuse');
    expect(toolNames).toContain('splicy_jobs_export');
    expect(toolNames).toContain('splicy_storage_stats');
    expect(toolNames).toContain('splicy_storage_update_settings');
    expect(toolNames).toContain('splicy_storage_prune');
    expect(toolNames).toContain('splicy_data_export_history');
    expect(toolNames).toContain('splicy_data_import_history');

    // 4) MCP tool call: add local image file from disk into tray
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splicy-e2e-'));
    cleanups.push(async () => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const sampleImgPath = path.join(tmpDir, 'pose.png');
    fs.writeFileSync(sampleImgPath, Buffer.from(TINY_PNG_BASE64, 'base64'));

    const addReply = await bridgeServer.handleMcpMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'splicy_tray_add', arguments: { filePath: sampleImgPath, pin: true } },
    });
    expect(addReply.result.isError).toBeUndefined();
    expect(addReply.result.structuredContent.item.label).toBe('pose.png');

    // 5) MCP tool call: list + export job directly to local disk path
    await bridgeServer.handleMcpMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'splicy_jobs_list', arguments: { sync: true } },
    });

    const exportOutPath = path.join(tmpDir, 'exported-clip.mp4');
    const exportReply = await bridgeServer.handleMcpMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'splicy_jobs_export',
        arguments: { jobId: 'job_remote_9', outputPath: exportOutPath },
      },
    });
    expect(exportReply.result.isError).toBeUndefined();
    expect(exportReply.result.structuredContent.savedPath).toBe(exportOutPath);
    expect(fs.readFileSync(exportOutPath).length).toBe(8);

    // 5b) MCP tool call: storage settings update + history backup export/import to disk
    const storageReply = await bridgeServer.handleMcpMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'splicy_storage_update_settings', arguments: { cacheLimitMb: 1024 } },
    });
    expect(storageReply.result.isError).toBeUndefined();
    expect(storageReply.result.structuredContent.settings.cacheLimitMb).toBe(1024);

    const backupOutPath = path.join(tmpDir, 'history-backup.json');
    const backupExportReply = await bridgeServer.handleMcpMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'splicy_data_export_history', arguments: { outputPath: backupOutPath } },
    });
    expect(backupExportReply.result.isError).toBeUndefined();
    expect(backupExportReply.result.structuredContent.savedPath).toBe(backupOutPath);
    expect(fs.existsSync(backupOutPath)).toBe(true);

    const backupImportReply = await bridgeServer.handleMcpMessage({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'splicy_data_import_history', arguments: { filePath: backupOutPath } },
    });
    expect(backupImportReply.result.isError).toBeUndefined();
    expect(backupImportReply.result.structuredContent.importedCount).toBeGreaterThanOrEqual(1);

    // 6) Authenticated local HTTP /rpc works for scripts too
    const rpcRes = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'splicy.status' }),
    });
    expect(rpcRes.status).toBe(200);
    const rpcBody = (await rpcRes.json()) as { result: { endpointHost: string } };
    expect(rpcBody.result.endpointHost).toBe('api.example.com');
  });

  it('rejects mismatched pairing token cleanly with auth_error', async () => {
    const bridgeServer = createSplicyBridgeServer({
      port: 0,
      token: 'idb_server_expected_token_1234',
      rpcTimeoutMs: 5000,
    });
    const { port } = await bridgeServer.listen();
    cleanups.push(() => bridgeServer.close());

    const { deps } = createInMemoryDeps();
    const client = new AgentBridgeClient({ deps, pingIntervalMs: 60_000 });
    cleanups.push(async () => client.stop());

    const authFailed = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for auth_error')), 4000);
      const poll = setInterval(() => {
        if (client.getState().status === 'auth_error') {
          clearTimeout(timer);
          clearInterval(poll);
          resolve();
        }
      }, 25);
    });

    client.configure({
      enabled: true,
      port,
      token: 'idb_wrong_token_99999999999',
      mode: 'stage_only',
    });
    await authFailed;
    expect(bridgeServer.isExtensionConnected()).toBe(false);
  });
});
