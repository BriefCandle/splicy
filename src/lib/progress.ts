import type { JobStage, JobStatus, ProviderJob } from './types';

const VALID_STAGES = new Set<JobStage>([
  'queued',
  'dispatched',
  'running',
  'uploading',
  'screening',
  'completed',
  'failed',
]);

/**
 * Parses provider timestamps across industry formats:
 * - Epoch milliseconds (e.g. 1765445000000)
 * - Epoch seconds (e.g. 1765445000)
 * - ISO-8601 strings (e.g. "2026-12-11T09:15:00Z")
 */
export function parseTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    if (value >= 1e12) return Math.floor(value);
    if (value >= 1e9 && value < 1e11) return Math.floor(value * 1000);
    return null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d{10,13}$/.test(trimmed)) {
      const n = Number(trimmed);
      return trimmed.length <= 10 ? n * 1000 : n;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
  }
  return null;
}

function mapStageToken(raw: unknown): JobStage | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (VALID_STAGES.has(s as JobStage)) return s as JobStage;
  switch (s) {
    case 'assigned':
    case 'starting':
    case 'scheduled':
      return 'dispatched';
    case 'in_progress':
    case 'processing':
    case 'generating':
    case 'active':
    case 'executing':
      return 'running';
    case 'finalizing':
    case 'saving':
    case 'encoding':
    case 'postprocessing':
      return 'uploading';
    case 'moderating':
    case 'verifying':
      return 'screening';
    case 'succeeded':
    case 'success':
    case 'done':
    case 'finished':
    case 'ready':
      return 'completed';
    case 'error':
    case 'errored':
    case 'canceled':
    case 'cancelled':
    case 'timed_out':
    case 'timeout':
    case 'rejected':
    case 'expired':
      return 'failed';
    case 'pending':
    case 'in_queue':
    case 'waiting':
    case 'submitted':
    case 'created':
      return 'queued';
    default:
      return null;
  }
}

/**
 * Normalizes arbitrary BYOE provider status/stage values into the canonical
 * 4-state public lifecycle (`queued | running | completed | failed`) plus an
 * optional granular `stage`.
 */
export function normalizeJobStatusAndStage(
  rawStatus: unknown,
  rawStage?: unknown,
): { status: JobStatus; stage: JobStage } {
  const s = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : '';
  let status: JobStatus = 'queued';
  let derivedStage: JobStage = 'queued';

  switch (s) {
    case 'assigned':
    case 'dispatched':
    case 'starting':
    case 'scheduled':
      status = 'queued';
      derivedStage = 'dispatched';
      break;
    case 'running':
    case 'in_progress':
    case 'processing':
    case 'generating':
    case 'active':
    case 'executing':
      status = 'running';
      derivedStage = 'running';
      break;
    case 'uploading':
    case 'finalizing':
    case 'saving':
    case 'encoding':
    case 'postprocessing':
      status = 'running';
      derivedStage = 'uploading';
      break;
    case 'screening':
    case 'moderating':
    case 'verifying':
      status = 'running';
      derivedStage = 'screening';
      break;
    case 'completed':
    case 'succeeded':
    case 'success':
    case 'done':
    case 'finished':
    case 'ready':
      status = 'completed';
      derivedStage = 'completed';
      break;
    case 'failed':
    case 'error':
    case 'errored':
    case 'canceled':
    case 'cancelled':
    case 'timed_out':
    case 'timeout':
    case 'rejected':
    case 'expired':
      status = 'failed';
      derivedStage = 'failed';
      break;
    case 'queued':
    case 'pending':
    case 'in_queue':
    case 'waiting':
    case 'submitted':
    case 'created':
    default:
      status = 'queued';
      derivedStage = 'queued';
      break;
  }

  if (status === 'completed' || status === 'failed') {
    return { status, stage: status };
  }

  const explicitStage = mapStageToken(rawStage);
  if (explicitStage && explicitStage !== 'completed' && explicitStage !== 'failed') {
    if (status === 'queued' && (explicitStage === 'queued' || explicitStage === 'dispatched')) {
      return { status, stage: explicitStage };
    }
    if (
      status === 'running' &&
      (explicitStage === 'running' || explicitStage === 'uploading' || explicitStage === 'screening')
    ) {
      return { status, stage: explicitStage };
    }
  }

  return { status, stage: derivedStage };
}

/** Normalizes provider numeric progress (`0..1` fraction or `0..100` percentage) to `[0, 100]`. */
export function normalizeNumericProgress(rawProgress: unknown): number | null {
  if (typeof rawProgress !== 'number' || !Number.isFinite(rawProgress) || rawProgress < 0) {
    return null;
  }
  const pct = rawProgress <= 1 ? rawProgress * 100 : rawProgress;
  return Math.max(0, Math.min(100, pct));
}

/**
 * Neutral expected generation duration (seconds) used only as a fallback when a
 * BYOE provider does not send explicit numeric `progress`.
 * Prefers provider-supplied `estimatedSeconds` when present; otherwise ~5s for
 * images and ~9s per video second.
 */
export function estimateExpectedDurationSeconds(
  job: Pick<ProviderJob, 'modality' | 'duration' | 'estimatedSeconds'>,
): number {
  if (
    typeof job.estimatedSeconds === 'number' &&
    Number.isFinite(job.estimatedSeconds) &&
    job.estimatedSeconds > 0
  ) {
    return Math.max(1, job.estimatedSeconds);
  }
  if (job.modality === 'image') {
    return 5;
  }
  const dur =
    typeof job.duration === 'number' && Number.isFinite(job.duration) && job.duration > 0
      ? job.duration
      : 5;
  return Math.max(5, dur * 9);
}

/**
 * Computes a smooth, monotonic display progress percentage (`0..100`) for any
 * job across arbitrary BYOE endpoints:
 * - `completed` -> `100`
 * - `queued` / `failed` -> `null`
 * - Provider-supplied numeric `progress` -> exact normalized value (always preferred)
 * - `running` without numeric `progress` -> smooth asymptotic curve based on
 *   skew-compensated elapsed time since `startedAt` (capped at 95%, nudged to 92-97%
 *   when `stage` is `uploading` or `screening`).
 */
export function computeJobProgressPercent(job: ProviderJob, nowMs = Date.now()): number | null {
  if (job.status === 'completed') return 100;
  if (job.status !== 'running') return null;

  const explicit = normalizeNumericProgress(job.progress);
  if (explicit !== null) {
    return Math.round(explicit);
  }

  const isFinalizing = job.stage === 'uploading' || job.stage === 'screening';
  if (typeof job.startedAt !== 'number' || !Number.isFinite(job.startedAt)) {
    return isFinalizing ? 95 : null;
  }

  const clockOffset =
    typeof job.serverClockOffsetMs === 'number' && Number.isFinite(job.serverClockOffsetMs)
      ? job.serverClockOffsetMs
      : 0;
  const elapsedSec = Math.max(0, (nowMs + clockOffset - job.startedAt) / 1000);
  const expectedSec = estimateExpectedDurationSeconds(job);
  const rawPct = 95 * (1 - Math.exp((-2.2 * elapsedSec) / expectedSec));

  if (isFinalizing) {
    return Math.round(Math.max(92, Math.min(97, Math.max(rawPct, 94))));
  }
  return Math.round(Math.max(1, Math.min(95, rawPct)));
}

export function isFinalizingStage(job: Pick<ProviderJob, 'status' | 'stage'>): boolean {
  return job.status === 'running' && (job.stage === 'uploading' || job.stage === 'screening');
}

export function formatDurationShort(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null;
  const totalSec = ms / 1000;
  if (totalSec < 1) return '<1s';
  if (totalSec < 60) return `${totalSec < 10 ? totalSec.toFixed(1) : Math.round(totalSec)}s`;
  const mins = Math.floor(totalSec / 60);
  const remSec = Math.round(totalSec % 60);
  return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
}

export function formatTimestampShort(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  try {
    return new Date(ms).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return null;
  }
}

const STATUS_RANK: Record<JobStatus, number> = {
  queued: 1,
  running: 2,
  completed: 3,
  failed: 3,
};

const STAGE_RANK: Record<JobStage, number> = {
  queued: 1,
  dispatched: 2,
  running: 3,
  uploading: 4,
  screening: 5,
  completed: 6,
  failed: 6,
};

/**
 * Merges an incoming provider job snapshot into an existing local record:
 * - Enforces monotonic status/stage progression (never regresses terminal -> active or running -> queued)
 * - Records client-observed `startedAt` / `completedAt` fallbacks for minimal BYOE endpoints that omit timestamps
 * - Preserves local metadata (`prompt`, `idea`, `seed`, `source`, `endpointOrigin`, `inputRefs`, `serverClockOffsetMs`)
 */
export function mergeProviderJobs(
  existing: ProviderJob | undefined,
  incomingRaw: ProviderJob,
  endpointOrigin?: string | null,
  nowMs = Date.now(),
): ProviderJob {
  const normIncoming = normalizeJobStatusAndStage(incomingRaw.status, incomingRaw.stage);
  const incoming: ProviderJob = {
    ...incomingRaw,
    status: normIncoming.status,
    stage: normIncoming.stage,
  };

  if (!existing) {
    const startedAt =
      incoming.startedAt ??
      (incoming.status === 'running' ? nowMs : null);
    const completedAt =
      incoming.completedAt ??
      (incoming.status === 'completed' || incoming.status === 'failed' ? nowMs : null);
    return {
      ...incoming,
      startedAt,
      completedAt,
      source: incoming.source ?? 'remote',
      endpointOrigin: incoming.endpointOrigin ?? endpointOrigin ?? null,
    };
  }

  const normExisting = normalizeJobStatusAndStage(existing.status, existing.stage);
  const existingTerminal = normExisting.status === 'completed' || normExisting.status === 'failed';
  const incomingRank = STATUS_RANK[incoming.status];
  const existingRank = STATUS_RANK[normExisting.status];

  const effectiveStatus: JobStatus = existingTerminal
    ? normExisting.status
    : incomingRank < existingRank
      ? normExisting.status
      : incoming.status;

  let effectiveStage: JobStage;
  if (effectiveStatus === 'completed' || effectiveStatus === 'failed') {
    effectiveStage = effectiveStatus;
  } else if (incomingRank < existingRank) {
    effectiveStage = normExisting.stage;
  } else if (
    incomingRank === existingRank &&
    STAGE_RANK[incoming.stage ?? normIncoming.stage] < STAGE_RANK[normExisting.stage]
  ) {
    effectiveStage = normExisting.stage;
  } else {
    effectiveStage = incoming.stage ?? normIncoming.stage;
  }

  const transitionedToRunning =
    normExisting.status === 'queued' && effectiveStatus === 'running';
  const transitionedToTerminal =
    !existingTerminal && (effectiveStatus === 'completed' || effectiveStatus === 'failed');

  const startedAt =
    incoming.startedAt ??
    existing.startedAt ??
    (transitionedToRunning || effectiveStatus === 'running' ? nowMs : null);
  const completedAt =
    incoming.completedAt ??
    existing.completedAt ??
    (transitionedToTerminal ? nowMs : null);

  return {
    ...existing,
    ...incoming,
    status: effectiveStatus,
    stage: effectiveStage,
    startedAt,
    completedAt,
    estimatedSeconds: incoming.estimatedSeconds ?? existing.estimatedSeconds ?? null,
    serverTime: incoming.serverTime ?? existing.serverTime ?? null,
    serverClockOffsetMs: incoming.serverClockOffsetMs ?? existing.serverClockOffsetMs ?? null,
    prompt:
      incoming.prompt && incoming.prompt !== '[purged]'
        ? incoming.prompt
        : existing.prompt || incoming.prompt,
    idea: incoming.idea ?? existing.idea ?? null,
    seed: incoming.seed ?? existing.seed ?? null,
    source: existing.source ?? incoming.source ?? 'remote',
    endpointOrigin: existing.endpointOrigin ?? incoming.endpointOrigin ?? endpointOrigin ?? null,
    inputRefs: existing.inputRefs ?? incoming.inputRefs ?? null,
  };
}
