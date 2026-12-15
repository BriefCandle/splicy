import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  normalizeBaseUrl,
  normalizeProviderJob,
  normalizeUserEndpointUrl,
  parseBalanceResponse,
  parseMultiSetupToken,
  parseQuoteResponse,
  parseSetupToken,
  probeOpenAiChatModel,
  ProviderClient,
  resolveEffectiveVideoMode,
  resolveProviderMediaUrl,
  shortenEndpointHost,
} from '../src/lib/api';
import {
  buildEnhancerPayload,
  buildFl2vaAlignmentLine,
  buildIdeaSignature,
  computeSubmitPromptPlan,
  DEFAULT_ENHANCER_SETTINGS,
  DEFAULT_PROMPT_GUIDES,
  enhancePromptWithVisionLlm,
  estimatePromptTokens,
  hydratePromptGuides,
  MAX_PROMPT_TOKENS,
  maxTokensForMode,
  normalizeChatCompletionsUrl,
  repairFl2vaOutput,
  repairRef2vaOutput,
  resolveSystemPromptForSettings,
} from '../src/lib/enhancer';
import {
  expandSlotMentionsForLlm,
  filterSlotMentionOptions,
  parseSlotMentionSegments,
  serializeSlotMentionSegments,
} from '../src/lib/slot-mentions';
import { resolveJobRefMiniCards } from '../src/sidepanel/components/HistoryView';
import {
  DEFAULT_STORAGE_SETTINGS,
  formatBytes,
  formatRemainingTtl,
  hydrateStorageSettings,
  planCachePrune,
  resolveImageNormalizeOptions,
  selectCachedOutputsByAge,
} from '../src/lib/cache-policy';
import {
  buildExportFilename,
  buildHistoryBackupJson,
  buildStoreZipBytes,
  computeCrc32,
  parseHistoryBackupJson,
} from '../src/lib/exporter';
import {
  computeJobProgressPercent,
  formatDurationShort,
  mergeProviderJobs,
  normalizeJobStatusAndStage,
  parseTimestampMs,
} from '../src/lib/progress';
import {
  areVideoAndImageSameEndpoint,
  DEFAULT_COMPOSE_DRAFT,
  resolveModalityEndpoint,
} from '../src/lib/storage';
import { extractDroppedWebImage } from '../src/lib/image-prep';
import {
  configureSidebarActionBehavior,
  openSidebarInUserGesture,
  toggleSidebarOnActionClick,
} from '../src/lib/sidebar';
import { JobEventsManager } from '../src/lib/events';
import type { CachedOutputSummary, LiveConnectionState, ProviderJob } from '../src/lib/types';

describe('Splicy neutral API adapter', () => {
  it('parses Base64, Base64URL, and raw JSON setup tokens', () => {
    const jsonStr = JSON.stringify({ url: 'https://api.example.com/', key: 'sk_test_123' });
    const b64 = Buffer.from(jsonStr).toString('base64');
    const b64Url = b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    expect(parseSetupToken(b64)).toEqual({ url: 'https://api.example.com', key: 'sk_test_123' });
    expect(parseSetupToken(b64Url)).toEqual({ url: 'https://api.example.com', key: 'sk_test_123' });
    expect(parseSetupToken(jsonStr)).toEqual({ url: 'https://api.example.com', key: 'sk_test_123' });
    expect(parseSetupToken('not-valid')).toBeNull();
    expect(parseSetupToken(JSON.stringify({ url: 'javascript:alert(1)', key: 'x' }))).toBeNull();
  });

  it('normalizes relative /api/v1/ media URLs to CORS-safe /v1/ paths', () => {
    expect(resolveProviderMediaUrl('https://api.example.com/', '/api/v1/jobs/j1/file')).toBe(
      'https://api.example.com/v1/jobs/j1/file',
    );
    expect(resolveProviderMediaUrl('https://api.example.com', '/v1/jobs/j1/file')).toBe(
      'https://api.example.com/v1/jobs/j1/file',
    );
    expect(resolveProviderMediaUrl('https://api.example.com', 'https://cdn.example.com/a.mp4')).toBe(
      'https://cdn.example.com/a.mp4',
    );
    expect(normalizeBaseUrl('https://api.example.com///')).toBe('https://api.example.com');
  });

  it('formats neutral credits & balance responses without vendor jargon', () => {
    expect(parseBalanceResponse({ balanceMicro: 1_500_000 })).toEqual({
      balanceMicro: 1_500_000,
      credits: 1500,
      displayText: '1,500 cr',
    });
    expect(parseBalanceResponse({ credits_remaining: 420 })).toEqual({
      credits: 420,
      displayText: '420 cr',
    });
    expect(parseQuoteResponse({ quote: { amountMicro: 250_000 } })).toEqual({
      amountMicro: 250_000,
      credits: 250,
      displayText: '250 cr',
    });
    expect(parseQuoteResponse({ credits: 12 })).toEqual({
      credits: 12,
      displayText: '12 cr',
    });
    expect(shortenEndpointHost('https://api.provider.example/v1')).toBe('api.provider.example');
    expect(shortenEndpointHost('')).toBe('Not connected');
  });

  it('submits FL2VA video jobs with inline data URIs and fetches completed media with Bearer auth', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith('/v1/jobs') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            job: {
              jobId: 'job_42',
              modality: 'video',
              mode: 'fl2va',
              prompt: 'slow pan',
              status: 'queued',
              duration: 5,
            },
          }),
          { status: 202, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/jobs/job_42/file')) {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const client = new ProviderClient(
      { apiBaseUrl: 'https://api.example.com', apiKey: 'tok_secret_1' },
      mockFetch,
    );

    const job = await client.submitVideoJob({
      mode: 'fl2va',
      duration: 5,
      canvas: [736, 1280],
      prompt: 'slow pan',
      inputs: [{ role: 'first_frame', url: 'data:image/jpeg;base64,AAAA' }],
    });
    expect(job.jobId).toBe('job_42');
    expect(job.status).toBe('queued');
    expect((calls[0].init?.headers as Record<string, string>).authorization).toBe('Bearer tok_secret_1');

    const blob = await client.fetchMediaBlob('/api/v1/jobs/job_42/file');
    expect(blob.size).toBe(3);
    expect(calls[1].url).toBe('https://api.example.com/v1/jobs/job_42/file');
    expect((calls[1].init?.headers as Record<string, string>).authorization).toBe('Bearer tok_secret_1');
  });

  it('binds default globalThis.fetch safely to avoid browser Window Illegal invocation', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = function (this: unknown) {
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      return Promise.resolve(new Response(JSON.stringify({ runtimes: [] }), { status: 200 }));
    } as typeof fetch;

    try {
      const client = new ProviderClient({ apiBaseUrl: 'https://api.example.com', apiKey: 'tok_1' });
      const runtimes = await client.listRuntimes();
      expect(runtimes).toEqual([]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('normalizes job_update payloads cleanly', () => {
    const job = normalizeProviderJob({
      id: 'j_9',
      modality: 'image',
      prompt: 'studio shot',
      status: 'completed',
      output_url: '/api/v1/jobs/j_9/file',
    });
    expect(job.jobId).toBe('j_9');
    expect(job.modality).toBe('image');
    expect(job.outputUrl).toBe('/api/v1/jobs/j_9/file');
  });
});

describe('JobEventsManager push-first lifecycle', () => {
  it('connects via POST /v1/events/ticket -> wss://.../v1/events?ticket=... with zero polling and receives job_update', async () => {
    const states: LiveConnectionState[] = [];
    const updates: ProviderJob[] = [];
    let createdWsUrl = '';
    let wsInstance: {
      readyState: number;
      onopen: (() => void) | null;
      onmessage: ((ev: { data: string }) => void) | null;
      onclose: ((ev: { code: number }) => void) | null;
      onerror: (() => void) | null;
      send: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
    } | null = null;

    class FakeWS {
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number }) => void) | null = null;
      onerror: (() => void) | null = null;
      send = vi.fn();
      close = vi.fn();
      constructor(url: string) {
        createdWsUrl = url;
        wsInstance = this;
      }
    }

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/v1/events/ticket')) {
        return new Response(JSON.stringify({ ticket: 'ev1.abc.sig', expiresAt: Date.now() + 30_000 }), {
          status: 200,
        });
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const client = new ProviderClient(
      { apiBaseUrl: 'https://api.example.com', apiKey: 'tok_live_1' },
      mockFetch,
    );

    const mgr = new JobEventsManager({
      client,
      getActiveJobIds: () => ['job_1'],
      onJobUpdate: (j) => updates.push(j),
      onBatchSync: () => {},
      onStateChange: (s) => states.push(s),
      webSocketCtor: FakeWS as unknown as typeof WebSocket,
    });

    mgr.start();
    await new Promise((r) => setTimeout(r, 15));

    expect(createdWsUrl).toBe('wss://api.example.com/v1/events?ticket=ev1.abc.sig');
    expect(wsInstance).toBeTruthy();

    wsInstance!.onopen?.();
    expect(states).toContain('live');

    wsInstance!.onmessage?.({
      data: JSON.stringify({
        type: 'job_update',
        event: 'job.completed',
        job: { jobId: 'job_1', modality: 'video', status: 'completed', progress: 1, prompt: 'test' },
      }),
    });

    expect(updates).toHaveLength(1);
    expect(updates[0].status).toBe('completed');
    // Only 1 fetch call total (/v1/events/ticket) — zero polling!
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // 4001 close (revoked key) transitions to disconnected and stops
    wsInstance!.onclose?.({ code: 4001 });
    expect(states[states.length - 1]).toBe('disconnected');
    mgr.stop();
  });

  it('gracefully falls back to batched GET /v1/jobs?ids=... only when endpoint lacks /v1/events/ticket and active jobs exist', async () => {
    const states: LiveConnectionState[] = [];
    const synced: ProviderJob[] = [];
    let activeIds = ['job_fb_1'];

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/v1/events/ticket')) {
        return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
      }
      if (url.includes('/v1/jobs?ids=job_fb_1')) {
        activeIds = [];
        return new Response(
          JSON.stringify({
            jobs: [{ jobId: 'job_fb_1', modality: 'video', status: 'completed', prompt: 'done' }],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const client = new ProviderClient(
      { apiBaseUrl: 'https://other-provider.example', apiKey: 'tok_other' },
      mockFetch,
    );

    const mgr = new JobEventsManager({
      client,
      getActiveJobIds: () => activeIds,
      onJobUpdate: () => {},
      onBatchSync: (jobs) => synced.push(...jobs),
      onStateChange: (s) => states.push(s),
      fallbackIntervalMs: 25,
    });

    mgr.start();
    await new Promise((r) => setTimeout(r, 80));
    mgr.stop();

    expect(states).toContain('fallback');
    expect(synced).toHaveLength(1);
    expect(synced[0].jobId).toBe('job_fb_1');
  });

  it('retries transient 503 on idempotent GET but never auto-retries POST /v1/jobs', async () => {
    let getAttempts = 0;
    let postAttempts = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'GET' && url.endsWith('/v1/runtimes')) {
        getAttempts += 1;
        if (getAttempts === 1) return new Response(JSON.stringify({ error: 'temporary' }), { status: 503 });
        return new Response(JSON.stringify({ runtimes: [{ runtime: 'video-736p' }] }), { status: 200 });
      }
      if (init?.method === 'POST' && url.endsWith('/v1/jobs')) {
        postAttempts += 1;
        return new Response(JSON.stringify({ error: 'upstream_busy' }), { status: 503 });
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const client = new ProviderClient(
      { apiBaseUrl: 'https://api.example.com', apiKey: 'tok_1' },
      mockFetch,
    );

    const runtimes = await client.listRuntimes();
    expect(runtimes).toHaveLength(1);
    expect(getAttempts).toBe(2);

    await expect(
      client.submitVideoJob({
        mode: 'text2va',
        duration: 5,
        canvas: [736, 1280],
        prompt: 'test',
        inputs: [],
      }),
    ).rejects.toThrow('upstream_busy');
    expect(postAttempts).toBe(1);
  });

  it('pauses fallback sync while hidden and triggers a single catch-up on foreground', async () => {
    let pollCalls = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/v1/events/ticket')) {
        return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
      }
      if (url.includes('/v1/jobs?ids=job_vis_1')) {
        pollCalls += 1;
        return new Response(JSON.stringify({ jobs: [{ jobId: 'job_vis_1', status: 'running', prompt: '' }] }), {
          status: 200,
        });
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const client = new ProviderClient(
      { apiBaseUrl: 'https://api.example.com', apiKey: 'tok_1' },
      mockFetch,
    );

    const mgr = new JobEventsManager({
      client,
      getActiveJobIds: () => ['job_vis_1'],
      onJobUpdate: () => {},
      onBatchSync: () => {},
      onStateChange: () => {},
      fallbackIntervalMs: 25,
    });

    mgr.setVisible(false);
    mgr.start();
    await new Promise((r) => setTimeout(r, 70));
    expect(pollCalls).toBe(0);

    mgr.setVisible(true);
    await new Promise((r) => setTimeout(r, 15));
    mgr.stop();
    expect(pollCalls).toBe(1);
  });
});

describe('Vision Prompt Enhancer (OpenAI-compatible / OpenRouter)', () => {
  it('normalizes base and full chat/completions URLs cleanly', () => {
    expect(normalizeChatCompletionsUrl('https://openrouter.ai/api/v1')).toBe(
      'https://openrouter.ai/api/v1/chat/completions',
    );
    expect(normalizeChatCompletionsUrl('https://openrouter.ai/api/v1/chat/completions')).toBe(
      'https://openrouter.ai/api/v1/chat/completions',
    );
    expect(normalizeChatCompletionsUrl('https://generativelanguage.googleapis.com/v1beta/openai/')).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    );
    expect(normalizeChatCompletionsUrl('javascript:alert(1)')).toBe('');
  });

  it('adds OpenRouter routing/reasoning flags only for openrouter.ai and omits them for generic OpenAI endpoints', () => {
    const orPayload = buildEnhancerPayload({
      settings: { ...DEFAULT_ENHANCER_SETTINGS, maxTokens: 700, temperature: 0.3 },
      endpointUrl: 'https://openrouter.ai/api/v1/chat/completions',
      modality: 'video',
      videoMode: 'fl2va',
      duration: 5,
      brief: 'slow turn and smile',
      images: [
        { role: 'first_frame', dataUri: 'data:image/jpeg;base64,AAA' },
        { role: 'last_frame', dataUri: 'data:image/jpeg;base64,BBB' },
      ],
    });

    expect(orPayload.model).toBe('qwen/qwen3.8-27b');
    expect(orPayload.max_tokens).toBe(700);
    expect(orPayload.temperature).toBe(0.3);
    expect(orPayload.reasoning).toEqual({ enabled: false });
    expect(orPayload.provider).toEqual({ sort: 'throughput' });

    const geminiPayload = buildEnhancerPayload({
      settings: {
        ...DEFAULT_ENHANCER_SETTINGS,
        endpointUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        model: 'gemini-2.5-flash',
      },
      endpointUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      modality: 'video',
      videoMode: 'fl2va',
      duration: 5,
      brief: 'gentle breeze',
      images: [{ role: 'first_frame', dataUri: 'data:image/jpeg;base64,AAA' }],
    });

    expect(geminiPayload.reasoning).toBeUndefined();
    expect(geminiPayload.provider).toBeUndefined();
  });

  it('calls Vision LLM with FL2VA frames, strips markdown fences, and binds globalThis.fetch safely', async () => {
    let sentBody: Record<string, unknown> | null = null;
    const origFetch = globalThis.fetch;
    globalThis.fetch = function (this: unknown, _input: RequestInfo | URL, init?: RequestInit) {
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      sentBody = JSON.parse(String(init?.body || '{}'));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '```text\nA smooth continuous 5-second shot anchored to Frame 1.\n```',
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    } as typeof fetch;

    try {
      const enhanced = await enhancePromptWithVisionLlm({
        settings: { ...DEFAULT_ENHANCER_SETTINGS, apiKey: 'sk-or-test-key' },
        modality: 'video',
        videoMode: 'fl2va',
        duration: 5,
        brief: 'turns toward camera',
        images: [{ role: 'first_frame', dataUri: 'data:image/jpeg;base64,AAA' }],
      });
      expect(enhanced).toContain('Picture 1 (from Shot 1) aligns with the 0.00-second mark');
      expect(enhanced).toContain('A smooth continuous 5-second shot anchored to Frame 1.');
      expect(sentBody).toBeTruthy();
      expect((sentBody as any).max_tokens).toBe(600);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('computes clean submit plan across all 3 UX flows (direct, manual draft, 1-click draft & stale refresh)', () => {
    const baseDraft = {
      ...DEFAULT_COMPOSE_DRAFT,
      fl2va: { firstFrameId: 'img_1', lastFrameId: null, refSlots: [null, null] as [string | null, string | null] },
    };

    // Flow 1: User typed directly into Final Prompt -> never runs LLM
    const directPlan = computeSubmitPromptPlan(
      { ...baseDraft, idea: 'ignored idea', prompt: 'My exact manual prompt', promptSource: 'direct' },
      true,
    );
    expect(directPlan.willDraftOnSubmit).toBe(false);
    expect(directPlan.isStaleAiDraft).toBe(false);

    // Flow 2: User drafted via Vision LLM and kept/matches signature -> submits directly (no double enhance)
    const ideaDraft = { ...baseDraft, idea: 'slow turn and smile' };
    const sig = buildIdeaSignature(ideaDraft);
    const manualDraftPlan = computeSubmitPromptPlan(
      { ...ideaDraft, prompt: 'Drafted 200-word prompt', promptSource: 'ai', draftedSig: sig },
      true,
    );
    expect(manualDraftPlan.willDraftOnSubmit).toBe(false);
    expect(manualDraftPlan.isStaleAiDraft).toBe(false);

    // Flow 3a: User wrote Quick Idea and left Final Prompt empty -> 1-click Draft & Generate
    const oneClickEmpty = computeSubmitPromptPlan(ideaDraft, true);
    expect(oneClickEmpty.willDraftOnSubmit).toBe(true);
    expect(oneClickEmpty.isStaleAiDraft).toBe(false);

    // Flow 3b: User updated Quick Idea after a previous AI draft -> marks stale & re-drafts on Generate
    const oneClickStale = computeSubmitPromptPlan(
      {
        ...baseDraft,
        idea: 'waves at camera instead',
        prompt: 'Previous drafted prompt',
        promptSource: 'ai',
        draftedSig: sig,
      },
      true,
    );
    expect(oneClickStale.willDraftOnSubmit).toBe(true);
    expect(oneClickStale.isStaleAiDraft).toBe(true);

    // Flow 4: Multimodal AI toggled OFF (Direct Mode) -> never auto-drafts on submit
    const directModeOff = computeSubmitPromptPlan(
      {
        ...ideaDraft,
        autoEnhance: false,
      },
      true,
    );
    expect(directModeOff.willDraftOnSubmit).toBe(false);
    expect(directModeOff.isStaleAiDraft).toBe(false);

    // FL2VA strictly caps total inputs at 3: 1st+R1+R2 (no Last) vs 1st+Last+R1 (ignores R2)
    const sigNoLast = buildIdeaSignature({
      ...DEFAULT_COMPOSE_DRAFT,
      fl2va: { firstFrameId: 'a', lastFrameId: null, refSlots: ['b', 'c'] },
    });
    expect(sigNoLast).toContain('f:a,fr0:b,fr1:c');

    const sigWithLast = buildIdeaSignature({
      ...DEFAULT_COMPOSE_DRAFT,
      fl2va: { firstFrameId: 'a', lastFrameId: 'z', refSlots: ['b', 'c'] },
    });
    expect(sigWithLast).toContain('f:a,l:z,fr0:b');
    expect(sigWithLast).not.toContain('fr1:c');
  });
});

describe('Local Storage Policy, Prune Planning & Normalization Presets', () => {
  it('resolves image normalization presets and safely clamps custom settings', () => {
    expect(resolveImageNormalizeOptions({ ...DEFAULT_STORAGE_SETTINGS, imagePreset: 'compact' })).toEqual({
      maxDimension: 1024,
      quality: 0.8,
      preferCompactReencode: true,
    });
    expect(resolveImageNormalizeOptions({ ...DEFAULT_STORAGE_SETTINGS, imagePreset: 'balanced' })).toEqual({
      maxDimension: 1280,
      quality: 0.86,
      preferCompactReencode: true,
    });
    expect(resolveImageNormalizeOptions({ ...DEFAULT_STORAGE_SETTINGS, imagePreset: 'high' })).toEqual({
      maxDimension: 1536,
      quality: 0.92,
      preferCompactReencode: false,
    });

    const hydrated = hydrateStorageSettings({
      imagePreset: 'custom',
      imageMaxDimension: 9999,
      imageQualityPct: 12,
      cacheLimitMb: 50000,
      maxTrayItems: 2,
      prunePolicy: 'auto',
    });
    expect(hydrated.imageMaxDimension).toBe(2048);
    expect(hydrated.imageQualityPct).toBe(55);
    expect(hydrated.cacheLimitMb).toBe(8192);
    expect(hydrated.maxTrayItems).toBe(8);
    expect(hydrated.prunePolicy).toBe('auto');
  });

  it('plans LRU prune candidates without touching pinned items and flags server-expired videos', () => {
    const MB = 1024 * 1024;
    const now = 1_750_000_000_000;
    const summaries: CachedOutputSummary[] = [
      {
        jobId: 'job_pinned',
        modality: 'video',
        hasMedia: true,
        hasPoster: true,
        mimeType: 'video/mp4',
        bytes: 40 * MB,
        posterBytes: 20_000,
        cachedAt: now - 5 * 86_400_000,
        lastAccessedAt: now - 5 * 86_400_000,
        pinned: true,
      },
      {
        jobId: 'job_old_expired',
        modality: 'video',
        hasMedia: true,
        hasPoster: true,
        mimeType: 'video/mp4',
        bytes: 35 * MB,
        posterBytes: 20_000,
        cachedAt: now - 3 * 86_400_000,
        lastAccessedAt: now - 3 * 86_400_000,
        pinned: false,
      },
      {
        jobId: 'job_mid_active',
        modality: 'video',
        hasMedia: true,
        hasPoster: true,
        mimeType: 'video/mp4',
        bytes: 30 * MB,
        posterBytes: 20_000,
        cachedAt: now - 3_600_000,
        lastAccessedAt: now - 3_600_000,
        pinned: false,
      },
      {
        jobId: 'job_newest',
        modality: 'video',
        hasMedia: true,
        hasPoster: true,
        mimeType: 'video/mp4',
        bytes: 15 * MB,
        posterBytes: 20_000,
        cachedAt: now - 60_000,
        lastAccessedAt: now - 60_000,
        pinned: false,
      },
    ];

    const jobsById = new Map<string, ProviderJob>([
      [
        'job_old_expired',
        {
          jobId: 'job_old_expired',
          modality: 'video',
          prompt: 'old clip',
          status: 'completed',
          outputUrl: '/v1/jobs/job_old_expired/file',
          expiresAt: now - 10_000,
          createdAt: now - 3 * 86_400_000,
        },
      ],
      [
        'job_mid_active',
        {
          jobId: 'job_mid_active',
          modality: 'video',
          prompt: 'recent clip',
          status: 'completed',
          outputUrl: '/v1/jobs/job_mid_active/file',
          expiresAt: now + 12 * 3_600_000,
          createdAt: now - 3_600_000,
        },
      ],
    ]);

    // Total = 120 MB vs 100 MB limit (target headroom 80 MB => needs to reclaim 40 MB)
    const plan = planCachePrune({
      summaries,
      jobsById,
      limitMb: 100,
      warnThresholdPct: 80,
      targetHeadroomPct: 80,
      now,
    });

    expect(plan.status).toBe('over_limit');
    expect(plan.usagePct).toBe(120);
    expect(plan.overageBytes).toBe(20 * MB);
    // Pinned item must NEVER be selected even though it is oldest
    expect(plan.candidates.map((c) => c.jobId)).toEqual(['job_old_expired', 'job_mid_active']);
    expect(plan.reclaimableBytes).toBe(65 * MB);
    expect(plan.serverExpiredCount).toBe(1);
    expect(plan.pinnedExceedsLimit).toBe(false);

    // Age filter (> 2 days, unpinned only) selects only job_old_expired
    const older = selectCachedOutputsByAge({
      summaries,
      jobsById,
      olderThanDays: 2,
      includePinned: false,
      now,
    });
    expect(older.map((c) => c.jobId)).toEqual(['job_old_expired']);

    // Limit 0 disables cache planning cleanly
    expect(
      planCachePrune({ summaries, jobsById, limitMb: 0, now }).status,
    ).toBe('disabled');
  });

  it('formats bytes and remaining server TTLs cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(250 * 1024)).toBe('250 KB');
    expect(formatBytes(4.2 * 1024 * 1024)).toBe('4.2 MB');
    expect(formatBytes(1.5 * 1024 * 1024 * 1024)).toBe('1.50 GB');

    const now = 1_750_000_000_000;
    expect(formatRemainingTtl(now - 1000, now)).toBe('Expired');
    expect(formatRemainingTtl(now + 45 * 60_000, now)).toBe('45m left');
    expect(formatRemainingTtl(now + 14 * 3_600_000, now)).toBe('14h left');
  });
});

describe('Zero-Dependency Disk Export (.zip STORE builder & History Backup)', () => {
  it('computes standard IEEE 802.3 CRC-32 and builds a valid PKZIP STORE archive', () => {
    const encoder = new TextEncoder();
    expect(computeCrc32(encoder.encode('123456789'))).toBe(0xcbf43926);

    const payloadA = encoder.encode('hello-splicy-video');
    const payloadB = new Uint8Array([0x00, 0x01, 0x02, 0xff, 0xfe]);
    const zipBytes = buildStoreZipBytes([
      { name: 'clip-1.mp4', data: payloadA, modifiedAt: Date.UTC(2026, 11, 10, 12, 0, 0) },
      { name: 'splicy-history.json', data: payloadB, modifiedAt: Date.UTC(2026, 11, 10, 12, 0, 0) },
    ]);

    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    // Starts with Local File Header signature PK\x03\x04
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    // Ends with End of Central Directory record PK\x05\x06 (22 bytes from end)
    const eocdOffset = zipBytes.byteLength - 22;
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
    expect(view.getUint16(eocdOffset + 8, true)).toBe(2);
    expect(view.getUint16(eocdOffset + 10, true)).toBe(2);
    // Central directory starts at recorded offset with signature PK\x01\x02
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    expect(view.getUint32(cdOffset, true)).toBe(0x02014b50);

    // Verify first entry's filename & exact uncompressed payload bytes inside LFH
    const nameLen = view.getUint16(26, true);
    const dataLen = view.getUint32(18, true);
    const extractedName = new TextDecoder().decode(zipBytes.subarray(30, 30 + nameLen));
    const extractedPayload = zipBytes.subarray(30 + nameLen, 30 + nameLen + dataLen);
    expect(extractedName).toBe('clip-1.mp4');
    expect(new TextDecoder().decode(extractedPayload)).toBe('hello-splicy-video');
  });

  it('builds sortable export filenames and safely roundtrips history JSON backups', () => {
    const job: ProviderJob = {
      jobId: 'job_abc123456789',
      modality: 'video',
      mode: 'fl2va',
      prompt: 'smooth dolly shot',
      idea: 'dolly in',
      seed: 4242,
      status: 'completed',
      duration: 5,
      canvas: [736, 1280],
      createdAt: new Date(2026, 11, 10, 9, 30, 0).getTime(),
      source: 'local',
    };

    expect(buildExportFilename(job.jobId, 'video', 'video/mp4', job)).toBe(
      '2026-12-10_fl2va_c123456789.mp4',
    );

    const backupJson = buildHistoryBackupJson([job]);
    expect(backupJson).not.toContain('apiKey');
    const parsed = parseHistoryBackupJson(backupJson);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].jobId).toBe(job.jobId);
    expect(parsed[0].prompt).toBe('smooth dolly shot');
    expect(parsed[0].seed).toBe(4242);
    expect(parsed[0].idea).toBe('dolly in');
  });
});

describe('Web image drag-and-drop extraction', () => {
  it('prefers <img src> from text/html over linked page URL in text/uri-list', () => {
    const result = extractDroppedWebImage({
      html: '<a href="https://example.com/artworks/123"><img src="https://cdn.example.com/img/full.jpg?w=1200&amp;q=90" alt="Sunset Hero"></a>',
      uriList: 'https://example.com/artworks/123',
      text: 'https://example.com/artworks/123',
    });
    expect(result).toEqual({
      url: 'https://cdn.example.com/img/full.jpg?w=1200&q=90',
      label: 'Sunset Hero',
    });
  });

  it('normalizes protocol-relative URLs and supports uri-list & data:image fallbacks', () => {
    expect(
      extractDroppedWebImage({
        html: '<img src="//cdn.example.com/a.webp">',
      }),
    ).toEqual({ url: 'https://cdn.example.com/a.webp', label: undefined });

    expect(
      extractDroppedWebImage({
        uriList: '# comment line\nhttps://cdn.example.com/direct.png\n',
      }),
    ).toEqual({ url: 'https://cdn.example.com/direct.png' });

    expect(
      extractDroppedWebImage({
        text: 'data:image/png;base64,iVBORw0KGgo=',
      }),
    ).toEqual({ url: 'data:image/png;base64,iVBORw0KGgo=' });

    expect(extractDroppedWebImage({ text: 'not a url' })).toBeNull();
  });
});

describe('API-agnostic job lifecycle normalization & progress estimation', () => {
  it('normalizes status/stage across diverse BYOE provider conventions', () => {
    expect(normalizeJobStatusAndStage('IN_QUEUE')).toEqual({ status: 'queued', stage: 'queued' });
    expect(normalizeJobStatusAndStage('assigned')).toEqual({ status: 'queued', stage: 'dispatched' });
    expect(normalizeJobStatusAndStage('starting')).toEqual({ status: 'queued', stage: 'dispatched' });
    expect(normalizeJobStatusAndStage('IN_PROGRESS')).toEqual({ status: 'running', stage: 'running' });
    expect(normalizeJobStatusAndStage('processing')).toEqual({ status: 'running', stage: 'running' });
    expect(normalizeJobStatusAndStage('uploading')).toEqual({ status: 'running', stage: 'uploading' });
    expect(normalizeJobStatusAndStage('running', 'screening')).toEqual({ status: 'running', stage: 'screening' });
    expect(normalizeJobStatusAndStage('succeeded')).toEqual({ status: 'completed', stage: 'completed' });
    expect(normalizeJobStatusAndStage('canceled')).toEqual({ status: 'failed', stage: 'failed' });
    expect(normalizeJobStatusAndStage('TIMED_OUT')).toEqual({ status: 'failed', stage: 'failed' });
  });

  it('parses epoch ms, epoch sec, and ISO-8601 timestamps and preserves clock-skew offset', () => {
    expect(parseTimestampMs(1765445000000)).toBe(1765445000000);
    expect(parseTimestampMs(1765445000)).toBe(1765445000000);
    expect(parseTimestampMs('2026-12-11T09:15:00.000Z')).toBe(Date.parse('2026-12-11T09:15:00.000Z'));
    expect(parseTimestampMs('invalid')).toBeNull();

    const now = Date.now();
    const skewedServerTime = now + 12_000;
    const job = normalizeProviderJob(
      {
        id: 'byoe_1',
        modality: 'video',
        duration: 5,
        status: 'in_progress',
        created_at: '2026-12-11T09:10:00Z',
        started_at: Math.floor((skewedServerTime - 15_000) / 1000),
        finished_at: null,
      },
      skewedServerTime,
    );
    expect(job.status).toBe('running');
    expect(job.stage).toBe('running');
    expect(job.createdAt).toBe(Date.parse('2026-12-11T09:10:00Z'));
    expect(job.startedAt).toBe(Math.floor((skewedServerTime - 15_000) / 1000) * 1000);
    expect(job.serverTime).toBe(skewedServerTime);
    expect(Math.abs((job.serverClockOffsetMs ?? 0) - 12_000)).toBeLessThan(200);

    // Also supports provider inferenceStartedAt + stage + startedAt
    const providerJob = normalizeProviderJob({
      jobId: 'sub_vid_1',
      modality: 'video',
      duration: 3,
      status: 'running',
      stage: 'uploading',
      inferenceStartedAt: now - 20_000,
      serverTime: now,
    });
    expect(providerJob.status).toBe('running');
    expect(providerJob.stage).toBe('uploading');
    expect(providerJob.startedAt).toBe(now - 20_000);
  });

  it('prefers explicit provider progress, otherwise computes smooth skew-compensated asymptotic %', () => {
    const baseNow = 1_765_445_000_000;

    // Provider explicit progress always wins
    expect(
      computeJobProgressPercent(
        { jobId: 'j1', modality: 'video', prompt: '', status: 'running', progress: 0.42 },
        baseNow,
      ),
    ).toBe(42);

    // Queued -> null, Completed -> 100
    expect(
      computeJobProgressPercent(
        { jobId: 'j2', modality: 'video', prompt: '', status: 'queued', duration: 5 },
        baseNow,
      ),
    ).toBeNull();
    expect(
      computeJobProgressPercent(
        { jobId: 'j3', modality: 'video', prompt: '', status: 'completed', duration: 5 },
        baseNow,
      ),
    ).toBe(100);

    // Asymptotic curve for 5s video (expected 45s): monotonically increases, never exceeds 95%
    const mkRunning = (elapsedSec: number, stage: 'running' | 'uploading' = 'running'): ProviderJob => ({
      jobId: 'j4',
      modality: 'video',
      prompt: '',
      status: 'running',
      stage,
      duration: 5,
      startedAt: baseNow - elapsedSec * 1000,
      serverClockOffsetMs: 0,
    });
    const p5 = computeJobProgressPercent(mkRunning(5), baseNow)!;
    const p22 = computeJobProgressPercent(mkRunning(22), baseNow)!;
    const p45 = computeJobProgressPercent(mkRunning(45), baseNow)!;
    const p300 = computeJobProgressPercent(mkRunning(300), baseNow)!;
    expect(p5).toBeGreaterThan(10);
    expect(p22).toBeGreaterThan(p5);
    expect(p45).toBeGreaterThan(p22);
    expect(p45).toBeLessThanOrEqual(90);
    expect(p300).toBe(95);

    // Finalizing stage nudges to 92-97%
    const pUpload = computeJobProgressPercent(mkRunning(10, 'uploading'), baseNow)!;
    expect(pUpload).toBeGreaterThanOrEqual(92);
    expect(pUpload).toBeLessThanOrEqual(97);

    // Duration formatting helper
    expect(formatDurationShort(4200)).toBe('4.2s');
    expect(formatDurationShort(72_000)).toBe('1m 12s');
  });

  it('enforces monotonic merges and fills client-observed startedAt/completedAt for minimal BYOE endpoints', () => {
    const t0 = 1_765_445_000_000;
    const queued: ProviderJob = {
      jobId: 'byoe_min_1',
      modality: 'image',
      prompt: 'portrait',
      status: 'queued',
      stage: 'queued',
      createdAt: t0,
      source: 'local',
    };

    // Minimal provider flips status to running without startedAt -> client records fallback startedAt
    const running = mergeProviderJobs(
      queued,
      { jobId: 'byoe_min_1', modality: 'image', prompt: 'portrait', status: 'running' },
      'https://byoe.example',
      t0 + 4000,
    );
    expect(running.status).toBe('running');
    expect(running.startedAt).toBe(t0 + 4000);

    // Stale queued poll cannot regress running -> queued
    const stale = mergeProviderJobs(
      running,
      { jobId: 'byoe_min_1', modality: 'image', prompt: 'portrait', status: 'queued' },
      'https://byoe.example',
      t0 + 5000,
    );
    expect(stale.status).toBe('running');
    expect(stale.startedAt).toBe(t0 + 4000);

    // Transition to completed without completedAt -> client records fallback completedAt
    const done = mergeProviderJobs(
      stale,
      { jobId: 'byoe_min_1', modality: 'image', prompt: 'portrait', status: 'completed', outputUrl: '/out.png' },
      'https://byoe.example',
      t0 + 9500,
    );
    expect(done.status).toBe('completed');
    expect(done.stage).toBe('completed');
    expect(done.startedAt).toBe(t0 + 4000);
    expect(done.completedAt).toBe(t0 + 9500);

    // Backup roundtrip preserves startedAt, completedAt, and stage
    const roundtripped = parseHistoryBackupJson(buildHistoryBackupJson([done]));
    expect(roundtripped[0].startedAt).toBe(t0 + 4000);
    expect(roundtripped[0].completedAt).toBe(t0 + 9500);
    expect(roundtripped[0].stage).toBe('completed');
  });
});

describe('Separated Vid, Pic, and LLM API helpers & multi-setup token', () => {
  it('resolves independent Vid and Pic credentials and detects shared vs distinct endpoints', () => {
    const distinct = {
      apiBaseUrl: 'https://vid.example.com/',
      apiKey: 'vid_tok_1',
      imageApiBaseUrl: 'https://pic.example.com/',
      imageApiKey: 'pic_tok_2',
    };
    expect(resolveModalityEndpoint(distinct, 'video')).toEqual({
      apiBaseUrl: 'https://vid.example.com',
      apiKey: 'vid_tok_1',
    });
    expect(resolveModalityEndpoint(distinct, 'image')).toEqual({
      apiBaseUrl: 'https://pic.example.com',
      apiKey: 'pic_tok_2',
    });
    expect(areVideoAndImageSameEndpoint(distinct)).toBe(false);

    const shared = {
      apiBaseUrl: 'https://unified.example.com/',
      apiKey: 'shared_tok',
      imageApiBaseUrl: 'https://unified.example.com',
      imageApiKey: 'shared_tok',
    };
    expect(areVideoAndImageSameEndpoint(shared)).toBe(true);
  });

  it('parses single tokens (with optional model) and Vid/Pic/LLM bundle tokens', () => {
    const llmSingle = parseMultiSetupToken(
      JSON.stringify({
        url: 'https://openrouter.ai/api/v1/',
        key: 'sk-or-test',
        model: 'google/gemini-2.5-flash',
      }),
    );
    expect(llmSingle).toEqual({
      single: {
        url: 'https://openrouter.ai/api/v1',
        key: 'sk-or-test',
        model: 'google/gemini-2.5-flash',
      },
    });

    const bundleB64 = Buffer.from(
      JSON.stringify({
        vid: { url: 'https://vid.example.com/', key: 'vid_k' },
        pic: { url: 'https://pic.example.com/', key: 'pic_k' },
        llm: { url: 'https://llm.example.com/v1', key: 'llm_k', model: 'vision-fast' },
      }),
      'utf8',
    ).toString('base64url');
    expect(parseMultiSetupToken(bundleB64)).toEqual({
      video: { url: 'https://vid.example.com', key: 'vid_k' },
      image: { url: 'https://pic.example.com', key: 'pic_k' },
      llm: { url: 'https://llm.example.com/v1', key: 'llm_k', model: 'vision-fast' },
    });
  });

  it('uses separate editable LLM prompt guides for FL2VA, Ref2VA, Text2VA, and Pic/Img2Img', () => {
    const customGuides = hydratePromptGuides({
      fl2va: 'CUSTOM FL2VA GUIDE',
      ref2va: 'CUSTOM REF2VA GUIDE',
      text2va: 'CUSTOM TEXT2VA GUIDE',
      image: 'CUSTOM IMG2IMG GUIDE',
    });
    const settings = {
      ...DEFAULT_ENHANCER_SETTINGS,
      systemPrompt: customGuides.fl2va,
      promptGuides: customGuides,
    };

    expect(resolveSystemPromptForSettings(settings, 'video', 'fl2va')).toBe('CUSTOM FL2VA GUIDE');
    expect(resolveSystemPromptForSettings(settings, 'video', 'ref2va')).toBe('CUSTOM REF2VA GUIDE');
    expect(resolveSystemPromptForSettings(settings, 'video', 'text2va')).toBe('CUSTOM TEXT2VA GUIDE');
    expect(resolveSystemPromptForSettings(settings, 'image', 'fl2va')).toBe('CUSTOM IMG2IMG GUIDE');

    // Defaults differ cleanly across all 4 modes
    expect(DEFAULT_PROMPT_GUIDES.fl2va).not.toBe(DEFAULT_PROMPT_GUIDES.ref2va);
    expect(DEFAULT_PROMPT_GUIDES.ref2va).not.toBe(DEFAULT_PROMPT_GUIDES.image);
    expect(DEFAULT_PROMPT_GUIDES.image).toContain('Img2Img');
  });

  it('resolves History card reference mini-cards from storage or falls back to blank cards', () => {
    const trayUrls = new Map([['tray_1', 'blob:tray-1']]);

    // 1) Local job with 1 ref in tray storage + 1 ref missing from storage
    const cards = resolveJobRefMiniCards(
      {
        jobId: 'job_fl_1',
        modality: 'video',
        mode: 'fl2va',
        prompt: 'test',
        status: 'completed',
        inputRefs: [
          { role: 'first_frame', trayItemId: 'tray_1', label: 'Start' },
          { role: 'last_frame', trayItemId: 'tray_deleted', label: 'End' },
        ],
      },
      trayUrls,
    );
    expect(cards).toHaveLength(2);
    expect(cards[0].src).toBe('blob:tray-1');
    expect(cards[0].missing).toBe(false);
    expect(cards[1].src).toBeNull();
    expect(cards[1].missing).toBe(true);

    // 2) Remote-synced FL2VA job with no local inputRefs -> shows 1 blank card
    const remoteCards = resolveJobRefMiniCards(
      {
        jobId: 'job_remote_fl',
        modality: 'video',
        mode: 'fl2va',
        prompt: 'remote',
        status: 'completed',
      },
      trayUrls,
    );
    expect(remoteCards).toHaveLength(1);
    expect(remoteCards[0].src).toBeNull();
    expect(remoteCards[0].missing).toBe(true);

    // 3) Pure Text2VA job -> shows 0 ref cards
    const t2vCards = resolveJobRefMiniCards(
      {
        jobId: 'job_t2v',
        modality: 'video',
        mode: 'text2va',
        prompt: 'text only',
        status: 'completed',
      },
      trayUrls,
    );
    expect(t2vCards).toHaveLength(0);
  });

  it('parses, filters, and expands @ image-slot mention chips accurately for the Vision LLM', () => {
    const raw = 'Start from @1st and transition to @Last while keeping outfit from @R1 (ignore email@1st.com)';
    const segments = parseSlotMentionSegments(raw);
    expect(segments.filter((s) => s.type === 'mention')).toEqual([
      { type: 'mention', key: '1st' },
      { type: 'mention', key: 'Last' },
      { type: 'mention', key: 'R1' },
    ]);
    expect(serializeSlotMentionSegments(segments)).toBe(raw);

    const expandedFl2va = expandSlotMentionsForLlm(raw, 'video', 'fl2va', [
      { role: 'first_frame' },
      { role: 'last_frame' },
      { role: 'reference_image' },
    ]);
    expect(expandedFl2va).toContain('Picture 1 (Start)');
    expect(expandedFl2va).toContain('Picture 2 (End)');
    expect(expandedFl2va).toContain('Picture 3');
    expect(expandedFl2va).toContain('email@1st.com');

    const expandedDirectFl2va = expandSlotMentionsForLlm(
      raw,
      'video',
      'fl2va',
      [{ role: 'first_frame' }, { role: 'last_frame' }, { role: 'reference_image' }],
      { includeRoleHint: false },
    );
    expect(expandedDirectFl2va).toContain('Picture 1 and transition to Picture 2');
    expect(expandedDirectFl2va).toContain('Picture 3');

    const expandedImg = expandSlotMentionsForLlm('Put @Ref1 in the jacket from @Ref2', 'image', 'fl2va', [
      { role: 'reference_image' },
      { role: 'reference_image' },
    ]);
    expect(expandedImg).toBe('Put <Picture 1> in the jacket from <Picture 2>');

    // Structured enhancer parity checks: FL2VA alignment, identical endpoints, Ref2VA repair & per-mode tokens
    expect(maxTokensForMode('image')).toBe(450);
    expect(maxTokensForMode('text2va')).toBe(550);
    expect(maxTokensForMode('fl2va')).toBe(600);
    expect(maxTokensForMode('ref2va')).toBe(750);

    const alignLine = buildFl2vaAlignmentLine(5, [
      { role: 'first_frame' },
      { role: 'last_frame' },
      { role: 'reference_image' },
    ]);
    expect(alignLine).toContain('0.00-second mark');
    expect(alignLine).toContain('5.00-second mark');
    expect(alignLine).toContain('Picture 3 serves as a visual reference.');

    const sameEndPayload = buildEnhancerPayload({
      settings: { ...DEFAULT_ENHANCER_SETTINGS, apiKey: 'sk-test' },
      endpointUrl: 'https://api.example.com/v1/chat/completions',
      modality: 'video',
      videoMode: 'fl2va',
      duration: 5,
      brief: 'waves and returns',
      images: [
        { role: 'first_frame', dataUri: 'data:image/jpeg;base64,SAME', sourceId: 'img_same' },
        { role: 'last_frame', dataUri: 'data:image/jpeg;base64,SAME', sourceId: 'img_same' },
      ],
    });
    const userParts = (sameEndPayload.messages as Array<{ content: Array<{ text?: string }> }>)[1].content;
    const dirText = userParts[userParts.length - 1].text ?? '';
    expect(dirText).toContain('Start and End frames are IDENTICAL');
    expect(dirText).toContain('ALIGNMENT LINE');

    expect(
      repairFl2vaOutput('integrated_multimodal_description:\n[Shot 1] Moves smoothly.', alignLine),
    ).toBe(`${alignLine}\n\nintegrated_multimodal_description:\n[Shot 1] Moves smoothly.`);

    const repairedRef = repairRef2vaOutput(
      'subject_definitions:\n<Subject 1>: Woman in blue jacket.\n<Picture 1>: identity\n\nsummary:\n[reference generation] <Subject 1> greets <Subject 2>.',
    );
    expect(repairedRef).toContain('<Subject 2>: Generated secondary subject matching the pose.');

    const filtered = filterSlotMentionOptions(
      [
        { key: '1st', label: '1st', role: 'first_frame', colorHex: '#6d4aff', assigned: true },
        { key: 'Last', label: 'Last', role: 'last_frame', colorHex: '#10b981', assigned: false },
        { key: 'R1', label: 'R1', role: 'reference_image', colorHex: '#f59e0b', assigned: true },
      ],
      'r',
    );
    expect(filtered.map((o) => o.key)).toEqual(['R1']);

    // Prompt token budget estimator (2,040 token cap)
    expect(MAX_PROMPT_TOKENS).toBe(2040);
    expect(estimatePromptTokens('')).toBe(0);
    expect(estimatePromptTokens('A cinematic slow dolly shot.')).toBeGreaterThan(4);
    expect(estimatePromptTokens('word '.repeat(2100))).toBeGreaterThan(MAX_PROMPT_TOKENS);
  });

  it('auto-resolves Text2VA when video slots are empty and probes unified OpenAI LLM models', async () => {
    expect(
      resolveEffectiveVideoMode({
        videoMode: 'fl2va',
        fl2va: { firstFrameId: null, lastFrameId: null, refSlots: [null, null] },
        ref2va: { slots: [null, null, null] },
      }),
    ).toBe('text2va');

    expect(
      resolveEffectiveVideoMode({
        videoMode: 'fl2va',
        fl2va: { firstFrameId: 'img_1', lastFrameId: null, refSlots: [null, null] },
        ref2va: { slots: [null, null, null] },
      }),
    ).toBe('fl2va');

    expect(
      resolveEffectiveVideoMode({
        videoMode: 'ref2va',
        fl2va: { firstFrameId: 'img_1', lastFrameId: null, refSlots: [null, null] },
        ref2va: { slots: [null, null, null] },
      }),
    ).toBe('text2va');

    expect(
      resolveEffectiveVideoMode({
        videoMode: 'ref2va',
        fl2va: { firstFrameId: null, lastFrameId: null, refSlots: [null, null] },
        ref2va: { slots: ['img_2', null, null] },
      }),
    ).toBe('ref2va');

    // Bare domain & localhost normalization
    expect(normalizeUserEndpointUrl('api.example.com')).toBe('https://api.example.com');
    expect(normalizeUserEndpointUrl('localhost:8787')).toBe('http://localhost:8787');
    expect(normalizeUserEndpointUrl('not a domain')).toBe('');

    // Unified endpoint OpenAI /v1/models auto-detection
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: 'vision-fast-1' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ) as unknown as typeof fetch;
    const detected = await probeOpenAiChatModel('api.example.com', 'tok_123', mockFetch);
    expect(detected).toEqual({
      endpointUrl: 'https://api.example.com/v1/chat/completions',
      model: 'vision-fast-1',
    });

    const missingFetch = vi.fn().mockResolvedValue(new Response('Not found', { status: 404 })) as unknown as typeof fetch;
    expect(await probeOpenAiChatModel('api.example.com', 'tok_123', missingFetch)).toBeNull();
  });
});

describe('Firefox MV3 compatibility & sidebar adapter', () => {
  it('uses chrome.sidePanel when available and falls back to Firefox sidebarAction', async () => {
    const setPanelBehavior = vi.fn().mockResolvedValue(undefined);
    const chromeOpen = vi.fn().mockResolvedValue(undefined);
    const firefoxOpen = vi.fn().mockResolvedValue(undefined);
    const firefoxToggle = vi.fn().mockResolvedValue(undefined);

    // Chrome surface
    expect(
      await configureSidebarActionBehavior({ sidePanel: { setPanelBehavior, open: chromeOpen } }),
    ).toBe('sidePanel');
    expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: true });
    expect(openSidebarInUserGesture(42, { sidePanel: { open: chromeOpen } })).toBe(true);
    expect(chromeOpen).toHaveBeenCalledWith({ windowId: 42 });
    // Action click toggle is a no-op when Chrome sidePanel handles openPanelOnActionClick
    expect(
      toggleSidebarOnActionClick({
        sidePanel: { setPanelBehavior },
        sidebarAction: { toggle: firefoxToggle },
      }),
    ).toBe(false);
    expect(firefoxToggle).not.toHaveBeenCalled();

    // Firefox surface
    expect(
      await configureSidebarActionBehavior({
        sidebarAction: { open: firefoxOpen, toggle: firefoxToggle },
      }),
    ).toBe('sidebarAction');
    expect(openSidebarInUserGesture(42, { sidebarAction: { open: firefoxOpen } })).toBe(true);
    expect(firefoxOpen).toHaveBeenCalledTimes(1);
    expect(toggleSidebarOnActionClick({ sidebarAction: { toggle: firefoxToggle } })).toBe(true);
    expect(firefoxToggle).toHaveBeenCalledTimes(1);
  });

  it('ships a valid Firefox MV3 manifest with Gecko ID and data_collection_permissions', () => {
    const manifestPath = resolve(__dirname, '../manifest.firefox.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      manifest_version: number;
      permissions: string[];
      optional_permissions?: string[];
      host_permissions?: string[];
      background?: { scripts?: string[]; service_worker?: string; type?: string };
      sidebar_action?: { default_panel?: string; default_title?: string };
      side_panel?: unknown;
      browser_specific_settings?: {
        gecko?: {
          id?: string;
          strict_min_version?: string;
          data_collection_permissions?: { required?: string[] };
        };
      };
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).not.toContain('sidePanel');
    expect(manifest.permissions).toEqual(
      expect.arrayContaining(['contextMenus', 'storage', 'activeTab', 'scripting', 'alarms']),
    );
    expect(manifest.optional_permissions).toContain('clipboardRead');
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.side_panel).toBeUndefined();
    expect(manifest.sidebar_action?.default_panel).toBe('sidepanel.html');
    expect(manifest.background?.scripts).toEqual(['background.js']);
    expect(manifest.background?.service_worker).toBeUndefined();
    expect(manifest.browser_specific_settings?.gecko?.id).toBe('splicy@briefcandle.github.io');
    expect(manifest.browser_specific_settings?.gecko?.strict_min_version).toBe('142.0');
    expect(manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required).toEqual([
      'none',
    ]);
  });
});
