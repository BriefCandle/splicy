import {
  AgentRpcError,
  executeAgentCommand,
  RPC_INTERNAL_ERROR,
  type AgentCommandDeps,
} from './agent-commands';
import { buildBridgeWsUrl, DEFAULT_AGENT_BRIDGE_SETTINGS } from './storage';
import type {
  AgentBridgeRuntimeState,
  AgentBridgeSettings,
} from './types';

export interface AgentBridgeClientOptions {
  deps: AgentCommandDeps;
  onStateChange?: (state: AgentBridgeRuntimeState) => void;
  webSocketCtor?: typeof WebSocket;
  pingIntervalMs?: number;
  baseReconnectMs?: number;
}

interface JsonRpcIncoming {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
}

/**
 * Outbound JSON-RPC 2.0 WebSocket client connecting Splicy's MV3 service worker
 * strictly to ws://127.0.0.1:<port> ONLY when explicitly enabled by the user.
 *
 * - Default OFF: zero localhost network traffic when disabled.
 * - Authenticated handshake (`bridge.hello`) with user pairing token before accepting commands.
 * - 20s heartbeat ping keeps MV3 service worker alive while connected.
 */
export class AgentBridgeClient {
  private readonly deps: AgentCommandDeps;
  private readonly onStateChange?: (state: AgentBridgeRuntimeState) => void;
  private readonly wsCtor: typeof WebSocket | undefined;
  private readonly pingIntervalMs: number;
  private readonly baseReconnectMs: number;

  private config: AgentBridgeSettings = { ...DEFAULT_AGENT_BRIDGE_SETTINGS };
  private state: AgentBridgeRuntimeState = { status: 'disabled', lastError: null };
  private ws: WebSocket | null = null;
  private authenticated = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelayMs: number;
  private disposed = false;

  constructor(options: AgentBridgeClientOptions) {
    this.deps = options.deps;
    this.onStateChange = options.onStateChange;
    this.wsCtor = options.webSocketCtor ?? (typeof WebSocket !== 'undefined' ? WebSocket : undefined);
    this.pingIntervalMs = options.pingIntervalMs ?? 20_000;
    this.baseReconnectMs = options.baseReconnectMs ?? 2_000;
    this.reconnectDelayMs = this.baseReconnectMs;
  }

  getState(): AgentBridgeRuntimeState {
    return { ...this.state };
  }

  configure(next: AgentBridgeSettings): void {
    const prev = this.config;
    this.config = { ...next };

    if (!next.enabled) {
      this.disconnectInternal('disabled', null);
      return;
    }

    if (!next.token.trim()) {
      this.disconnectInternal('auth_error', 'Set a pairing token to connect to the local bridge.');
      return;
    }

    const endpointChanged = prev.port !== next.port || prev.token !== next.token || !prev.enabled;
    if (endpointChanged || !this.ws || this.ws.readyState > 1) {
      this.reconnectDelayMs = this.baseReconnectMs;
      this.closeSocket();
      this.connect();
      return;
    }

    // Mode changed while already connected: notify the local bridge so status reflects it
    if (prev.mode !== next.mode && this.authenticated && this.ws?.readyState === 1) {
      this.sendJson({
        jsonrpc: '2.0',
        method: 'bridge.mode',
        params: { mode: next.mode },
      });
    }
  }

  /** Called by chrome.alarms or manual "Reconnect" button when enabled. */
  ensureConnected(): void {
    if (this.disposed || !this.config.enabled || !this.config.token.trim()) return;
    if (this.state.status === 'auth_error') return;
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    this.connect();
  }

  forceReconnect(): void {
    if (this.disposed || !this.config.enabled) return;
    if (!this.config.token.trim()) {
      this.disconnectInternal('auth_error', 'Set a pairing token to connect.');
      return;
    }
    this.reconnectDelayMs = this.baseReconnectMs;
    this.closeSocket();
    this.connect();
  }

  stop(): void {
    this.disposed = true;
    this.closeSocket();
    this.clearTimers();
  }

  private setState(partial: Partial<AgentBridgeRuntimeState>): void {
    this.state = { ...this.state, ...partial };
    this.onStateChange?.(this.getState());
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
  }

  private closeSocket(): void {
    this.clearTimers();
    this.authenticated = false;
    const sock = this.ws;
    this.ws = null;
    if (sock) {
      try {
        sock.onopen = null;
        sock.onmessage = null;
        sock.onclose = null;
        sock.onerror = null;
        sock.close(1000, 'reconfigure');
      } catch {
        // ignore
      }
    }
  }

  private disconnectInternal(status: AgentBridgeRuntimeState['status'], lastError: string | null): void {
    this.closeSocket();
    this.setState({
      status,
      connectedAt: null,
      lastError,
    });
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      // onclose handles reconnect
    }
  }

  private connect(): void {
    if (this.disposed || !this.config.enabled || !this.config.token.trim()) return;
    if (!this.wsCtor) {
      this.setState({ status: 'disconnected', lastError: 'WebSocket unavailable in runtime.' });
      return;
    }

    this.clearTimers();
    this.authenticated = false;
    this.setState({ status: 'connecting', lastError: null });

    const wsUrl = buildBridgeWsUrl(this.config.port);
    let sock: WebSocket;
    try {
      sock = new this.wsCtor(wsUrl);
    } catch (err) {
      this.setState({
        status: 'disconnected',
        lastError: err instanceof Error ? err.message : 'Unable to open local bridge socket.',
      });
      this.scheduleReconnect();
      return;
    }

    this.ws = sock;

    sock.onopen = () => {
      if (this.disposed || this.ws !== sock) return;
      this.sendJson({
        jsonrpc: '2.0',
        id: '__bridge_hello__',
        method: 'bridge.hello',
        params: {
          token: this.config.token,
          version: '1',
          mode: this.config.mode,
        },
      });
    };

    sock.onmessage = (event) => {
      if (this.disposed || this.ws !== sock || typeof event.data !== 'string') return;
      let msg: JsonRpcIncoming;
      try {
        msg = JSON.parse(event.data) as JsonRpcIncoming;
      } catch {
        return;
      }

      // Handshake response
      if (msg.id === '__bridge_hello__') {
        if (msg.error) {
          this.disconnectInternal(
            'auth_error',
            msg.error.message || 'Pairing token rejected by local bridge.',
          );
          return;
        }
        this.authenticated = true;
        this.reconnectDelayMs = this.baseReconnectMs;
        this.setState({
          status: 'connected',
          connectedAt: Date.now(),
          lastError: null,
        });
        this.startPingLoop(sock);
        return;
      }

      // Ignore any command until authenticated handshake succeeds
      if (!this.authenticated) return;

      if (msg.method === 'bridge.pong') return;

      // Incoming RPC request from local MCP bridge
      if (typeof msg.method === 'string' && msg.id !== undefined && msg.id !== null) {
        const reqId = msg.id;
        const method = msg.method;
        this.setState({ lastCommand: method, lastCommandAt: Date.now() });
        void executeAgentCommand(method, msg.params, this.deps)
          .then((result) => {
            if (this.ws !== sock || sock.readyState !== 1) return;
            this.sendJson({ jsonrpc: '2.0', id: reqId, result });
          })
          .catch((err: unknown) => {
            if (this.ws !== sock || sock.readyState !== 1) return;
            const code = err instanceof AgentRpcError ? err.code : RPC_INTERNAL_ERROR;
            const message = err instanceof Error ? err.message : 'Command failed';
            const data = err instanceof AgentRpcError ? err.data : undefined;
            this.sendJson({
              jsonrpc: '2.0',
              id: reqId,
              error: { code, message, ...(data ? { data } : {}) },
            });
          });
      }
    };

    sock.onclose = (ev) => {
      if (this.ws !== sock) return;
      this.ws = null;
      this.authenticated = false;
      this.clearTimers();
      if (this.disposed || !this.config.enabled) return;

      if (ev.code === 4001 || ev.code === 4003) {
        this.setState({
          status: 'auth_error',
          connectedAt: null,
          lastError: 'Pairing token mismatch. Check your token in Settings → Local Agent.',
        });
        return;
      }

      this.setState({
        status: 'disconnected',
        connectedAt: null,
        lastError: null,
      });
      this.scheduleReconnect();
    };

    sock.onerror = () => {
      // onclose handles state transition and backoff
    };
  }

  private startPingLoop(sock: WebSocket): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.ws !== sock || sock.readyState !== 1) return;
      this.sendJson({ jsonrpc: '2.0', method: 'bridge.ping', params: { t: Date.now() } });
    }, this.pingIntervalMs);
  }

  private scheduleReconnect(): void {
    if (this.disposed || !this.config.enabled || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(20_000, Math.round(this.reconnectDelayMs * 1.6));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}
