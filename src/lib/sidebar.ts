export interface SidebarApiSurface {
  sidePanel?: {
    setPanelBehavior?: (options: { openPanelOnActionClick: boolean }) => Promise<void> | void;
    open?: (options: { windowId?: number; tabId?: number }) => Promise<void> | void;
  };
  sidebarAction?: {
    open?: () => Promise<void> | void;
    toggle?: () => Promise<void> | void;
  };
}

function getDefaultSidebarSurface(): SidebarApiSurface {
  const g = globalThis as unknown as {
    chrome?: {
      sidePanel?: SidebarApiSurface['sidePanel'];
      sidebarAction?: SidebarApiSurface['sidebarAction'];
    };
    browser?: {
      sidebarAction?: SidebarApiSurface['sidebarAction'];
    };
  };
  return {
    sidePanel: g.chrome?.sidePanel,
    sidebarAction: g.browser?.sidebarAction ?? g.chrome?.sidebarAction,
  };
}

/**
 * Enables opening Splicy when the toolbar icon is clicked on Chromium (`chrome.sidePanel`).
 * On Firefox, toolbar click handling is wired via `action.onClicked` -> `toggleSidebarFromActionClick`.
 */
export async function configureSidebarActionBehavior(
  surface: SidebarApiSurface = getDefaultSidebarSurface(),
): Promise<'sidePanel' | 'sidebarAction' | 'none'> {
  if (typeof surface.sidePanel?.setPanelBehavior === 'function') {
    try {
      await Promise.resolve(surface.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }));
    } catch {
      // Ignore transient startup errors
    }
    return 'sidePanel';
  }
  if (surface.sidebarAction) {
    return 'sidebarAction';
  }
  return 'none';
}

/**
 * Opens Splicy's panel/sidebar synchronously inside a user gesture (e.g. `contextMenus.onClicked`).
 * Must be invoked before any `await` so both Chrome and Firefox honor the user gesture stack.
 */
export function openSidebarInUserGesture(
  windowId?: number,
  surface: SidebarApiSurface = getDefaultSidebarSurface(),
): boolean {
  if (typeof surface.sidePanel?.open === 'function' && windowId !== undefined) {
    try {
      void Promise.resolve(surface.sidePanel.open({ windowId })).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }
  if (typeof surface.sidebarAction?.open === 'function') {
    try {
      void Promise.resolve(surface.sidebarAction.open()).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Toggles Firefox's sidebar on toolbar icon click (`action.onClicked`).
 * No-op on Chrome where `sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` handles clicks.
 */
export function toggleSidebarOnActionClick(
  surface: SidebarApiSurface = getDefaultSidebarSurface(),
): boolean {
  if (surface.sidePanel?.setPanelBehavior) {
    return false;
  }
  if (typeof surface.sidebarAction?.toggle === 'function') {
    try {
      void Promise.resolve(surface.sidebarAction.toggle()).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }
  if (typeof surface.sidebarAction?.open === 'function') {
    try {
      void Promise.resolve(surface.sidebarAction.open()).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** Detects whether Splicy is running inside Firefox (`moz-extension:`) vs Chromium (`chrome-extension:`). */
export function detectBrowserName(): 'Firefox' | 'Chrome' {
  if (typeof location !== 'undefined' && location.protocol === 'moz-extension:') {
    return 'Firefox';
  }
  if (typeof navigator !== 'undefined' && /Firefox\//i.test(navigator.userAgent)) {
    return 'Firefox';
  }
  return 'Chrome';
}
