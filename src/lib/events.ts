import { normalizeProviderJob, ProviderApiError, type ProviderClient } from './api';
import { parseTimestampMs } from './progress';
import type { LiveConnectionState, ProviderJob } from './types';

export interface JobEventsClientOptions {
  client: ProviderClient;
  getActiveJobIds: () => string[];
  onJobUpdate: (job: ProviderJob) => void;
  onBatchSync: (jobs: ProviderJob[]) => void;
  onStateChange: (state: LiveConnectionState) => void;
  webSocketCtor?: typeof WebSocket;
  fallbackIntervalMs?: number;
}

/**
 * Push-first real-time job updates manager:
 * - Requests a short-lived single-use ticket via `POST /v1/events/ticket` and upgrades `GET /v1/events?ticket=...`.
 * - Zero polling while connected; sends `'ping'` every 30s for lightweight keepalive.
 * - Single-flight batched `GET /v1/jobs?ids=...` catch-up on reconnect or foreground focus.
 * - Gentle 15s batched fallback ONLY when push is unsupported or disconnected AND active jobs exist,
 *   pausing while hidden and backing off cleanly on 429 / Retry-After. Stops immediately when idle.
 */
export class JobEventsManager {
  private readonly opts: JobEventsClientOptions;
  private readonly wsCtor: typeof WebSocket | undefined;
  private readonly baseFallbackMs: number;
  private currentFallbackMs: number;
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private syncInFlight = false;
  private visible = true;
  private reconnectDelayMs = 1_500;
  private pushSupported = true;
  private disposed = false;
  private everConnected = false;

  constructor(opts: JobEventsClientOptions) {
    this.opts = opts;
    this.wsCtor = opts.webSocketCtor ?? (typeof WebSocket !== 'undefined' ? WebSocket : undefined);
    this.baseFallbackMs = opts.fallbackIntervalMs ?? 15_000;
    this.currentFallbackMs = this.baseFallbackMs;
    if (typeof document !== 'undefined') {
      this.visible = !document.hidden;
    }
  }

  start(): void {
    if (this.disposed || !this.opts.client.isConfigured()) {
      this.opts.onStateChange('idle');
      return;
    }
    void this.connect();
  }

  setVisible(isVisible: boolean): void {
    if (this.disposed || this.visible === isVisible) return;
    this.visible = isVisible;
    if (!isVisible) {
      this.stopFallbackTimer();
      return;
    }
    // Foregrounded: do one single batched catch-up and resume fallback if needed
    void this.syncActiveOnce();
    this.notifyActiveJobsChanged();
  }

  /** Called when active jobs change (e.g. a new job was submitted) so fallback can wake if push is unavailable. */
  notifyActiveJobsChanged(): void {
    if (this.disposed) return;
    const activeIds = this.opts.getActiveJobIds();
    const isLive = Boolean(this.ws && this.ws.readyState === 1);
    if (!isLive) {
      if (activeIds.length > 0 && this.visible) {
        this.scheduleNextFallbackTick(this.currentFallbackMs);
      } else {
        this.stopFallbackTimer();
        if (!this.pushSupported) {
          this.opts.onStateChange('idle');
        }
      }
    }
  }

  async syncActiveOnce(): Promise<void> {
    if (this.disposed || this.syncInFlight || !this.opts.client.isConfigured()) return;
    const ids = this.opts.getActiveJobIds();
    if (ids.length === 0) return;

    this.syncInFlight = true;
    try {
      const jobs = await this.opts.client.listJobs({ ids });
      this.currentFallbackMs = this.baseFallbackMs;
      if (!this.disposed && jobs.length > 0) {
        this.opts.onBatchSync(jobs);
      }
    } catch (err) {
      if (err instanceof ProviderApiError && err.status === 429) {
        this.currentFallbackMs = Math.min(
          60_000,
          Math.max(err.retryAfterMs ?? this.currentFallbackMs * 2, this.baseFallbackMs),
        );
      }
    } finally {
      this.syncInFlight = false;
    }
  }

  stop(): void {
    this.disposed = true;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, 'panel_closed');
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  private clearTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopFallbackTimer();
  }

  private stopFallbackTimer(): void {
    if (this.fallbackTimer) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  private scheduleNextFallbackTick(delayMs: number): void {
    if (this.fallbackTimer || this.disposed || !this.visible) return;
    if (this.opts.getActiveJobIds().length === 0) return;
    this.opts.onStateChange('fallback');
    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = null;
      if (this.disposed || !this.visible) return;
      const ids = this.opts.getActiveJobIds();
      if (ids.length === 0) {
        if (!this.pushSupported) this.opts.onStateChange('idle');
        return;
      }
      void this.syncActiveOnce().finally(() => {
        if (this.disposed) return;
        const isLive = Boolean(this.ws && this.ws.readyState === 1);
        if (!isLive && this.visible && this.opts.getActiveJobIds().length > 0) {
          this.scheduleNextFallbackTick(this.currentFallbackMs);
        } else if (!isLive && !this.pushSupported) {
          this.opts.onStateChange('idle');
        }
      });
    }, delayMs);
  }

  private async connect(): Promise<void> {
    if (this.disposed || !this.opts.client.isConfigured()) return;
    if (!this.wsCtor || !this.pushSupported) {
      this.scheduleNextFallbackTick(this.currentFallbackMs);
      return;
    }

    this.opts.onStateChange('connecting');

    let wsUrl: string;
    try {
      const { ticket } = await this.opts.client.mintEventsTicket();
      if (this.disposed) return;
      wsUrl = this.opts.client.buildWebSocketUrl(ticket);
    } catch (err) {
      if (this.disposed) return;
      if (err instanceof ProviderApiError && (err.status === 404 || err.status === 405 || err.status === 501)) {
        this.pushSupported = false;
        if (this.opts.getActiveJobIds().length > 0 && this.visible) {
          this.scheduleNextFallbackTick(this.currentFallbackMs);
        } else {
          this.opts.onStateChange('idle');
        }
        return;
      }
      if (err instanceof ProviderApiError && err.status === 401) {
        this.opts.onStateChange('disconnected');
        return;
      }
      const retryFloor = err instanceof ProviderApiError ? err.retryAfterMs : undefined;
      this.scheduleReconnect(retryFloor);
      return;
    }

    let ws: WebSocket;
    try {
      ws = new this.wsCtor(wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws = ws;

    ws.onopen = () => {
      if (this.disposed) {
        try {
          ws.close(1000, 'disposed');
        } catch {
          // ignore
        }
        return;
      }
      const wasReconnect = this.everConnected;
      this.everConnected = true;
      this.reconnectDelayMs = 1_500;
      this.currentFallbackMs = this.baseFallbackMs;
      this.stopFallbackTimer();
      this.opts.onStateChange('live');

      if (wasReconnect) {
        void this.syncActiveOnce();
      }

      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (ws.readyState === 1) {
          try {
            ws.send('ping');
          } catch {
            // ignore
          }
        }
      }, 30_000);
    };

    ws.onmessage = (event) => {
      if (this.disposed || typeof event.data !== 'string' || event.data === 'pong') return;
      try {
        const msg = JSON.parse(event.data) as {
          type?: string;
          job?: Record<string, unknown>;
          serverTime?: unknown;
          server_time?: unknown;
        };
        if (msg.type === 'job_update' && msg.job && typeof msg.job === 'object') {
          const envelopeServerTime = parseTimestampMs(msg.serverTime ?? msg.server_time);
          this.opts.onJobUpdate(normalizeProviderJob(msg.job, envelopeServerTime));
        }
      } catch {
        // ignore non-JSON frames
      }
    };

    ws.onclose = (ev) => {
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (this.ws === ws) {
        this.ws = null;
      }
      if (this.disposed) return;
      // 4001 = API key revoked; stop reconnecting until user updates Settings
      if (ev.code === 4001) {
        this.opts.onStateChange('disconnected');
        return;
      }
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose handles reconnect/fallback
    };
  }

  private scheduleReconnect(minDelayMs?: number): void {
    if (this.disposed) return;
    if (this.opts.getActiveJobIds().length > 0 && this.visible) {
      this.scheduleNextFallbackTick(this.currentFallbackMs);
    } else {
      this.opts.onStateChange('disconnected');
    }
    if (this.reconnectTimer) return;
    const baseDelay = Math.max(this.reconnectDelayMs, minDelayMs ?? 0);
    // Add +/-20% jitter to avoid thundering-herd reconnects on server restarts
    const jitter = 0.8 + Math.random() * 0.4;
    const delay = Math.round(baseDelay * jitter);
    this.reconnectDelayMs = Math.min(30_000, Math.round(this.reconnectDelayMs * 1.8));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }
}
