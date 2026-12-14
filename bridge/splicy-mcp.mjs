#!/usr/bin/env node
/**
 * Splicy Local Agent Bridge (Zero-Dependency MCP stdio + 127.0.0.1 WS/RPC)
 *
 * Lets local agents (Antigravity, Codex, Claude Code, Cursor) or local scripts
 * drive an opt-in Splicy Chrome extension instance as a shared visual
 * workspace & viewport.
 *
 * Security invariants:
 * - Binds strictly to 127.0.0.1 (loopback only).
 * - Rejects browser webpage origins (http:// / https://) to prevent CSWSH/CSRF.
 * - Requires a shared pairing token verified via timingSafeEqual.
 * - Exposes only Splicy's closed media-adapter command set.
 *
 * Usage:
 *   node bridge/splicy-mcp.mjs                      # MCP stdio mode (default)
 *   node bridge/splicy-mcp.mjs --serve              # Local HTTP/WS daemon mode for scripts
 *   node bridge/splicy-mcp.mjs --print-config       # Print ready-to-paste MCP config JSON
 *
 * Options / Env:
 *   --port <1024..65535>   or SPLICY_BRIDGE_PORT    (default: 17389)
 *   --token <secret>       or SPLICY_BRIDGE_TOKEN   (default: ~/.splicy/bridge-token)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_BRIDGE_PORT = 17389;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_MESSAGE_BYTES = 80 * 1024 * 1024;
const MAX_LOCAL_IMAGE_BYTES = 16 * 1024 * 1024;
const DEFAULT_RPC_TIMEOUT_MS = 90_000;
const MCP_SERVER_INFO = { name: 'splicy-mcp', version: '0.1.0' };
const SUPPORTED_MCP_PROTOCOLS = new Set(['2025-03-26', '2024-11-05']);

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
};

export const MCP_TOOLS = [
  {
    name: 'splicy_status',
    description:
      'Inspect Splicy connection status, provider host, credit balance, bridge safety mode (stage_only vs allow_submit), tray/job counts, and Studio draft summary.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'splicy_runtimes',
    description:
      'Discover available inference runtimes, supported durations, and canvases from the connected BYOE API.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'splicy_tray_list',
    description: 'List reference images currently stored in the Splicy local Media Tray.',
    inputSchema: {
      type: 'object',
      properties: {
        pinnedOnly: { type: 'boolean', description: 'Return only pinned tray items.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max items to return.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_tray_add',
    description:
      'Add a local image file (by filePath) or base64 image dataUri into the Splicy Media Tray.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute or relative path to a local image file.' },
        dataUri: {
          type: 'string',
          description: 'Alternative to filePath: base64 data:image/<type>;base64,... string.',
        },
        label: { type: 'string', description: 'Optional display label in the tray.' },
        pin: { type: 'boolean', description: 'Pin the item immediately so it is never auto-pruned.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_tray_pin',
    description: 'Pin or unpin a reference image in the Splicy Media Tray.',
    inputSchema: {
      type: 'object',
      required: ['id', 'pinned'],
      properties: {
        id: { type: 'string' },
        pinned: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_tray_delete',
    description: 'Remove an image from the Splicy Media Tray (and clear any Studio slot referencing it).',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_tray_clear_unused',
    description:
      'Clear unpinned reference images in the Media Tray that are not currently assigned to any Studio slot.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'splicy_studio_get_draft',
    description: 'Read the current Splicy Studio compose draft (modality, mode, prompt, slots, duration, aspect, seed).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'splicy_studio_set_draft',
    description:
      'Update the Splicy Studio compose draft and image slot assignments. Visible live in the Splicy side panel.',
    inputSchema: {
      type: 'object',
      properties: {
        modality: { type: 'string', enum: ['video', 'image'] },
        videoMode: { type: 'string', enum: ['fl2va', 'ref2va', 'text2va'] },
        idea: { type: 'string' },
        prompt: { type: 'string' },
        duration: { type: 'integer', enum: [1, 3, 5, 7, 10] },
        videoAspect: { type: 'string', enum: ['9:16', '16:9'] },
        imageAspect: { type: 'string', enum: ['9:16', '16:9', '1:1'] },
        seed: { type: ['integer', 'null'], minimum: 0 },
        clearSlots: { type: 'boolean' },
        fl2va: {
          type: 'object',
          properties: {
            firstFrameId: { type: ['string', 'null'] },
            lastFrameId: { type: ['string', 'null'] },
            refSlots: { type: 'array', items: { type: ['string', 'null'] }, maxItems: 2 },
          },
          additionalProperties: false,
        },
        ref2vaSlots: { type: 'array', items: { type: ['string', 'null'] }, maxItems: 3 },
        imageRefSlots: { type: 'array', items: { type: ['string', 'null'] }, maxItems: 3 },
        focus: { type: 'boolean', description: 'Focus Studio tab in Splicy if open (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_studio_enhance_prompt',
    description:
      'Run Splicy’s configured Vision LLM prompt enhancer using the current Studio draft and assigned images.',
    inputSchema: {
      type: 'object',
      properties: {
        idea: { type: 'string', description: 'Optional short idea override.' },
        applyToDraft: { type: 'boolean', description: 'Apply enhanced prompt to Studio draft (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_studio_quote',
    description: 'Estimate credit cost for the current Studio draft.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'splicy_studio_submit',
    description:
      'Submit the current Studio draft as a generation job. Only succeeds when the user enabled "Allow submit" mode in Splicy Settings → Local Agent.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Optional prompt override.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_jobs_list',
    description: 'List Splicy jobs (synced with the connected API plus local cache/pin status).',
    inputSchema: {
      type: 'object',
      properties: {
        sync: { type: 'boolean', description: 'Fetch latest remote jobs before listing (default true).' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        status: { type: 'string', enum: ['queued', 'assigned', 'running', 'uploading', 'completed', 'failed'] },
        modality: { type: 'string', enum: ['video', 'image'] },
        pinnedOnly: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_jobs_get',
    description: 'Get details and current status for a specific Splicy job.',
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: { type: 'string' },
        sync: { type: 'boolean', description: 'Refresh from provider if non-terminal (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_jobs_pin',
    description: 'Pin or unpin a job locally in Splicy (pinning downloads and caches the output locally).',
    inputSchema: {
      type: 'object',
      required: ['jobId', 'pinned'],
      properties: {
        jobId: { type: 'string' },
        pinned: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_jobs_reuse',
    description:
      'Load a past job’s prompt, mode, duration, aspect, seed, and surviving tray references into the Studio draft (same as Remix/Reuse).',
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: { jobId: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_jobs_delete',
    description: 'Delete a job from Splicy local history/cache (and optionally from the remote provider).',
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: { type: 'string' },
        deleteRemote: { type: 'boolean', description: 'Also delete on provider API (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_jobs_export',
    description: 'Export a completed job output file from Splicy to a local file path on disk.',
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: { type: 'string' },
        outputPath: {
          type: 'string',
          description:
            'Destination file path or directory. Defaults to a temp folder under OS tmpdir if omitted.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_storage_stats',
    description:
      'Inspect Splicy local storage usage (tray bytes, cached videos/images, cacheLimitMb, browser quota, persistence) and the current cache prune plan.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'splicy_storage_update_settings',
    description:
      'Update Splicy storage and media settings (e.g. increase/decrease cacheLimitMb up to 8192 MB, maxTrayItems 8..200, imagePreset, prunePolicy, autoCacheNewOutputs, cacheRemoteOnPlay, syncRemoteHistory). Never modifies API keys or bridge security mode.',
    inputSchema: {
      type: 'object',
      properties: {
        cacheLimitMb: {
          type: 'integer',
          minimum: 0,
          maximum: 8192,
          description: 'Local media cache cap in MB (0 disables output caching; 50..8192 MB).',
        },
        maxTrayItems: { type: 'integer', minimum: 8, maximum: 200 },
        imagePreset: { type: 'string', enum: ['compact', 'balanced', 'high', 'custom'] },
        imageMaxDimension: { type: 'integer', minimum: 512, maximum: 2048 },
        imageQualityPct: { type: 'integer', minimum: 55, maximum: 95 },
        warnThresholdPct: { type: 'integer', minimum: 50, maximum: 95 },
        prunePolicy: { type: 'string', enum: ['ask', 'auto'] },
        autoCacheNewOutputs: { type: 'boolean' },
        cacheRemoteOnPlay: { type: 'boolean' },
        includeHistoryJsonOnExport: { type: 'boolean' },
        syncRemoteHistory: { type: 'boolean' },
        remoteHistoryLimit: { type: 'integer', minimum: 5, maximum: 60 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_storage_prune',
    description:
      'Reclaim local cached video/image blobs while keeping job history metadata and pinned items intact. Omit filters to prune oldest unpinned outputs until within cacheLimitMb.',
    inputSchema: {
      type: 'object',
      properties: {
        jobIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Specific job IDs whose cached media blobs should be evicted.',
        },
        includePinned: {
          type: 'boolean',
          description: 'Only applies when jobIds is explicitly specified (default false).',
        },
        olderThanDays: {
          type: 'number',
          minimum: 0,
          description: 'Prune unpinned cached outputs older than this many days.',
        },
        modality: { type: 'string', enum: ['all', 'video', 'image'] },
        clearAllUnpinned: {
          type: 'boolean',
          description: 'Evict all unpinned cached media blobs immediately.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_data_export_history',
    description:
      'Export Splicy portable job history metadata as splicy-history.json (contains zero API keys). Optionally saves directly to outputPath.',
    inputSchema: {
      type: 'object',
      properties: {
        outputPath: {
          type: 'string',
          description: 'Optional local file path or directory to save splicy-history.json.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_data_import_history',
    description:
      'Import and merge an Splicy history backup JSON file (by filePath or raw jsonText) into local job history.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to local splicy-history.json file.' },
        jsonText: { type: 'string', description: 'Alternative to filePath: raw history backup JSON string.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'splicy_ui_focus',
    description: 'Focus a tab or preview a specific job inside the open Splicy side panel.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: { type: 'string', enum: ['studio', 'images', 'history'] },
        jobId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
];

const TOOL_TO_RPC_METHOD = {
  splicy_status: 'splicy.status',
  splicy_runtimes: 'splicy.runtimes',
  splicy_tray_list: 'tray.list',
  splicy_tray_add: 'tray.add',
  splicy_tray_pin: 'tray.pin',
  splicy_tray_delete: 'tray.delete',
  splicy_tray_clear_unused: 'tray.clear_unused',
  splicy_studio_get_draft: 'studio.get_draft',
  splicy_studio_set_draft: 'studio.set_draft',
  splicy_studio_enhance_prompt: 'studio.enhance_prompt',
  splicy_studio_quote: 'studio.quote',
  splicy_studio_submit: 'studio.submit',
  splicy_jobs_list: 'jobs.list',
  splicy_jobs_get: 'jobs.get',
  splicy_jobs_pin: 'jobs.pin',
  splicy_jobs_reuse: 'jobs.reuse',
  splicy_jobs_delete: 'jobs.delete',
  splicy_jobs_export: 'jobs.export',
  splicy_storage_stats: 'storage.stats',
  splicy_storage_update_settings: 'storage.update_settings',
  splicy_storage_prune: 'storage.prune',
  splicy_data_export_history: 'data.export_history',
  splicy_data_import_history: 'data.import_history',
  splicy_ui_focus: 'ui.focus',
};

export function timingSafeTokenEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isForbiddenWebOrigin(originHeader) {
  if (!originHeader || typeof originHeader !== 'string') return false;
  const lower = originHeader.trim().toLowerCase();
  if (!lower) return false;
  // Allow extension origins; block standard web page origins and null/file origins
  if (lower.startsWith('chrome-extension://') || lower.startsWith('moz-extension://')) {
    return false;
  }
  return true;
}

export function encodeWsFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | (opcode & 0x0f), len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export function encodeWsText(text) {
  return encodeWsFrame(0x1, Buffer.from(text, 'utf8'));
}

export function encodeWsClose(code = 1000, reason = '') {
  const reasonBuf = Buffer.from(reason, 'utf8');
  const payload = Buffer.alloc(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  return encodeWsFrame(0x8, payload);
}

export function createWsFrameDecoder({ onText, onPing, onClose, onError }) {
  let buffer = Buffer.alloc(0);
  let fragChunks = [];
  let fragBytes = 0;

  return function push(chunk) {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);

    while (buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_WS_MESSAGE_BYTES)) {
          onError?.(new Error('WebSocket frame exceeds max message limit'));
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_WS_MESSAGE_BYTES) {
        onError?.(new Error('WebSocket frame exceeds max message limit'));
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (buffer.length < totalLen) return;

      let payload = Buffer.allocUnsafe(payloadLen);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        const start = offset + 4;
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = buffer[start + i] ^ mask[i & 3];
        }
      } else {
        buffer.copy(payload, 0, offset, offset + payloadLen);
      }

      buffer = buffer.subarray(totalLen);

      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        onClose?.(code);
        return;
      }
      if (opcode === 0x9) {
        onPing?.(payload);
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }

      if (opcode === 0x1 || opcode === 0x0) {
        if (opcode === 0x1) {
          fragChunks = [payload];
          fragBytes = payload.length;
        } else {
          fragChunks.push(payload);
          fragBytes += payload.length;
          if (fragBytes > MAX_WS_MESSAGE_BYTES) {
            onError?.(new Error('Fragmented WebSocket message exceeds max limit'));
            return;
          }
        }
        if (fin) {
          const full = fragChunks.length === 1 ? fragChunks[0] : Buffer.concat(fragChunks);
          fragChunks = [];
          fragBytes = 0;
          onText?.(full.toString('utf8'));
        }
      }
    }
  };
}

function detectImageMime(filePath, buf) {
  const ext = path.extname(filePath).toLowerCase();
  if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return 'image/png';
}

export function loadOrCreateLocalToken(tokenPath = path.join(os.homedir(), '.splicy', 'bridge-token')) {
  try {
    if (fs.existsSync(tokenPath)) {
      const existing = fs.readFileSync(tokenPath, 'utf8').trim();
      if (existing.length >= 16) return existing;
    }
  } catch {
    // fall through and create new token
  }
  const token = `idb_${crypto.randomBytes(24).toString('hex')}`;
  try {
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  } catch {
    // if disk is read-only, still return ephemeral token
  }
  return token;
}

export function createSplicyBridgeServer({
  port = DEFAULT_BRIDGE_PORT,
  token,
  rpcTimeoutMs = DEFAULT_RPC_TIMEOUT_MS,
  onLog,
}) {
  if (!token || typeof token !== 'string' || token.trim().length < 8) {
    throw new Error('Bridge token must be at least 8 characters.');
  }
  const cleanToken = token.trim();

  let activeSocket = null;
  let activeMode = 'stage_only';
  let nextRpcId = 1;
  const pending = new Map();

  function rejectAllPending(reason) {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pending.delete(id);
    }
  }

  function callExtension(method, params = {}) {
    if (!activeSocket || activeSocket.destroyed) {
      const actualPort = server.address()?.port ?? port;
      return Promise.reject(
        new Error(
          `Splicy extension is not connected to ws://127.0.0.1:${actualPort}. Keep Chrome running and enable Settings → Local Agent with the matching pairing token.`,
        ),
      );
    }

    const id = nextRpcId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Splicy command "${method}" timed out after ${Math.round(rpcTimeoutMs / 1000)}s.`));
      }, rpcTimeoutMs);

      pending.set(id, { resolve, reject, timer });
      try {
        activeSocket.write(
          encodeWsText(JSON.stringify({ jsonrpc: '2.0', id, method, params })),
        );
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  async function executeMcpTool(toolName, rawArgs) {
    const rpcMethod = TOOL_TO_RPC_METHOD[toolName];
    if (!rpcMethod) {
      throw new Error(`Unknown tool: ${toolName}`);
    }
    const args = rawArgs && typeof rawArgs === 'object' ? { ...rawArgs } : {};

    // Local disk read convenience for tray.add
    if (toolName === 'splicy_tray_add' && typeof args.filePath === 'string' && !args.dataUri) {
      const resolvedPath = path.resolve(args.filePath);
      const stat = fs.statSync(resolvedPath);
      if (!stat.isFile()) {
        throw new Error(`Path is not a file: ${resolvedPath}`);
      }
      if (stat.size === 0 || stat.size > MAX_LOCAL_IMAGE_BYTES) {
        throw new Error(
          `File size (${stat.size} bytes) must be between 1 byte and ${Math.round(MAX_LOCAL_IMAGE_BYTES / (1024 * 1024))} MiB.`,
        );
      }
      const bytes = fs.readFileSync(resolvedPath);
      const mime = detectImageMime(resolvedPath, bytes);
      args.dataUri = `data:${mime};base64,${bytes.toString('base64')}`;
      if (!args.label) {
        args.label = path.basename(resolvedPath);
      }
      delete args.filePath;
    }

    // Local disk write convenience for jobs.export
    if (toolName === 'splicy_jobs_export') {
      const requestedOut = typeof args.outputPath === 'string' ? args.outputPath.trim() : '';
      delete args.outputPath;
      const exported = await callExtension('jobs.export', args);
      const bytes = Buffer.from(exported.dataBase64 || '', 'base64');
      let destPath;
      if (requestedOut) {
        const resolved = path.resolve(requestedOut);
        const isExistingDir = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
        destPath = isExistingDir ? path.join(resolved, exported.filename) : resolved;
      } else {
        destPath = path.join(os.tmpdir(), 'splicy-exports', exported.filename);
      }
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, bytes);
      return {
        jobId: exported.jobId,
        modality: exported.modality,
        filename: exported.filename,
        mimeType: exported.mimeType,
        bytes: bytes.length,
        savedPath: destPath,
      };
    }

    // Local disk write convenience for data.export_history
    if (toolName === 'splicy_data_export_history') {
      const requestedOut = typeof args.outputPath === 'string' ? args.outputPath.trim() : '';
      delete args.outputPath;
      const exported = await callExtension('data.export_history', args);
      if (requestedOut) {
        const resolved = path.resolve(requestedOut);
        const isExistingDir = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
        const destPath = isExistingDir ? path.join(resolved, exported.filename) : resolved;
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, exported.jsonText, 'utf8');
        return {
          jobCount: exported.jobCount,
          filename: exported.filename,
          savedPath: destPath,
        };
      }
      return exported;
    }

    // Local disk read convenience for data.import_history
    if (toolName === 'splicy_data_import_history' && typeof args.filePath === 'string' && !args.jsonText) {
      const resolvedPath = path.resolve(args.filePath);
      const stat = fs.statSync(resolvedPath);
      if (!stat.isFile() || stat.size > MAX_LOCAL_IMAGE_BYTES) {
        throw new Error(`Invalid backup file path or oversized JSON: ${resolvedPath}`);
      }
      args.jsonText = fs.readFileSync(resolvedPath, 'utf8');
      delete args.filePath;
    }

    return await callExtension(rpcMethod, args);
  }

  function handleMcpMessage(msg) {
    if (!msg || typeof msg !== 'object') return Promise.resolve(null);
    const { id, method, params } = msg;

    // Notifications (no id)
    if (id === undefined || id === null) {
      return Promise.resolve(null);
    }

    if (method === 'initialize') {
      const requestedVersion =
        typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05';
      const protocolVersion = SUPPORTED_MCP_PROTOCOLS.has(requestedVersion)
        ? requestedVersion
        : '2024-11-05';
      return Promise.resolve({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: MCP_SERVER_INFO,
        },
      });
    }

    if (method === 'ping') {
      return Promise.resolve({ jsonrpc: '2.0', id, result: {} });
    }

    if (method === 'tools/list') {
      return Promise.resolve({
        jsonrpc: '2.0',
        id,
        result: { tools: MCP_TOOLS },
      });
    }

    if (method === 'tools/call') {
      const toolName = typeof params?.name === 'string' ? params.name : '';
      const toolArgs = params?.arguments ?? {};
      return executeMcpTool(toolName, toolArgs)
        .then((res) => ({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
            structuredContent: res,
          },
        }))
        .catch((err) => ({
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: err instanceof Error ? err.message : String(err),
              },
            ],
          },
        }));
    }

    return Promise.resolve({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }

  const server = http.createServer((req, res) => {
    // Reject web page origins strictly (no CORS headers ever)
    if (isForbiddenWebOrigin(req.headers.origin)) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'forbidden_origin' }));
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(
        JSON.stringify({
          ok: true,
          extensionConnected: Boolean(activeSocket && !activeSocket.destroyed),
          mode: activeMode,
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.pathname === '/rpc') {
      const auth = req.headers.authorization || '';
      const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!timingSafeTokenEqual(provided, cleanToken)) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_WS_MESSAGE_BYTES) {
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
          return;
        }
        const rpcId = body.id ?? null;
        const method = typeof body.method === 'string' ? body.method : '';
        callExtension(method, body.params ?? {})
          .then((result) => {
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(JSON.stringify({ jsonrpc: '2.0', id: rpcId, result }));
          })
          .catch((err) => {
            const code = typeof err?.code === 'number' ? err.code : -32000;
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: rpcId,
                error: { code, message: err instanceof Error ? err.message : String(err) },
              }),
            );
          });
      });
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  server.on('upgrade', (req, socket) => {
    if (isForbiddenWebOrigin(req.headers.origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const wsKey = req.headers['sec-websocket-key'];
    if (!wsKey || typeof wsKey !== 'string') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n'),
    );

    let authed = false;
    const authTimer = setTimeout(() => {
      if (!authed && !socket.destroyed) {
        try {
          socket.write(encodeWsClose(4001, 'auth_timeout'));
        } catch {
          // ignore
        }
        socket.destroy();
      }
    }, 5_000);

    const decoder = createWsFrameDecoder({
      onPing(payload) {
        if (!socket.destroyed) {
          socket.write(encodeWsFrame(0xa, payload));
        }
      },
      onClose() {
        socket.destroy();
      },
      onError() {
        socket.destroy();
      },
      onText(raw) {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }

        if (!authed) {
          if (msg.method !== 'bridge.hello') {
            socket.write(encodeWsClose(4001, 'hello_required'));
            socket.destroy();
            return;
          }
          const supplied = typeof msg.params?.token === 'string' ? msg.params.token : '';
          if (!timingSafeTokenEqual(supplied, cleanToken)) {
            socket.write(
              encodeWsText(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id ?? '__bridge_hello__',
                  error: { code: 4001, message: 'Invalid pairing token' },
                }),
              ),
            );
            socket.write(encodeWsClose(4001, 'invalid_token'));
            socket.destroy();
            return;
          }
          authed = true;
          clearTimeout(authTimer);

          if (activeSocket && activeSocket !== socket && !activeSocket.destroyed) {
            try {
              activeSocket.write(encodeWsClose(1000, 'replaced'));
              activeSocket.destroy();
            } catch {
              // ignore
            }
          }
          activeSocket = socket;
          activeMode = msg.params?.mode === 'allow_submit' ? 'allow_submit' : 'stage_only';
          socket.write(
            encodeWsText(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id ?? '__bridge_hello__',
                result: { ok: true, server: MCP_SERVER_INFO },
              }),
            ),
          );
          onLog?.(`Splicy connected (mode=${activeMode})`);
          return;
        }

        if (msg.method === 'bridge.ping') {
          socket.write(encodeWsText(JSON.stringify({ jsonrpc: '2.0', method: 'bridge.pong' })));
          return;
        }

        if (msg.method === 'bridge.mode') {
          activeMode = msg.params?.mode === 'allow_submit' ? 'allow_submit' : 'stage_only';
          return;
        }

        // Response to an RPC request we sent to Splicy
        if (msg.id !== undefined && pending.has(msg.id)) {
          const entry = pending.get(msg.id);
          pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            const err = new Error(msg.error.message || 'Splicy RPC error');
            err.code = msg.error.code;
            err.data = msg.error.data;
            entry.reject(err);
          } else {
            entry.resolve(msg.result);
          }
        }
      },
    });

    socket.on('data', (chunk) => decoder(chunk));
    socket.on('close', () => {
      clearTimeout(authTimer);
      if (activeSocket === socket) {
        activeSocket = null;
        rejectAllPending('Splicy extension disconnected.');
        onLog?.('Splicy disconnected');
      }
    });
    socket.on('error', () => {
      socket.destroy();
    });
  });

  return {
    server,
    callExtension,
    executeMcpTool,
    handleMcpMessage,
    isExtensionConnected: () => Boolean(activeSocket && !activeSocket.destroyed),
    getMode: () => activeMode,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          const addr = server.address();
          resolve({ host: '127.0.0.1', port: typeof addr === 'object' && addr ? addr.port : port });
        });
      });
    },
    close() {
      rejectAllPending('Bridge server closing');
      if (activeSocket && !activeSocket.destroyed) {
        try {
          activeSocket.write(encodeWsClose(1000, 'shutdown'));
          activeSocket.destroy();
        } catch {
          // ignore
        }
      }
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function parseCliArgs(argv) {
  const out = {
    port: Number(process.env.SPLICY_BRIDGE_PORT || DEFAULT_BRIDGE_PORT),
    token: process.env.SPLICY_BRIDGE_TOKEN || '',
    serve: false,
    printConfig: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' && argv[i + 1]) {
      out.port = Number(argv[++i]);
    } else if (a === '--token' && argv[i + 1]) {
      out.token = argv[++i];
    } else if (a === '--serve') {
      out.serve = true;
    } else if (a === '--print-config') {
      out.printConfig = true;
    }
  }
  if (!Number.isInteger(out.port) || out.port < 1024 || out.port > 65535) {
    out.port = DEFAULT_BRIDGE_PORT;
  }
  return out;
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  const token = opts.token.trim() || loadOrCreateLocalToken();
  const scriptPath = fileURLToPath(import.meta.url);

  if (opts.printConfig) {
    const mcpConfig = {
      mcpServers: {
        splicy: {
          command: 'node',
          args: [scriptPath],
          env: {
            SPLICY_BRIDGE_PORT: String(opts.port),
            SPLICY_BRIDGE_TOKEN: token,
          },
        },
      },
    };
    const pairingPayload = JSON.stringify({ port: opts.port, token });
    process.stdout.write(
      `Pairing Token (paste into Splicy → Settings → Local Agent):\n${pairingPayload}\n\nMCP Config:\n${JSON.stringify(mcpConfig, null, 2)}\n`,
    );
    return;
  }

  const bridge = createSplicyBridgeServer({
    port: opts.port,
    token,
    onLog: (line) => process.stderr.write(`[splicy-mcp] ${line}\n`),
  });

  const addr = await bridge.listen();
  process.stderr.write(
    `[splicy-mcp] Listening on ws://${addr.host}:${addr.port} (loopback only)\n`,
  );

  if (opts.serve) {
    process.stderr.write(
      `[splicy-mcp] Daemon mode active. Local scripts can POST http://${addr.host}:${addr.port}/rpc with Authorization: Bearer <token>\n`,
    );
    return;
  }

  // Standard MCP JSON-RPC 2.0 over stdio (NDJSON)
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
      );
      return;
    }
    void bridge.handleMcpMessage(msg).then((reply) => {
      if (reply) {
        process.stdout.write(`${JSON.stringify(reply)}\n`);
      }
    });
  });

  const shutdown = () => {
    void bridge.close().finally(() => process.exit(0));
  };
  rl.on('close', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  void runCli();
}
