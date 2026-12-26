/* eslint-disable no-shadow */
// import { StrictMode } from 'react';
import { Box, Flex } from "@chakra-ui/react";
import { Provider } from "./components/ui/provider";
import { useState, useEffect, useRef, useCallback } from "react";
import Sidebar from "./components/sidebar/sidebar";
import Footer from "./components/footer/footer";
import AIStateIndicator from "./components/footer/ai-state-indicator";
import { StageControls } from "./components/canvas/stage-controls";
import { AiStateProvider } from "./context/ai-state-context";
import { Live2DConfigProvider } from "./context/live2d-config-context";
import { SubtitleProvider } from "./context/subtitle-context";
import { BgUrlProvider } from "./context/bgurl-context";
import { layoutStyles } from "./layout";
import WebSocketHandler from "./services/websocket-handler";
import { CameraProvider } from "./context/camera-context";
import { ChatHistoryProvider } from "./context/chat-history-context";
import { CharacterConfigProvider } from "./context/character-config-context";
import { Toaster } from "./components/ui/toaster";
import { VADProvider } from "./context/vad-context";
import { CharacterRenderer } from "./components/canvas/character-renderer";
import TitleBar from "./components/electron/title-bar";
import { InputSubtitle } from "./components/electron/input-subtitle";
import { ProactiveSpeakProvider } from "./context/proactive-speak-context";
import { ScreenCaptureProvider } from "./context/screen-capture-context";
import { GroupProvider } from "./context/group-context";
import { BrowserProvider } from "./context/browser-context";
// eslint-disable-next-line import/no-extraneous-dependencies, import/newline-after-import
import "@chatscope/chat-ui-kit-styles/dist/default/styles.min.css";
import Background from "./components/canvas/background";
import WebSocketStatus from "./components/canvas/ws-status";
import Subtitle from "./components/canvas/subtitle";
import { ModeProvider, useMode } from "./context/mode-context";
import { AttachmentProvider } from "./context/attachment-context";
import { RinneOutfitProvider } from "./context/rinne-outfit-context";
import { UsageTodayProvider } from "./context/usage-today-context";
import { UsageTodayButton } from "./components/usage/usage-today-button";
import { ConnectedSettingsWindow as SettingsWindow, type SettingsOpenRequest } from "./components/settings-window/connected-settings-window";
import { OPEN_SETTINGS_EVENT, readOpenSettingsDetail, requestOpenSettings } from "./utils/open-settings-event";

import { useRouteMenu } from './hooks/electron/use-route-menu';
import { useWatchSpeechStart } from './hooks/electron/use-watch-speech-start';
import { RestartButton } from './components/canvas/restart-button';
import { watchRestartNeeded } from './utils/rinne-restart';
import { wsService } from './services/websocket-service';
import { FirstRunWindow } from './components/first-run/first-run-window';
import { SmartAppControlNotice } from './components/electron/smart-app-control-notice';
import { WhatsNewPopup } from './components/electron/whats-new-popup';

function AppContent(): JSX.Element {
  useRouteMenu();
  useWatchSpeechStart();
  // Whether saved settings still wait for 「重启凛祢」 (MON-135).
  useEffect(() => watchRestartNeeded(wsService), []);
  const [showSidebar, setShowSidebar] = useState(true);
  const [isFooterCollapsed, setIsFooterCollapsed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsRequest, setSettingsRequest] = useState<SettingsOpenRequest | null>(null);
  const closeSettings = useCallback(() => { setSettingsOpen(false); setSettingsRequest(null); }, []);
  const { mode, setMode } = useMode();
  // The memory reminder's "去看看" opens settings on the memory page; the
  // desktop pet first turns back into the window.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const setModeRef = useRef(setMode);
  setModeRef.current = setMode;
  useEffect(() => {
    const open = (event: Event) => {
      const detail = readOpenSettingsDetail(event);
      if (!detail) return;
      if (modeRef.current !== "window") setModeRef.current("window");
      setSettingsRequest((previous) => ({ page: detail.page, day: detail.day, nonce: (previous?.nonce ?? 0) + 1 }));
      setSettingsOpen(true);
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    const unsubscribe = window.api?.onSupportDeveloper?.(() => requestOpenSettings({ page: 'support' }));
    return () => {
      window.removeEventListener(OPEN_SETTINGS_EVENT, open);
      unsubscribe?.();
    };
  }, []);
  const footerRef = useRef<HTMLDivElement>(null);
  const [footerHeight, setFooterHeight] = useState(88);
  useEffect(() => {
    const element = footerRef.current;
    if (mode !== "window" || !element) return undefined;
    const measure = () => setFooterHeight(Math.ceil(element.getBoundingClientRect().height));
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [mode]);
  const isElectron = window.api !== undefined;
  const live2dContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleResize = () => {
      const vh = window.innerHeight * 0.01;
      document.documentElement.style.setProperty("--vh", `${vh}px`);
    };
    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

    
  document.documentElement.style.overflow = 'hidden';
  document.body.style.overflow = 'hidden';
  document.documentElement.style.height = '100%';
  document.body.style.height = '100%';
  document.documentElement.style.position = 'fixed';
  document.body.style.position = 'fixed';
  document.documentElement.style.width = '100%';
  document.body.style.width = '100%';

  // Define base style properties shared across modes/breakpoints
  const live2dBaseStyle = {
    position: "absolute" as const,
    overflow: "hidden",
    transition: "all 0.3s ease-in-out", // Optional transition
    pointerEvents: "auto" as const,
  };

  // Define styles specifically for the "window" mode, using responsive syntax
  const getResponsiveLive2DWindowStyle = (sidebarVisible: boolean) => ({
    ...live2dBaseStyle,
    top: isElectron ? "30px" : "0px",
    height: `calc(100% - ${isElectron ? "30px" : "0px"})`,
    zIndex: 5, // Ensure it's layered correctly below UI but above background
    left: {
      base: "0px", // Column layout (base): Start from left edge
      md: sidebarVisible ? "440px" : "24px", // Row layout (md+): Offset by sidebar width
    },
    width: {
      base: "100%", // Column layout (base): Full width
      md: `calc(100% - ${sidebarVisible ? "440px" : "24px"})`, // Row layout (md+): Adjust width based on sidebar
    },
  });

  // Define styles specifically for the "pet" mode
  const live2dPetStyle = {
    ...live2dBaseStyle,
    top: 0, // Override position for pet mode
    left: 0,
    width: "100vw", // Full viewport
    height: "100vh",
    zIndex: 15, // Higher zIndex for pet mode overlay
  };

  return (
    <>
      <Box
        ref={live2dContainerRef}
        // Apply styles conditionally based on mode
        // Use the function to get dynamic responsive styles for window mode
        {...(mode === "window"
          ? getResponsiveLive2DWindowStyle(showSidebar)
          : live2dPetStyle)}
      >
        <CharacterRenderer />
      </Box>

      {/* Conditional Rendering of Window UI */}
      {mode === "window" && (
        <>
          {isElectron && <TitleBar />}
          {/* Apply styles by spreading */}
          <Flex {...layoutStyles.appContainer}>
            <Box
              {...layoutStyles.sidebar}
              {...(!showSidebar && { width: "24px" })}
            >
              <Sidebar
                isCollapsed={!showSidebar}
                onToggle={() => setShowSidebar(!showSidebar)}
                onSettingsOpen={() => setSettingsOpen(true)}
              />
            </Box>
            <Box {...layoutStyles.mainContent}>
              <Background />
              <Flex position="absolute" top="20px" left="20px" zIndex={10} align="center" gap="2">
                <WebSocketStatus />
                <RestartButton />
                <AIStateIndicator />
                <UsageTodayButton />
              </Flex>
              {isElectron && <SmartAppControlNotice />}
              <StageControls />
              <Box
                position="absolute"
                bottom={isFooterCollapsed ? "39px" : `${footerHeight + 15}px`}
                left="0"
                zIndex={10}
                width="100%"
              >
                <Subtitle />
              </Box>
              <Box
                ref={footerRef}
                data-window-footer="true"
                {...layoutStyles.footer}
                zIndex={10}
                {...(isFooterCollapsed && layoutStyles.collapsedFooter)}
              >
                <Footer
                  isCollapsed={isFooterCollapsed}
                  onToggle={() => setIsFooterCollapsed(!isFooterCollapsed)}
                />
              </Box>
            </Box>
          </Flex>
        </>
      )}

      {/* Conditional Rendering of Pet Mode UI */}
      {mode === "pet" && <InputSubtitle />}
      {mode === "window" && <WhatsNewPopup blocked={settingsOpen} />}
      {mode === "window" && settingsOpen && <SettingsWindow onClose={closeSettings} request={settingsRequest} />}
    </>
  );
}

function App(): JSX.Element {
  return (
    <Provider>
      {window.api?.rinneFirstRun?.initialMode ? (
        <FirstRunWindow api={window.api.rinneFirstRun} />
      ) : (
        <ModeProvider>
          <AppWithGlobalStyles />
        </ModeProvider>
      )}
    </Provider>
  );
}

// New component to access mode for global styles
function AppWithGlobalStyles(): JSX.Element {
  return (
    <>
      <CameraProvider>
        <ScreenCaptureProvider>
          <AttachmentProvider>
            <CharacterConfigProvider>
              <ChatHistoryProvider>
                <AiStateProvider>
                  <ProactiveSpeakProvider>
                    <Live2DConfigProvider>
                      <SubtitleProvider>
                        <VADProvider>
                          <BgUrlProvider>
                            <GroupProvider>
                              <BrowserProvider>
                                <WebSocketHandler>
                                  <RinneOutfitProvider>
                                    <UsageTodayProvider>
                                    <Toaster />
                                    <AppContent />
                                    </UsageTodayProvider>
                                  </RinneOutfitProvider>
                                </WebSocketHandler>
                              </BrowserProvider>
                            </GroupProvider>
                          </BgUrlProvider>
                        </VADProvider>
                      </SubtitleProvider>
                    </Live2DConfigProvider>
                  </ProactiveSpeakProvider>
                </AiStateProvider>
              </ChatHistoryProvider>
            </CharacterConfigProvider>
          </AttachmentProvider>
        </ScreenCaptureProvider>
      </CameraProvider>
    </>
  );
}

export default App;
