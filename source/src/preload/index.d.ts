import { ElectronAPI } from "@electron-toolkit/preload";
import type { MoveChoice, RinneFirstRunApi } from "../shared/first-run";

declare global {
  interface Window {
    electron: ElectronAPI;
    api: {
      rinneFirstRun: RinneFirstRunApi;
      getAppVersion: () => Promise<string>;
      onSupportDeveloper?: (callback: () => void) => () => void;
      getSmartAppControlNotice?: () => Promise<import('../shared/smart-app-control').SmartAppControlState>;
      dismissSmartAppControlNotice?: () => void;
      getWhatsNew?: () => Promise<import('../shared/whats-new').WhatsNew | null>;
      dismissWhatsNew?: () => void;
      setIgnoreMouseEvents: (ignore: boolean) => void;
      toggleForceIgnoreMouse: () => void;
      onForceIgnoreMouseChanged: (
        callback: (isForced: boolean) => void,
      ) => void;
      onModeChanged: (callback: (mode: "pet" | "window") => void) => void;
      showContextMenu: (x: number, y: number) => void;
      onMicToggle: (callback: () => void) => void;
      onInterrupt: (callback: () => void) => void;
      updateComponentHover: (componentId: string, isHovering: boolean) => void;
      onToggleInputSubtitle: (callback: () => void) => void;
      onToggleScrollToResize: (callback: () => void) => void;
      onSwitchCharacter: (callback: (filename: string) => void) => void;
      setMode: (mode: "window" | "pet") => void;
      getConfigFiles: () => Promise<any>;
      updateConfigFiles: (files: any[]) => void;
      rinneLegacy: {
        getStatus: () => Promise<{
          available: boolean;
          reason: "ready" | "not_enabled" | "not_configured" | "invalid_bundle";
          defaultPortraitId?: number;
          outfitDisplayName?: string;
          outfitNumber?: number;
          runtimeKind?: "outfit" | "spirit";
          portraitCount?: number;
          canvasSize?: number;
          offlineAcceptance?: boolean;
          error?: string;
        }>;
        loadCatalog: () => Promise<{
          outfitManifestJson?: Uint8Array;
          firstOutfitManifestJson?: Uint8Array;
          spiritExpressionManifestJson?: Uint8Array;
        }>;
        loadPortrait: (
          portraitId: number,
        ) => Promise<Record<string, number | Uint8Array>>;
        loadOverlay: (overlayId: string) => Promise<Uint8Array>;
        loadCustomOutfit: () => Promise<unknown>;
        refresh: (emotion?: string) => Promise<{
          available: boolean;
          reason: "ready" | "not_enabled" | "not_configured" | "invalid_bundle";
          defaultPortraitId?: number;
          outfitDisplayName?: string;
          outfitNumber?: number;
          runtimeKind?: "outfit" | "spirit";
          portraitCount?: number;
          canvasSize?: number;
          offlineAcceptance?: boolean;
          error?: string;
        }>;
      };
      rinneImport: {
        available: () => Promise<boolean>;
        start: () => Promise<{ ok: boolean }>;
      };
      rinneMove: {
        available: () => Promise<boolean>;
        choose: () => Promise<MoveChoice>;
        start: (to: string) => Promise<{ ok: boolean }>;
        last: () => Promise<string | null>;
      };
      rinneLauncher: {
        getState: () => Promise<unknown>;
        onState: (callback: (state: unknown) => void) => () => void;
        saveDiary: (memoryDay: string, text: string) => Promise<{ ok: boolean; changed?: boolean; error?: string }>;
        approveDiary: (memoryDay: string, text: string) => Promise<{ ok: boolean; error?: string }>;
        retry: () => Promise<void>;
        restart: () => Promise<{ ok: boolean; error?: string }>;
        openLogs: () => Promise<boolean>;
        info: () => Promise<{ active: boolean; logsDir?: string | null; canRestart?: boolean }>;
        openDevConsole: () => Promise<{ ok: boolean; error?: string }>;
        close: () => void;
        quit: () => void;
        minimize: () => void;
      };
      rinneFiles: {
        open: (path: string) => Promise<{ ok: boolean; error?: string; shownInFolder?: boolean }>;
        thumbnail: (path: string, size: number) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
      };
    };
  }
}

interface IpcRenderer {
  on(
    channel: "mode-changed",
    func: (_event: any, mode: "pet" | "window") => void,
  ): void;
  send(channel: string, ...args: any[]): void;
}
