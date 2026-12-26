/* eslint-disable no-shadow */
import {
  app,
  dialog,
  ipcMain,
  globalShortcut,
  desktopCapturer,
  screen,
  type BrowserWindow,
} from "electron";
import { electronApp, optimizer } from "@electron-toolkit/utils";
import { mkdirSync, rmSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { WindowManager } from "./window-manager";
import { MenuManager } from "./menu-manager";
import { registerRinneLegacyIpc } from "./rinne-legacy-loader";
import { findLaunchConfig } from "./launcher/launch-config";
import { RinneLauncher, registerLauncherIpc } from "./launcher/launcher";
import { registerClientFilesIpc } from "./client-files-ipc";
import { FirstRunController } from './first-run/controller';
import { selectEntryState } from './first-run/entry-state';
import { loadState } from './first-run/storage';
import { writeImportRequest } from './first-run/legacy';
import { asMoveError, clearMoveNote, planMove, readLastMove, writeMoveNote } from './first-run/move';
import { readTestOptions } from './first-run/test-options';
import type { MoveChoice } from '../shared/first-run';
import { installQuietWindows } from './test-quiet-windows';
import { readSmartAppControlState } from './smart-app-control';
import { createSmartAppControlStartupNotice } from './smart-app-control-startup';
import { startReleaseChecks } from "./release-update";
import { createWhatsNew, registerWhatsNewIpc } from "./whats-new";
import { currentUiLanguage, registerUiLanguageIpc } from "./ui-language";
import { uiCopy } from "./ui-copy";

installQuietWindows();

let windowManager: WindowManager;
let menuManager: MenuManager;
let launcher: RinneLauncher | null = null;
let firstRun: FirstRunController | null = null;
let primaryApplicationStarted = false;
let isQuitting = false;
let rinneLegacyIpc: ReturnType<typeof registerRinneLegacyIpc> | undefined;
let unregisterManualAudioShortcut = () => {};
let stopReleaseChecks = () => {};

/** The Microsoft C++ runtime files that come with the client; see launcher/runtime-libs.ts. */
const bundledRuntimeLibraries = (): string => (app.isPackaged
  ? join(process.resourcesPath, "vc-runtime") : join(app.getAppPath(), "resources", "vc-runtime"));

const MANUAL_AUDIO_ACCELERATOR = "F8";
const MANUAL_AUDIO_RETRY_INTERVAL_MS = 5_000;
const isolatedUserDataDir = process.env.RINNE_CLIENT_USER_DATA_DIR?.trim();
if (isolatedUserDataDir) {
  if (!isAbsolute(isolatedUserDataDir)) {
    throw new Error("RINNE_CLIENT_USER_DATA_DIR must be an absolute path");
  }
  const userDataDir = resolve(isolatedUserDataDir);
  mkdirSync(userDataDir, { recursive: true });
  app.setPath("userData", userDataDir);
}
const singleInstanceLockAcquired = app.requestSingleInstanceLock();

if (!singleInstanceLockAcquired) {
  app.quit();
}

function setupIPC(): void {
  ipcMain.handle("get-platform", () => process.platform);
  ipcMain.handle("get-app-version", () => app.getVersion());
  registerClientFilesIpc();

  ipcMain.on("set-ignore-mouse-events", (_event, ignore: boolean) => {
    const window = windowManager.getWindow();
    if (window) {
      windowManager.setIgnoreMouseEvents(ignore);
    }
  });

  ipcMain.on("get-current-mode", (event) => {
    event.returnValue = windowManager.getCurrentMode();
  });

  ipcMain.on("pre-mode-changed", (_event, newMode) => {
    if (newMode === 'window' || newMode === 'pet') {
      menuManager.setMode(newMode);
    }
  });

  ipcMain.on("window-minimize", () => {
    windowManager.getWindow()?.minimize();
  });

  ipcMain.on("window-maximize", () => {
    const window = windowManager.getWindow();
    if (window) {
      windowManager.maximizeWindow();
    }
  });

  ipcMain.on("window-close", () => {
    const window = windowManager.getWindow();
    if (window) {
      if (process.platform === "darwin") {
        window.hide();
      } else {
        window.close();
      }
    }
  });

  ipcMain.on(
    "update-component-hover",
    (_event, componentId: string, isHovering: boolean) => {
      windowManager.updateComponentHover(componentId, isHovering);
    },
  );

  ipcMain.handle("get-config-files", () => {
    const configFiles = JSON.parse(localStorage.getItem("configFiles") || "[]");
    menuManager.updateConfigFiles(configFiles);
    return configFiles;
  });

  ipcMain.on("update-config-files", (_event, files) => {
    menuManager.updateConfigFiles(files);
  });

  ipcMain.handle("get-screen-capture", async () => {
    const sources = await desktopCapturer.getSources({ types: ["screen"] });
    const source = sources[0];
    if (!source) {
      throw new Error("No desktop screen capture source is available");
    }

    const display = screen
      .getAllDisplays()
      .find((candidate) => String(candidate.id) === source.display_id);
    const fallbackDisplay = screen.getPrimaryDisplay();
    const selectedDisplay = display ?? fallbackDisplay;

    return {
      id: source.id,
      width: Math.round(selectedDisplay.size.width * selectedDisplay.scaleFactor),
      height: Math.round(
        selectedDisplay.size.height * selectedDisplay.scaleFactor,
      ),
    };
  });
}

function setupManualAudioShortcut(window: BrowserWindow): () => void {
  let retryTimer: ReturnType<typeof setInterval> | null = null;
  let registrationFailureWasReported = false;

  const sendManualAudioToggle = (): void => {
    const window = windowManager.getWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send("manual-audio-toggle");
  };

  const stopRetryTimer = (): void => {
    if (!retryTimer) return;
    clearInterval(retryTimer);
    retryTimer = null;
  };

  const ensureGlobalRegistration = (): boolean => {
    if (isQuitting) return false;

    if (globalShortcut.isRegistered(MANUAL_AUDIO_ACCELERATOR)) {
      stopRetryTimer();
      return true;
    }

    const registered = globalShortcut.register(
      MANUAL_AUDIO_ACCELERATOR,
      sendManualAudioToggle,
    );

    if (registered) {
      stopRetryTimer();
      if (registrationFailureWasReported) {
        console.info("Global F8 manual audio shortcut registered after retry");
      }
      return true;
    }

    if (!registrationFailureWasReported) {
      registrationFailureWasReported = true;
      console.warn(
        "Unable to register global F8 manual audio shortcut; retrying while Rinne is running",
      );
    }

    if (!retryTimer) {
      retryTimer = setInterval(
        ensureGlobalRegistration,
        MANUAL_AUDIO_RETRY_INTERVAL_MS,
      );
      retryTimer.unref();
    }

    return false;
  };

  const handleWindowFocus = (): void => {
    ensureGlobalRegistration();
  };

  const handleForegroundInput = (
    event: Electron.Event,
    input: Electron.Input,
  ): void => {
    const isUnmodifiedF8 =
      input.type === "keyDown" &&
      (input.key === MANUAL_AUDIO_ACCELERATOR ||
        input.code === MANUAL_AUDIO_ACCELERATOR) &&
      !input.alt &&
      !input.control &&
      !input.meta &&
      !input.shift;

    if (
      !isUnmodifiedF8 ||
      input.isAutoRepeat ||
      globalShortcut.isRegistered(MANUAL_AUDIO_ACCELERATOR)
    ) {
      return;
    }

    // This fallback is active only while the global shortcut is unavailable,
    // so one F8 press cannot arrive through both paths.
    event.preventDefault();
    sendManualAudioToggle();
  };

  app.on("activate", handleWindowFocus);
  window.on("focus", handleWindowFocus);
  window.webContents.on("before-input-event", handleForegroundInput);
  ensureGlobalRegistration();

  return () => {
    stopRetryTimer();
    app.off("activate", handleWindowFocus);
    window.off("focus", handleWindowFocus);
    if (!window.webContents.isDestroyed()) {
      window.webContents.off("before-input-event", handleForegroundInput);
    }
    globalShortcut.unregister(MANUAL_AUDIO_ACCELERATOR);
  };
}

function showExistingWindow(): void {
  // While the client is still starting Rinne (or shows why she stopped),
  // its small launcher window is the one to bring forward.
  if (launcher?.focusWindow()) return;

  const window = windowManager?.getWindow();
  if (!window || window.isDestroyed()) return;

  if (window.isMinimized()) {
    window.restore();
  }
  window.show();
  window.focus();
}

function startMainWindow(): void {
  if (primaryApplicationStarted) return;
  primaryApplicationStarted = true;
  electronApp.setAppUserModelId("com.electron");

  windowManager = new WindowManager();
  menuManager = new MenuManager((mode) => windowManager.setWindowMode(mode));
  menuManager.setFirstRun(firstRun?.active === true);

  const window = windowManager.createWindow({
    titleBarOverlay: {
      color: "#111111",
      symbolColor: "#FFFFFF",
      height: 30,
    },
  });
  menuManager.createTray();

  window.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      window.hide();
    }
    return false;
  });

  // if (process.env.NODE_ENV === "development") {
  //   globalShortcut.register("F12", () => {
  //     const window = windowManager.getWindow();
  //     if (!window) return;

  //     if (window.webContents.isDevToolsOpened()) {
  //       window.webContents.closeDevTools();
  //     } else {
  //       window.webContents.openDevTools();
  //     }
  //   });
  // }

  setupIPC();
  rinneLegacyIpc = registerRinneLegacyIpc(window.webContents);
  unregisterManualAudioShortcut = setupManualAudioShortcut(window);
  stopReleaseChecks = startReleaseChecks({
    isBusy: () => firstRun?.active === true,
    setTrayTooltip: (text) => {
      // MenuManager keeps its tray private; an update only borrows the tooltip while it downloads.
      const tray = menuManager?.["tray"];
      if (!tray || tray.isDestroyed()) return;
      if (text === null) menuManager["updateTrayMenu"]();
      else tray.setToolTip(text);
    },
  }, { uiLanguage: currentUiLanguage });

  app.on("activate", showExistingWindow);

  app.on("browser-window-created", (_, window) => {
    optimizer.watchWindowShortcuts(window);
  });

  app.on('web-contents-created', (_, contents) => {
    contents.session.setPermissionRequestHandler((webContents, permission, callback) => {
      if (permission === 'media') {
        callback(true);
      } else {
        callback(false);
      }
    });
  });
}

/** The launch file this process started with, if any. */
let startupLaunchConfig: string | null = null;

/**
 * Settings → "import from an older version" (MON-276): only for the client's
 * own installation, never for a backend started from somewhere else.
 */
function canImportOlderVersion(sender: Electron.WebContents): boolean {
  const userData = app.getPath("userData");
  const launch = join(userData, "rinne-launch.json");
  if (firstRun?.active || windowManager?.getWindow()?.webContents !== sender) return false;
  if (startupLaunchConfig && resolve(startupLaunchConfig).toLowerCase() !== resolve(launch).toLowerCase()) return false;
  return launcher?.getState().backend !== "attached" && FirstRunController.ownsLaunch(userData, launch);
}

function restartForOldVersionImport(userData: string, root: string): void {
  // The next start shows the import before anything runs from this data.
  writeImportRequest(userData, { root, movedTo: null });
  rmSync(join(userData, "rinne-launch.json"), { force: true });
  setImmediate(() => {
    app.relaunch();
    app.quit();
  });
}

function registerOldVersionImportIpc(): void {
  ipcMain.handle("rinne-legacy-import:available", (event) => canImportOlderVersion(event.sender));
  ipcMain.handle("rinne-legacy-import:start", (event) => {
    const userData = app.getPath("userData");
    const state = loadState(userData);
    if (!state || !canImportOlderVersion(event.sender)) return { ok: false };
    restartForOldVersionImport(userData, state.root);
    return { ok: true };
  });
}

/**
 * Settings → "move to another folder" (MON-283).  Choosing and checking the folder happens here, before
 * anything restarts; the copy itself runs on the next start, on the preparation page.
 */
function registerMoveLocationIpc(): void {
  const userData = (): string => app.getPath("userData");
  ipcMain.handle("rinne-move:available", (event) => canImportOlderVersion(event.sender));
  // Where the old data was left by the last move, while that folder is still there.
  ipcMain.handle("rinne-move:last", (event) => (canImportOlderVersion(event.sender) ? readLastMove(userData()) : null));
  ipcMain.handle("rinne-move:choose", async (event): Promise<MoveChoice> => {
    const state = loadState(userData());
    if (!state || !canImportOlderVersion(event.sender)) return { ok: false };
    const window = windowManager?.getWindow();
    const picked = readTestOptions(process.env).pickFolder
      ?? (await (window ? dialog.showOpenDialog(window, { properties: ["openDirectory"] }) : dialog.showOpenDialog({ properties: ["openDirectory"] }))).filePaths[0];
    if (!picked) return { ok: false, cancelled: true };
    try {
      const plan = await planMove(state.root, picked);
      return { ok: true, from: plan.from, to: plan.to, bytes: plan.bytes };
    } catch (error) {
      const failure = asMoveError(error);
      return { ok: false, reason: failure.reason, need: failure.detail.need, free: failure.detail.free };
    }
  });
  ipcMain.handle("rinne-move:start", async (event, to: unknown) => {
    const state = loadState(userData());
    if (!state || typeof to !== "string" || !canImportOlderVersion(event.sender)) return { ok: false };
    try {
      // The same checks again: the folder may have changed since it was chosen.
      const plan = await planMove(state.root, to, { exact: true });
      writeMoveNote(userData(), { from: plan.from, to: plan.to, stage: "requested", toCreated: plan.toCreated, fromOwned: false, keptAt: null });
      try { rmSync(join(userData(), "rinne-launch.json"), { force: true }); }
      catch (error) { clearMoveNote(userData()); throw error; }
      setImmediate(() => {
        app.relaunch();
        app.quit();
      });
      return { ok: true };
    } catch { return { ok: false }; }
  });
}

/**
 * With a launch file (`rinne-launch.json`) the client starts Rinne's voice and
 * backend itself and opens the main window once she is online. Without one,
 * the main window opens right away, exactly as before.
 */
async function startPrimaryApplication(): Promise<void> {
  registerLauncherIpc(() => launcher);
  registerOldVersionImportIpc();
  registerMoveLocationIpc();
  registerUiLanguageIpc();
  const userDataDir = app.getPath("userData");
  // First: what is already in userData tells an update from a new installation.
  registerWhatsNewIpc(ipcMain, createWhatsNew(userDataDir, app.getVersion()),
    (sender) => firstRun?.active !== true && windowManager?.getWindow()?.webContents === sender);
  const notice = createSmartAppControlStartupNotice(readSmartAppControlState(), userDataDir);
  ipcMain.handle('smart-app-control:startup-notice', (event) => {
    return windowManager?.getWindow()?.webContents === event.sender ? notice.state() : 0;
  });
  ipcMain.on('smart-app-control:dismiss', (event) => {
    if (windowManager?.getWindow()?.webContents !== event.sender) return;
    void notice.dismiss().catch(() => console.warn('Unable to save Smart App Control notice settings'));
  });
  ipcMain.on('rinne-first-run:mode-sync', (event) => { event.returnValue = firstRun?.active === true; });
  const configPath = findLaunchConfig({
    env: process.env,
    executablePath: process.execPath,
    userDataDir,
  });
  startupLaunchConfig = configPath;
  const owned = configPath ? FirstRunController.ownsLaunch(userDataDir, configPath) : false;
  const entry = selectEntryState({ configPath, skipFirstRun: process.env.RINNE_SKIP_FIRST_RUN,
    hasInstallState: owned || (!configPath && Boolean(loadState(userDataDir))), ownsLaunch: owned });
  let repairOwned: ((piece: string) => void) | undefined;
  if (entry.mode === 'setup' || (entry.mode === 'launcher' && entry.resumeBackground)) {
    const wake = (path: string, ready: () => void, _missing: (piece: string) => void,
      diary: (waiting: { index: number | null; total: number | null } | null) => void): void => {
      launcher = new RinneLauncher({
        devConsoleText: () => uiCopy[currentUiLanguage()].desktopConsole,
        configPath: path,
        userDataDir,
        runtimeLibraries: bundledRuntimeLibraries(),
        openMainWindow: () => { startMainWindow(); return windowManager?.getWindow() ?? null; },
        existingMainWindow: windowManager?.getWindow() ?? undefined, embeddedStartup: true,
        onState: (state) => {
          // The diary is checked in the small window; the setup page says so (MON-276).
          diary(state.phase === 'diary'
            ? { index: state.diary?.position?.index ?? null, total: state.diary?.position?.total ?? null } : null);
          if (state.phase === 'ready') ready();
        },
        onMissingPiece: (piece) => { void repair(piece); },
      });
      launcher.start();
    };
    const repair = async (piece: string): Promise<void> => {
      try {
        await launcher?.stopForRepair();
        await firstRun?.repair(piece);
        startMainWindow();
        windowManager?.setWindowMode('window');
        menuManager?.setFirstRun(true);
        windowManager?.getWindow()?.webContents.reload();
      } catch (error) { console.error('Unable to stop setup service for repair', (error as Error).name); }
    };
    repairOwned = (piece) => { void repair(piece); };
    firstRun = new FirstRunController(userDataDir, () => windowManager?.getWindow() ?? null, wake,
      () => { launcher?.releaseEmbeddedStartup(); menuManager?.setFirstRun(false); windowManager?.getWindow()?.webContents.reload(); },
      async () => {
        if (!rinneLegacyIpc) throw new Error('portrait handlers unavailable');
        await rinneLegacyIpc.refreshForFirstRun();
      },
      () => launcher?.focusWindow() ?? false,
      (root) => restartForOldVersionImport(userDataDir, root));
    if (!configPath || await firstRun.needsRepair()) {
      startMainWindow();
      void firstRun.start(Boolean(configPath));
      return;
    }
    firstRun.active = false;
    void firstRun.startBackground();
  }
  if (!configPath) {
    startMainWindow();
    return;
  }
  electronApp.setAppUserModelId("com.electron");
  launcher = new RinneLauncher({
    devConsoleText: () => uiCopy[currentUiLanguage()].desktopConsole,
    configPath,
    userDataDir,
    runtimeLibraries: bundledRuntimeLibraries(),
    onMissingPiece: repairOwned,
    onState: repairOwned ? (state) => { if (state.phase === 'ready') firstRun?.backendReady(); } : undefined,
    openMainWindow: () => {
      startMainWindow();
      return windowManager?.getWindow() ?? null;
    },
  });
  launcher.start();
}

if (singleInstanceLockAcquired) {
  app.on("second-instance", showExistingWindow);
  void app.whenReady().then(startPrimaryApplication);

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", () => {
    isQuitting = true;
    unregisterManualAudioShortcut();
    stopReleaseChecks();
    rinneLegacyIpc?.dispose();
    menuManager?.destroy();
    globalShortcut.unregisterAll();
    firstRun?.stop();
    launcher?.shutdownSync();
  });
}
