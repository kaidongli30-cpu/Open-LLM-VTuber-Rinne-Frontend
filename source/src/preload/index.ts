/* eslint-disable @typescript-eslint/ban-ts-comment */
import electron from "electron";
const { contextBridge, ipcRenderer, desktopCapturer } = electron;
import { electronAPI } from "@electron-toolkit/preload";
import { ConfigFile } from "../main/menu-manager";
import type { FirstRunState, RinneFirstRunApi } from "../shared/first-run";
import type { SmartAppControlState } from "../shared/smart-app-control";
import type { WhatsNew } from "../shared/whats-new";

// This must be known before either exposing the API or touching backend URLs.
const firstRunInitialMode = ipcRenderer.sendSync("rinne-first-run:mode-sync") === true;
const rinneFirstRun: RinneFirstRunApi = {
  initialMode: firstRunInitialMode,
  getState: () => ipcRenderer.invoke("rinne-first-run:get-state"),
  onState: (callback) => {
    const handler = (_event: unknown, state: FirstRunState) => callback(state);
    ipcRenderer.on("rinne-first-run:state", handler);
    return () => { ipcRenderer.removeListener("rinne-first-run:state", handler); };
  },
  saveKey: (key) => ipcRenderer.invoke("rinne-first-run:save-key", key),
  testKey: (key) => ipcRenderer.invoke("rinne-first-run:test-key", key),
  pickFolder: () => ipcRenderer.invoke("rinne-first-run:pick-folder"),
  retry: () => ipcRenderer.invoke("rinne-first-run:retry"),
  legacy: (action) => ipcRenderer.invoke("rinne-first-run:legacy", action),
  showDiary: () => ipcRenderer.invoke("rinne-first-run:show-diary"),
  meet: () => ipcRenderer.invoke("rinne-first-run:meet"),
  moveCancel: () => ipcRenderer.invoke("rinne-first-run:move-cancel"),
  moveContinue: () => ipcRenderer.invoke("rinne-first-run:move-continue"),
};

declare global {
  interface Window {
    electron: typeof electronAPI;
    // @ts-ignore
    api: typeof api;
  }
}

let contextMenuRequested: (() => void) | undefined;

/**
 * The first window language when the window has none saved yet: the one picked in the app before (kept by the
 * main process) or on the installer's first page. Null leaves it to the system language.
 */
const uiLanguageInitial: string | null = (() => {
  try {
    const value = ipcRenderer.sendSync("ui-language:initial-sync");
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
})();

function settingsLanguage(): string | undefined {
  try { return localStorage.getItem('i18nextLng') ?? undefined; }
  catch { return undefined; }
}

const api = {
  onSupportDeveloper: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('support-developer', handler);
    return () => { ipcRenderer.removeListener('support-developer', handler); };
  },
  getSmartAppControlNotice: (): Promise<SmartAppControlState> => ipcRenderer.invoke('smart-app-control:startup-notice'),
  dismissSmartAppControlNotice: () => ipcRenderer.send('smart-app-control:dismiss'),
  getWhatsNew: (): Promise<WhatsNew | null> => ipcRenderer.invoke('rinne-whats-new:get'),
  dismissWhatsNew: () => ipcRenderer.send('rinne-whats-new:dismiss'),
  rinneFirstRun,
  uiLanguage: {
    initial: uiLanguageInitial,
    /** Tells the main process the language picked, for the dialogs and menus it shows itself. */
    set: (language: string) => ipcRenderer.send("ui-language:set", language),
  },
  getAppVersion: (): Promise<string> => ipcRenderer.invoke("get-app-version"),
  setIgnoreMouseEvents: (ignore: boolean) => {
    ipcRenderer.send("set-ignore-mouse-events", ignore);
  },
  toggleForceIgnoreMouse: () => {
    ipcRenderer.send("toggle-force-ignore-mouse");
  },
  onForceIgnoreMouseChanged: (callback: (isForced: boolean) => void) => {
    const handler = (_event: any, isForced: boolean) => callback(isForced);
    ipcRenderer.on("force-ignore-mouse-changed", handler);
    return () =>
      ipcRenderer.removeListener("force-ignore-mouse-changed", handler);
  },
  showContextMenu: () => {
    if (contextMenuRequested) contextMenuRequested();
    else ipcRenderer.send("show-context-menu", [], null, settingsLanguage());
  },
  onContextMenuRequested: (callback: () => void) => {
    contextMenuRequested = callback;
    return () => { if (contextMenuRequested === callback) contextMenuRequested = undefined; };
  },
  showContextMenuWithRoutes: (
    items: { value: string; label: string; checked: boolean }[],
    watch: { label: string; enabled: boolean; watching: boolean; listening?: boolean } | null = null,
  ) => {
    ipcRenderer.send("show-context-menu", items, watch, settingsLanguage());
  },
  onWatchSelected: (callback: (watching: boolean) => void) => {
    const handler = (_event: unknown, watching: boolean) => callback(watching);
    ipcRenderer.on("watch-selected", handler);
    return () => ipcRenderer.removeListener("watch-selected", handler);
  },
  showWatchSwitchError: () => ipcRenderer.send("watch-switch-error"),
  onListenSelected: (callback: (listening: boolean) => void) => {
    const handler = (_event: unknown, listening: boolean) => callback(listening);
    ipcRenderer.on("listen-selected", handler);
    return () => ipcRenderer.removeListener("listen-selected", handler);
  },
  showListenSwitchError: () => ipcRenderer.send("listen-switch-error"),
  onRouteSelected: (callback: (route: string) => void) => {
    const handler = (_event: unknown, route: string) => callback(route);
    ipcRenderer.on("route-selected", handler);
    return () => ipcRenderer.removeListener("route-selected", handler);
  },
  showRouteSwitchError: () => ipcRenderer.send("route-switch-error"),
  onModeChanged: (callback: (mode: string) => void) => {
    ipcRenderer.on("mode-changed", (_, mode) => callback(mode));
  },
  onMicToggle: (callback: () => void) => {
    const handler = (_event: any) => callback();
    ipcRenderer.on("mic-toggle", handler);
    return () => ipcRenderer.removeListener("mic-toggle", handler);
  },
  onInterrupt: (callback: () => void) => {
    const handler = (_event: any) => callback();
    ipcRenderer.on("interrupt", handler);
    return () => ipcRenderer.removeListener("interrupt", handler);
  },
  updateComponentHover: (componentId: string, isHovering: boolean) => {
    ipcRenderer.send("update-component-hover", componentId, isHovering);
  },
  onToggleInputSubtitle: (callback: () => void) => {
    const handler = (_event: any) => callback();
    ipcRenderer.on("toggle-input-subtitle", handler);
    return () => ipcRenderer.removeListener("toggle-input-subtitle", handler);
  },
  onToggleScrollToResize: (callback: () => void) => {
    const handler = (_event: any) => callback();
    ipcRenderer.on("toggle-scroll-to-resize", handler);
    return () => ipcRenderer.removeListener("toggle-scroll-to-resize", handler);
  },
  onSwitchCharacter: (callback: (filename: string) => void) => {
    const handler = (_event: any, filename: string) => callback(filename);
    ipcRenderer.on("switch-character", handler);
    return () => ipcRenderer.removeListener("switch-character", handler);
  },
  setMode: (mode: "window" | "pet") => {
    ipcRenderer.send("pre-mode-changed", mode);
  },
  getConfigFiles: () => ipcRenderer.invoke("get-config-files"),
  updateConfigFiles: (files: ConfigFile[]) => {
    ipcRenderer.send("update-config-files", files);
  },
  rinneLegacy: {
    getStatus: () => ipcRenderer.invoke("rinne-legacy:status"),
    loadCatalog: () => ipcRenderer.invoke("rinne-legacy:load-catalog"),
    loadPortrait: (portraitId: number) =>
      ipcRenderer.invoke("rinne-legacy:load-portrait", portraitId),
    loadOverlay: (overlayId: string) =>
      ipcRenderer.invoke("rinne-legacy:load-overlay", overlayId),
    loadCustomOutfit: () =>
      ipcRenderer.invoke("rinne-legacy:load-custom-outfit"),
    refresh: (emotion?: string) =>
      ipcRenderer.invoke("rinne-legacy:refresh", emotion),
  },
  rinneImport: {
    available: () => ipcRenderer.invoke("rinne-legacy-import:available"),
    start: () => ipcRenderer.invoke("rinne-legacy-import:start"),
  },
  rinneMove: {
    available: () => ipcRenderer.invoke("rinne-move:available"),
    choose: () => ipcRenderer.invoke("rinne-move:choose"),
    start: (to: string) => ipcRenderer.invoke("rinne-move:start", to),
    last: () => ipcRenderer.invoke("rinne-move:last"),
  },
  rinneLauncher: {
    getState: () => ipcRenderer.invoke("rinne-launcher:get-state"),
    onState: (callback: (state: unknown) => void) => {
      const handler = (_event: unknown, state: unknown) => callback(state);
      ipcRenderer.on("rinne-launcher:state", handler);
      return () => ipcRenderer.removeListener("rinne-launcher:state", handler);
    },
    saveDiary: (memoryDay: string, text: string) =>
      ipcRenderer.invoke("rinne-launcher:diary-save", memoryDay, text),
    approveDiary: (memoryDay: string, text: string) =>
      ipcRenderer.invoke("rinne-launcher:diary-approve", memoryDay, text),
    retry: () => ipcRenderer.invoke("rinne-launcher:retry"),
    restart: () => ipcRenderer.invoke("rinne-launcher:restart"),
    openLogs: () => ipcRenderer.invoke("rinne-launcher:open-logs"),
    info: () => ipcRenderer.invoke("rinne-launcher:info"),
    openDevConsole: () => ipcRenderer.invoke("rinne-launcher:open-dev-console"),
    close: () => ipcRenderer.send("rinne-launcher:close"),
    quit: () => ipcRenderer.send("rinne-launcher:quit"),
    minimize: () => ipcRenderer.send("rinne-launcher:minimize"),
  },
  rinneFiles: {
    open: (path: string) => ipcRenderer.invoke("rinne-files:open", path),
    thumbnail: (path: string, size: number) =>
      ipcRenderer.invoke("rinne-files:thumbnail", path, size),
  },
};

/**
 * When the client started Rinne itself, point the page at the backend it
 * started; its port can differ from the default. Without the launcher the
 * answer is empty and the saved addresses stay as they are.
 */
function applyLauncherBackendUrls(): void {
  let urls: unknown;
  try {
    urls = ipcRenderer.sendSync("rinne-launcher:backend-urls-sync");
  } catch {
    return;
  }
  if (!urls || typeof urls !== "object") return;
  const { wsUrl, baseUrl } = urls as { wsUrl?: unknown; baseUrl?: unknown };
  if (typeof wsUrl !== "string" || typeof baseUrl !== "string") return;
  try {
    for (const [key, value] of [["wsUrl", wsUrl], ["baseUrl", baseUrl]]) {
      const stored = JSON.stringify(value);
      if (window.localStorage.getItem(key) !== stored) {
        window.localStorage.setItem(key, stored);
      }
    }
  } catch {
    // Without storage the page keeps the addresses it already has.
  }
}

if (!firstRunInitialMode) applyLauncherBackendUrls();

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld("electron", {
      ...electronAPI,
      desktopCapturer: {
        getSources: (options) => desktopCapturer.getSources(options),
      },
      ipcRenderer: {
        invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
        on: (channel, func) => ipcRenderer.on(channel, func),
        once: (channel, func) => ipcRenderer.once(channel, func),
        removeListener: (channel, func) =>
          ipcRenderer.removeListener(channel, func),
        removeAllListeners: (channel) =>
          ipcRenderer.removeAllListeners(channel),
        send: (channel, ...args) => ipcRenderer.send(channel, ...args),
      },
      process: {
        platform: process.platform,
      },
    });
    contextBridge.exposeInMainWorld("api", api);
  } catch (error) {
    console.error(error);
  }
} else {
  window.electron = electronAPI;
  (window as any).api = api;
}
