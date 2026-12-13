interface Window {
  api?: {
    rinneFirstRun: import('../../shared/first-run').RinneFirstRunApi;
    getAppVersion: () => Promise<string>;
    onSupportDeveloper?: (callback: () => void) => () => void;
    getSmartAppControlNotice?: () => Promise<import('../../shared/smart-app-control').SmartAppControlState>;
    dismissSmartAppControlNotice?: () => void;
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
        runtimeKind?: "outfit" | "spirit";
        portraitCount?: number;
        canvasSize?: number;
        offlineAcceptance?: boolean;
        error?: string;
      }>;
    };
    rinneImport?: { available: () => Promise<boolean>; start: () => Promise<{ ok: boolean }> };
    rinneLauncher?: RinneLauncherApi;
  };
}
