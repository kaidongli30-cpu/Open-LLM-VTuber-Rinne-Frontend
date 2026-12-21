import { app, globalShortcut, type BrowserWindow } from "electron";

const MANUAL_AUDIO_ACCELERATOR = "F8";
const MANUAL_AUDIO_RETRY_INTERVAL_MS = 5_000;
const VK_F8 = 0x77;
const MODIFIERS = [0x10, 0x11, 0x12, 0x5b, 0x5c]; // Shift, Ctrl, Alt, left/right Win

function windowsKeyState(): ((key: number) => boolean) | undefined {
  if (process.platform !== "win32") return undefined;
  try {
    // Loaded only in the main process. The high bit describes the current
    // state; the low "pressed since last read" bit is shared with other apps.
    const user32 = require("koffi").load("user32.dll");
    const read = user32.func("short __stdcall GetAsyncKeyState(int)");
    return (key) => (read(key) & 0x8000) !== 0;
  } catch {
    console.warn("Windows F8 fallback unavailable; using Electron shortcuts");
    return undefined;
  }
}

/**
 * How F8 reaches the client right now. global: Windows delivers F8 through the registered shortcut.
 * keyState: the Windows key-state check runs (it covers games that block registered shortcuts).
 */
export interface ManualAudioShortcutStatus {
  global: boolean;
  keyState: boolean;
}

export function setupManualAudioShortcut(
  window: BrowserWindow,
  onStatus?: (status: ManualAudioShortcutStatus) => void,
): () => void {
  let retryTimer: ReturnType<typeof setInterval> | null = null;
  let registrationFailureWasReported = false;
  let reportedGlobal: boolean | undefined;

  let disposed = false;
  const down = windowsKeyState();
  let held = down?.(VK_F8) ?? false;
  let releasedAt = -Infinity;

  const sendManualAudioToggle = (): void => {
    if (disposed || window.isDestroyed() || window.webContents.isDestroyed()) return;
    window.webContents.send("manual-audio-toggle");
  };

  // A global hotkey may be occupied or stop delivering while a game has
  // focus. Sample only F8 and check modifiers on its leading edge. Never
  // focus the pet, intercept keyboard input or change mouse passthrough.
  const poll = down && setInterval(() => {
    const pressed = down(VK_F8);
    if (held === pressed) return;
    if (!pressed) {
      held = false;
      releasedAt = performance.now();
      return;
    }
    if (MODIFIERS.some(down)) {
      held = true;
      return;
    }
    if (!window.isDestroyed() && !window.isFocused()) {
      held = true;
      sendManualAudioToggle();
    }
  }, 16);
  poll?.unref();

  const onShortcut = (): void => {
    if (down) {
      if (held) return;
      held = down(VK_F8);
      // A delayed Windows notification can arrive just after the poll saw
      // key-up. A fresh physical key-down always wins, even on a fast tap.
      if (!held && performance.now() - releasedAt < 80) return;
    }
    sendManualAudioToggle();
  };

  const stopRetryTimer = (): void => {
    if (!retryTimer) return;
    clearInterval(retryTimer);
    retryTimer = null;
  };

  const report = (registered: boolean): void => {
    if (reportedGlobal === registered) return;
    reportedGlobal = registered;
    try {
      onStatus?.({ global: registered, keyState: Boolean(down) });
    } catch {
      // A report is only for the log; it never stops F8.
    }
  };

  const ensureGlobalRegistration = (): boolean => {
    if (disposed) return false;

    if (globalShortcut.isRegistered(MANUAL_AUDIO_ACCELERATOR)) {
      stopRetryTimer();
      report(true);
      return true;
    }

    const registered = globalShortcut.register(
      MANUAL_AUDIO_ACCELERATOR,
      onShortcut,
    );

    report(registered);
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
    onShortcut();
  };

  app.on("activate", handleWindowFocus);
  window.on("focus", handleWindowFocus);
  window.webContents.on("before-input-event", handleForegroundInput);
  ensureGlobalRegistration();

  return () => {
    disposed = true;
    clearInterval(poll);
    stopRetryTimer();
    app.off("activate", handleWindowFocus);
    window.off("focus", handleWindowFocus);
    if (!window.webContents.isDestroyed()) {
      window.webContents.off("before-input-event", handleForegroundInput);
    }
    globalShortcut.unregister(MANUAL_AUDIO_ACCELERATOR);
  };
}
