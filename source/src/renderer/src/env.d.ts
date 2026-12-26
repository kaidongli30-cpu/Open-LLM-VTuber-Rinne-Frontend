interface Window {
  api?: {
    rinneFirstRun: import('../../shared/first-run').RinneFirstRunApi;
    getAppVersion: () => Promise<string>;
    /** Desktop only: the first window language (picked before or in the installer) and a way to report a new one. */
    uiLanguage?: { initial: string | null; set: (language: string) => void };
    onSupportDeveloper?: (callback: () => void) => () => void;
    getSmartAppControlNotice?: () => Promise<import('../../shared/smart-app-control').SmartAppControlState>;
    dismissSmartAppControlNotice?: () => void;
    getWhatsNew?: () => Promise<import('../../shared/whats-new').WhatsNew | null>;
    dismissWhatsNew?: () => void;
    setIgnoreMouseEvents: (ignore: boolean) => void;
    showContextMenu?: () => void;
    onModeChanged: (callback: (mode: string) => void) => void;
    updateComponentHover?: (componentId: string, isHovering: boolean) => void;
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
    rinneImport?: { available: () => Promise<boolean>; start: () => Promise<{ ok: boolean }> };
    rinneMove?: { available: () => Promise<boolean>; choose: () => Promise<import('../../shared/first-run').MoveChoice>; start: (to: string) => Promise<{ ok: boolean }>; last: () => Promise<string | null> };
    rinneLauncher?: RinneLauncherApi;
  };
}
