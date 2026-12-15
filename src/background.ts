import { AgentBridgeClient } from './lib/agent-bridge';
import { createDefaultAgentCommandDeps } from './lib/agent-commands';
import { resolveImageNormalizeOptions } from './lib/cache-policy';
import { saveTrayItem } from './lib/db';
import { cropDataUrlToBlob, deriveImageLabel, normalizeImageBlob } from './lib/image-prep';
import {
  configureSidebarActionBehavior,
  openSidebarInUserGesture,
  toggleSidebarOnActionClick,
} from './lib/sidebar';
import { loadSettings } from './lib/storage';
import type {
  AgentBridgeRuntimeState,
  CaptureOriginKind,
  SplicyRuntimeMessage,
  MediaTrayItem,
} from './lib/types';

const MENU_ADD_IMAGE = 'splicy-add-image';
const MENU_PICK_ON_PAGE = 'splicy-pick-on-page';
const ALARM_AGENT_BRIDGE = 'splicy-agent-bridge-keepalive';

const agentBridge = new AgentBridgeClient({
  deps: createDefaultAgentCommandDeps((event) => {
    broadcastMessage({
      type: 'AGENT_STATE_CHANGED',
      areas: event.areas,
      focus: event.focus,
      toast: event.toast,
    });
  }),
  onStateChange: (state: AgentBridgeRuntimeState) => {
    broadcastMessage({ type: 'AGENT_BRIDGE_STATUS', state });
  },
});

async function syncAgentBridgeFromSettings(): Promise<void> {
  try {
    const settings = await loadSettings();
    agentBridge.configure(settings.agentBridge);
    if (typeof chrome !== 'undefined' && chrome.alarms) {
      if (settings.agentBridge.enabled && settings.agentBridge.token.trim()) {
        await Promise.resolve(
          chrome.alarms.create(ALARM_AGENT_BRIDGE, { periodInMinutes: 0.5 }),
        ).catch(() => {});
      } else {
        await Promise.resolve(chrome.alarms.clear(ALARM_AGENT_BRIDGE)).catch(() => {});
      }
    }
  } catch {
    // ignore startup race
  }
}

async function setupContextMenus(): Promise<void> {
  await Promise.resolve(chrome.contextMenus.removeAll()).catch(() => {});
  // Single clean option on any <img>: add straight into Splicy's cross-tab media tray
  chrome.contextMenus.create({
    id: MENU_ADD_IMAGE,
    title: 'Add image to Splicy',
    contexts: ['image'],
  });
  // Fallback for sites using CSS backgrounds, overlays, or <canvas> that block image right-click
  chrome.contextMenus.create({
    id: MENU_PICK_ON_PAGE,
    title: 'Pick image on page (Splicy)',
    contexts: ['page', 'frame', 'selection', 'video'],
  });
}

chrome.runtime.onInstalled.addListener(() => {
  void setupContextMenus();
  void configureSidebarActionBehavior();
  void syncAgentBridgeFromSettings();
});

chrome.runtime.onStartup.addListener(() => {
  void setupContextMenus();
  void configureSidebarActionBehavior();
  void syncAgentBridgeFromSettings();
});

if (typeof chrome !== 'undefined' && chrome.action?.onClicked) {
  chrome.action.onClicked.addListener(() => {
    toggleSidebarOnActionClick();
  });
}

if (typeof chrome !== 'undefined' && chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM_AGENT_BRIDGE) {
      agentBridge.ensureConnected();
    }
  });
}

if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes) => {
    if (
      'splicy_agent_bridge_config' in changes ||
      'splicy_agent_bridge_token' in changes ||
      'splicy_session_only_key' in changes
    ) {
      void syncAgentBridgeFromSettings();
    }
  });
}

void syncAgentBridgeFromSettings();

function broadcastMessage(msg: SplicyRuntimeMessage): void {
  try {
    void Promise.resolve(chrome.runtime.sendMessage(msg)).catch(() => {
      // Side panel / sidebar may still be opening; IndexedDB already holds the saved item
    });
  } catch {
    // Ignore when no extension receiver is listening yet
  }
}

async function storeCapturedBlob(
  blob: Blob,
  captureKind: CaptureOriginKind,
  labelSource?: string,
): Promise<MediaTrayItem> {
  const settings = await loadSettings();
  const normOpts = resolveImageNormalizeOptions(settings.storage);
  const prepared = await normalizeImageBlob(blob, normOpts);
  const item: MediaTrayItem = {
    id: `img_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
    blob: prepared.blob,
    thumbnailBlob: prepared.thumbnailBlob,
    mimeType: prepared.mimeType,
    width: prepared.width,
    height: prepared.height,
    bytes: prepared.bytes,
    label: deriveImageLabel(labelSource, 'Capture'),
    captureKind,
    addedAt: Date.now(),
    pinned: false,
  };
  await saveTrayItem(item, settings.storage.maxTrayItems);
  broadcastMessage({
    type: 'TRAY_UPDATED',
    addedId: item.id,
    toast: `Added ${item.label} (${item.width}×${item.height})`,
  });
  return item;
}

async function tryDirectFetch(srcUrl: string): Promise<Blob | null> {
  try {
    const res = await fetch(srcUrl, { method: 'GET', cache: 'force-cache' });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.size || (blob.type && !blob.type.startsWith('image/'))) {
      return null;
    }
    return blob;
  } catch {
    return null;
  }
}

interface PageProbeResult {
  dataUrl?: string;
  rect?: { x: number; y: number; width: number; height: number; dpr: number };
  alt?: string;
}

/**
 * Runs on-demand ONLY when the user clicks "Add image to Splicy" (zero persistent scripts).
 * 1) Attempts a same-origin page fetch (preserves page cookies & Referer at full resolution).
 * 2) Returns the clicked <img>'s visible bounding rect for automatic captureVisibleTab crop fallback.
 */
async function probeImageInActiveTab(tabId: number, srcUrl: string): Promise<PageProbeResult | null> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      args: [srcUrl],
      func: async (targetSrc: string): Promise<PageProbeResult> => {
        const imgs = Array.from(document.querySelectorAll('img'));
        let targetPath: string | null = null;
        try {
          targetPath = new URL(targetSrc, location.href).pathname;
        } catch {
          targetPath = null;
        }
        const matched =
          imgs.find((el) => el.currentSrc === targetSrc || el.src === targetSrc) ??
          imgs.find((el) => {
            try {
              return new URL(el.getAttribute('src') || '', location.href).href === targetSrc;
            } catch {
              return false;
            }
          }) ??
          (targetPath
            ? imgs.find((el) => {
                try {
                  return new URL(el.currentSrc || el.src || '', location.href).pathname === targetPath;
                } catch {
                  return false;
                }
              })
            : undefined);

        const alt = matched?.alt?.trim() || undefined;
        let rect: PageProbeResult['rect'];
        if (matched) {
          const r = matched.getBoundingClientRect();
          if (r.width >= 16 && r.height >= 16) {
            const x = Math.max(0, r.left);
            const y = Math.max(0, r.top);
            const right = Math.min(window.innerWidth, r.right);
            const bottom = Math.min(window.innerHeight, r.bottom);
            if (right - x >= 16 && bottom - y >= 16) {
              rect = {
                x,
                y,
                width: right - x,
                height: bottom - y,
                dpr: window.devicePixelRatio || 1,
              };
            }
          }
        }

        // Try same-origin / CORS fetch from page context (carries session cookies + Referer)
        try {
          const res = await fetch(targetSrc, { credentials: 'include' });
          if (res.ok) {
            const blob = await res.blob();
            if (blob.size > 0 && blob.size <= 12_000_000) {
              const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(blob);
              });
              return { dataUrl, rect, alt };
            }
          }
        } catch {
          // Cross-origin non-CORS CDN: fall back to viewport crop via rect
        }

        return { rect, alt };
      },
    });
    return results[0]?.result ?? null;
  } catch {
    return null;
  }
}

/**
 * Injects a temporary, self-cleaning one-shot image picker overlay ONLY when the user
 * clicks "Pick image on page (Splicy)". Zero persistent content scripts.
 */
async function launchOneShotPagePicker(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const EXISTING_ID = '__splicy_picker_root__';
      document.getElementById(EXISTING_ID)?.remove();

      const root = document.createElement('div');
      root.id = EXISTING_ID;
      root.style.cssText =
        'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;pointer-events:none;';

      const box = document.createElement('div');
      box.style.cssText =
        'position:fixed;border:2px solid #4f46e5;background:rgba(79,70,229,0.12);border-radius:8px;pointer-events:none;transition:all 60ms ease;display:none;box-shadow:0 0 0 2px rgba(255,255,255,0.85);';

      const banner = document.createElement('div');
      banner.textContent = 'Splicy: Click any image on this page to add · Esc to cancel';
      banner.style.cssText =
        'position:fixed;top:14px;left:50%;transform:translateX(-50%);background:rgba(255,255,255,0.96);color:#0f172a;border:1px solid rgba(79,70,229,0.28);padding:8px 16px;border-radius:999px;font:600 12px/1.2 -apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 10px 28px rgba(15,23,42,0.16);pointer-events:none;backdrop-filter:blur(8px);';

      root.appendChild(box);
      root.appendChild(banner);
      document.documentElement.appendChild(root);

      let activeTarget: HTMLElement | null = null;

      const findVisualTarget = (x: number, y: number): HTMLElement | null => {
        const stack = document.elementsFromPoint(x, y);
        for (const el of stack) {
          if (!(el instanceof HTMLElement)) continue;
          if (el === root || root.contains(el)) continue;
          const tag = el.tagName;
          if (tag === 'IMG' || tag === 'CANVAS' || tag === 'VIDEO') return el;
          const bg = getComputedStyle(el).backgroundImage;
          if (bg && bg !== 'none' && bg.includes('url(')) {
            const r = el.getBoundingClientRect();
            if (r.width >= 48 && r.height >= 48) return el;
          }
        }
        return null;
      };

      const cleanup = () => {
        window.removeEventListener('mousemove', onMove, true);
        window.removeEventListener('click', onClick, true);
        window.removeEventListener('keydown', onKeyDown, true);
        root.remove();
      };

      const onMove = (ev: MouseEvent) => {
        const target = findVisualTarget(ev.clientX, ev.clientY);
        activeTarget = target;
        if (!target) {
          box.style.display = 'none';
          return;
        }
        const r = target.getBoundingClientRect();
        box.style.display = 'block';
        box.style.left = `${Math.max(0, r.left)}px`;
        box.style.top = `${Math.max(0, r.top)}px`;
        box.style.width = `${Math.max(0, Math.min(window.innerWidth, r.right) - Math.max(0, r.left))}px`;
        box.style.height = `${Math.max(0, Math.min(window.innerHeight, r.bottom) - Math.max(0, r.top))}px`;
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          cleanup();
        }
      };

      const onClick = (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        const target = activeTarget ?? findVisualTarget(ev.clientX, ev.clientY);
        cleanup();
        if (!target) return;

        const r = target.getBoundingClientRect();
        const x = Math.max(0, r.left);
        const y = Math.max(0, r.top);
        const width = Math.min(window.innerWidth, r.right) - x;
        const height = Math.min(window.innerHeight, r.bottom) - y;
        if (width < 16 || height < 16) return;

        const srcUrl =
          target instanceof HTMLImageElement ? target.currentSrc || target.src : undefined;
        const label =
          target instanceof HTMLImageElement && target.alt.trim() ? target.alt.trim() : undefined;

        // Wait one frame so overlay disappears completely before captureVisibleTab fires
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            try {
              void Promise.resolve(
                chrome.runtime.sendMessage({
                  type: 'PICKER_CAPTURE_RECT',
                  rect: { x, y, width, height, dpr: window.devicePixelRatio || 1 },
                  srcUrl,
                  label,
                }),
              ).catch(() => {});
            } catch {
              // ignore
            }
          });
        });
      };

      window.addEventListener('mousemove', onMove, true);
      window.addEventListener('click', onClick, true);
      window.addEventListener('keydown', onKeyDown, true);
    },
  });
}

async function captureImageFromContextClick(
  srcUrl: string,
  tab: chrome.tabs.Tab | undefined,
  options?: { label?: string; fromDrop?: boolean },
): Promise<{ ok: true; item: MediaTrayItem } | { ok: false; error: string }> {
  const label = options?.label || srcUrl;

  // 1) Fast full-res fetch (works on CORS-enabled CDNs and data: URLs)
  const directBlob = await tryDirectFetch(srcUrl);
  if (directBlob) {
    const item = await storeCapturedBlob(directBlob, 'context_fetch', label);
    return { ok: true, item };
  }

  // 2) Active-tab probe (same-origin full-res fetch + visible rect)
  if (tab?.id !== undefined) {
    const probed = await probeImageInActiveTab(tab.id, srcUrl);
    if (probed?.dataUrl) {
      const res = await fetch(probed.dataUrl);
      const blob = await res.blob();
      const item = await storeCapturedBlob(blob, 'page_fetch', probed.alt || label);
      return { ok: true, item };
    }

    // 3) Zero-warning viewport element crop via activeTab captureVisibleTab
    if (probed?.rect) {
      const settings = await loadSettings();
      const normOpts = resolveImageNormalizeOptions(settings.storage);
      const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      const cropped = await cropDataUrlToBlob(shot, probed.rect, normOpts);
      const item = await storeCapturedBlob(cropped.blob, 'viewport_crop', probed.alt || label);
      return { ok: true, item };
    }
  }

  const error = options?.fromDrop
    ? 'Site blocked direct drag (hotlink/CORS) — right-click image → Add to Splicy, or Copy & Paste.'
    : 'Could not read that image directly (cross-origin or scrolled off-screen). Right-click → Copy image, then press Cmd/Ctrl+V in Splicy.';

  if (!options?.fromDrop) {
    broadcastMessage({
      type: 'CAPTURE_ERROR',
      message: error,
    });
  }
  return { ok: false, error };
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  // Open Side Panel / Firefox Sidebar synchronously inside the user gesture before any await
  openSidebarInUserGesture(tab?.windowId);

  if (info.menuItemId === MENU_ADD_IMAGE && info.srcUrl) {
    void captureImageFromContextClick(info.srcUrl, tab).catch((err) => {
      broadcastMessage({
        type: 'CAPTURE_ERROR',
        message: err instanceof Error ? err.message : 'Failed to capture image.',
      });
    });
    return;
  }

  if (info.menuItemId === MENU_PICK_ON_PAGE && tab?.id !== undefined) {
    void launchOneShotPagePicker(tab.id).catch(() => {
      broadcastMessage({
        type: 'CAPTURE_ERROR',
        message: 'Page picker is unavailable on browser internal pages. Upload or paste an image in Splicy instead.',
      });
    });
  }
});

chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
  const msg = rawMessage as SplicyRuntimeMessage | null;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'PICKER_CAPTURE_RECT') {
    const tab = sender.tab;
    void (async () => {
      try {
        if (msg.srcUrl) {
          const direct = await tryDirectFetch(msg.srcUrl);
          if (direct) {
            await storeCapturedBlob(direct, 'context_fetch', msg.label || msg.srcUrl);
            return;
          }
        }
        const settings = await loadSettings();
        const normOpts = resolveImageNormalizeOptions(settings.storage);
        const shot = await chrome.tabs.captureVisibleTab(tab?.windowId, { format: 'png' });
        const cropped = await cropDataUrlToBlob(shot, msg.rect, normOpts);
        await storeCapturedBlob(cropped.blob, 'viewport_crop', msg.label || msg.srcUrl || 'Picked');
      } catch (err) {
        broadcastMessage({
          type: 'CAPTURE_ERROR',
          message: err instanceof Error ? err.message : 'Failed to capture picked region.',
        });
      }
    })();
    return;
  }

  if (msg.type === 'CAPTURE_DROPPED_URL' && msg.srcUrl) {
    void (async () => {
      try {
        const tabs = await chrome.tabs
          .query({ active: true, lastFocusedWindow: true })
          .catch(() => []);
        const result = await captureImageFromContextClick(msg.srcUrl, tabs[0], {
          label: msg.label,
          fromDrop: true,
        });
        if (result.ok) {
          sendResponse({
            ok: true,
            addedId: result.item.id,
            toast: `Added ${result.item.label} (${result.item.width}×${result.item.height})`,
          });
        } else {
          sendResponse({
            ok: false,
            error: result.error,
          });
        }
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to capture dropped image.',
        });
      }
    })();
    return true;
  }

  if (msg.type === 'ACTIVE_JOBS_COUNT') {
    const text = msg.count > 0 ? String(msg.count) : '';
    void Promise.resolve(chrome.action.setBadgeText({ text })).catch(() => {});
    if (msg.count > 0) {
      void Promise.resolve(chrome.action.setBadgeBackgroundColor({ color: '#6366f1' })).catch(() => {});
    }
    return;
  }

  if (msg.type === 'AGENT_BRIDGE_GET_STATUS') {
    sendResponse({ state: agentBridge.getState() });
    return;
  }

  if (msg.type === 'AGENT_BRIDGE_RECONNECT') {
    void syncAgentBridgeFromSettings().then(() => {
      agentBridge.forceReconnect();
      sendResponse({ state: agentBridge.getState() });
    });
    return true;
  }
});
