/* eslint-disable no-sparse-arrays */
/* eslint-disable react-hooks/exhaustive-deps */
// eslint-disable-next-line object-curly-newline
import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { wsService, MessageEvent } from '@/services/websocket-service';
import {
  WebSocketContext, HistoryInfo, defaultWsUrl, defaultBaseUrl,
} from '@/context/websocket-context';
import { ModelInfo, useLive2DConfig } from '@/context/live2d-config-context';
import { useSubtitle } from '@/context/subtitle-context';
import { audioTaskQueue } from '@/utils/task-queue';
import { useAudioTask } from '@/hooks/utils/use-audio-task';
import { useBgUrl } from '@/context/bgurl-context';
import { useConfig } from '@/context/character-config-context';
import { useChatHistory } from '@/context/chat-history-context';
import { toaster } from '@/components/ui/toaster';
import { useVAD } from '@/context/vad-context';
import { AiState, useAiState } from "@/context/ai-state-context";
import { useLocalStorage } from '@/hooks/utils/use-local-storage';
import { useGroup } from '@/context/group-context';
import { useInterrupt } from '@/hooks/utils/use-interrupt';
import { useBrowser } from '@/context/browser-context';
import { requestOpenSettings } from '@/utils/open-settings-event';
import { geminiCheckCopy } from '@/utils/settings-api-state';
import { isDiaryMissingNotice, memoryNoticeDate } from '@/utils/memory-notice';
import {
  ERROR_TOAST_DURATION,
  ERROR_TOAST_META,
  classifyBackendErrorCategory,
  formatBackendError,
  formatGroupError,
} from '@/utils/friendly-error';

function WebSocketHandler({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const [wsState, setWsState] = useState<string>('CLOSED');
  const [wsUrl, setWsUrl] = useLocalStorage<string>('wsUrl', defaultWsUrl);
  const [baseUrl, setBaseUrl] = useLocalStorage<string>('baseUrl', defaultBaseUrl);
  const { aiState, setAiState, backendSynthComplete, setBackendSynthComplete } = useAiState();
  const { setModelInfo } = useLive2DConfig();
  const { setSubtitleText, appendSubtitleText, beginSubtitleTurn } = useSubtitle();
  const { clearResponse, setForceNewMessage, appendHumanMessage, appendOrUpdateToolCallMessage } = useChatHistory();
  const { addAudioTask } = useAudioTask();
  const bgUrlContext = useBgUrl();
  const { confUid, setConfName, setConfUid, setConfigFiles } = useConfig();
  const [pendingModelInfo, setPendingModelInfo] = useState<ModelInfo | undefined>(undefined);
  const { setSelfUid, setGroupMembers, setIsOwner } = useGroup();
  const {
    startMic,
    stopMic,
    autoStartMicOnConvEnd,
    handleManualTranscription,
  } = useVAD();
  const autoStartMicOnConvEndRef = useRef(autoStartMicOnConvEnd);
  const { interrupt } = useInterrupt();
  const { setBrowserViewData } = useBrowser();

  useEffect(() => {
    autoStartMicOnConvEndRef.current = autoStartMicOnConvEnd;
  }, [autoStartMicOnConvEnd]);

  useEffect(() => {
    if (pendingModelInfo && confUid) {
      setModelInfo(pendingModelInfo);
      setPendingModelInfo(undefined);
    }
  }, [pendingModelInfo, setModelInfo, confUid]);

  const {
    setCurrentHistoryUid, setMessages, setHistoryList,
  } = useChatHistory();

  const handleControlMessage = useCallback((controlText: string) => {
    switch (controlText) {
      case 'start-mic':
        console.log('Starting microphone...');
        startMic();
        break;
      case 'stop-mic':
        console.log('Stopping microphone...');
        stopMic();
        break;
      case 'conversation-chain-start':
        beginSubtitleTurn();
        setAiState('thinking-speaking');
        audioTaskQueue.clearQueue();
        clearResponse();
        break;
      case 'conversation-chain-end':
        audioTaskQueue.addTask(() => new Promise<void>((resolve) => {
          setAiState((currentState: AiState) => {
            if (currentState === 'thinking-speaking') {
              // Auto start mic if enabled
              if (autoStartMicOnConvEndRef.current) {
                startMic();
              }
              return 'idle';
            }
            return currentState;
          });
          resolve();
        }));
        break;
      default:
        console.warn('Unknown control command:', controlText);
    }
  }, [setAiState, clearResponse, setForceNewMessage, startMic, stopMic, beginSubtitleTurn]);

  const handleWebSocketMessage = useCallback((message: MessageEvent) => {
    if (!message.type.startsWith('settings-')) console.log('Received message from server:', message);
    switch (message.type) {
      case 'control':
        if (message.text) {
          handleControlMessage(message.text);
        }
        break;
      case 'set-model-and-conf':
        setAiState('loading');
        if (message.conf_name) {
          setConfName(message.conf_name);
        }
        if (message.conf_uid) {
          setConfUid(message.conf_uid);
          console.log('confUid', message.conf_uid);
        }
        if (message.client_uid) {
          setSelfUid(message.client_uid);
        }
        setPendingModelInfo(message.model_info);
        // setModelInfo(message.model_info);
        // We don't know when the confRef in live2d-config-context will be updated, so we set a delay here for convenience
        if (message.model_info && !message.model_info.url.startsWith("http")) {
          const modelUrl = baseUrl + message.model_info.url;
          // eslint-disable-next-line no-param-reassign
          message.model_info.url = modelUrl;
        }

        setAiState('idle');
        break;
      case 'full-text':
        if (message.text) {
          if (message.text === 'Thinking...' || message.text === 'Connection established') {
            setSubtitleText(t(message.text === 'Thinking...' ? 'interfaceControls.thinking' : 'interfaceControls.connected'), 'system');
          } else {
            appendSubtitleText(message.text);
          }
        }
        break;
      case 'config-files':
        if (message.configs) {
          setConfigFiles(message.configs);
        }
        break;
      case 'config-switched':
        setAiState('idle');
        setSubtitleText(t('notification.characterLoaded'), 'system');

        toaster.create({
          title: t('notification.characterSwitched'),
          type: 'success',
          duration: 2000,
        });

        // setModelInfo(undefined);

        wsService.sendMessage({ type: 'fetch-history-list' });
        wsService.sendMessage({ type: 'create-new-history' });
        break;
      case 'background-files':
        if (message.files) {
          bgUrlContext?.setBackgroundFiles(message.files);
        }
        break;
      case 'audio':
        if (aiState === 'interrupted' || aiState === 'listening') {
          console.log('Audio playback intercepted. Sentence:', message.display_text?.text);
        } else {
          console.log("actions", message.actions);
          addAudioTask({
            audioBase64: message.audio || '',
            volumes: message.volumes || [],
            sliceLength: message.slice_length || 0,
            displayText: message.display_text || null,
            expressions: message.actions?.expressions || null,
            forwarded: message.forwarded || false,
          });
        }
        break;
      case 'history-data':
        if (message.messages) {
          setMessages(message.messages);
        }
        toaster.create({
          title: t('notification.historyLoaded'),
          type: 'success',
          duration: 2000,
        });
        break;
      case 'new-history-created':
        setAiState('idle');
        setSubtitleText(t('notification.newConversation'), 'system');
        // No need to open mic here
        if (message.history_uid) {
          setCurrentHistoryUid(message.history_uid);
          setMessages([]);
          const newHistory: HistoryInfo = {
            uid: message.history_uid,
            latest_message: null,
            timestamp: new Date().toISOString(),
          };
          setHistoryList((prev: HistoryInfo[]) => [newHistory, ...prev]);
          toaster.create({
            title: t('notification.newChatHistory'),
            type: 'success',
            duration: 2000,
          });
        }
        break;
      case 'history-deleted':
        toaster.create({
          title: message.success
            ? t('notification.historyDeleteSuccess')
            : t('notification.historyDeleteFail'),
          type: message.success ? 'success' : 'error',
          duration: message.success ? 2000 : ERROR_TOAST_DURATION,
          ...(message.success ? {} : { meta: ERROR_TOAST_META }),
        });
        break;
      case 'history-list':
        if (message.histories) {
          setHistoryList(message.histories);
          if (message.histories.length > 0) {
            setCurrentHistoryUid(message.histories[0].uid);
          }
        }
        break;
      case 'user-input-transcription':
        console.log('user-input-transcription: ', message.text);
        if (message.text) {
          appendHumanMessage(message.text, message.attachments);
        }
        break;
      case 'manual-audio-transcription':
        if (message.segment_id) {
          handleManualTranscription(message.segment_id, message.text || '');
        }
        break;
      case 'error':
        console.error(
          `Backend error [${classifyBackendErrorCategory(message.message, message.request)}]`,
        );
        toaster.create({
          title: formatBackendError(message.message, t, message.request),
          type: 'error',
          duration: ERROR_TOAST_DURATION,
          meta: ERROR_TOAST_META,
        });
        if (message.request === 'switch-config') {
          // The switch cleared the figure and set "loading": put both back from the
          // character still running, and let the picker show that one again.
          wsService.sendMessage({ type: 'request-init-config' });
          window.dispatchEvent(new CustomEvent('rinne:config-switch-failed'));
        }
        break;
      // 陪听: only a Live2D portrait sways to a song; this one stays as she is.
      case 'listen-together-sway':
        break;
      case 'watch-together-notice': {
        if (message.phase !== 'start' && message.phase !== 'watching') break;
        const copy = geminiCheckCopy(message.status);
        toaster.create({
          title: t(`settings.models.geminiCheck.${message.phase}`),
          description: t(copy.key, { code: copy.code }),
          type: 'error',
          duration: 12000,
          meta: { petClickable: true, closable: true },
        });
        break;
      }
      case 'memory-notification': {
        if (isDiaryMissingNotice(message)) {
          // Stays on the home screen until it is closed: Rinne has no memory of that day.
          const date = memoryNoticeDate(message.memory_day);
          toaster.create({
            id: `diary-missing-${typeof message.memory_day === 'string' ? message.memory_day : 'unknown'}`,
            title: date ? t('notification.diaryMissing', { date: t('notification.diaryMissingDate', date) }) : message.message,
            // The backend says in plain words why it failed and what to do.
            description: message.reason === 'missing_deepseek_key'
              ? t('notification.diaryMissingDeepSeekKey')
              : message.description || t('notification.diaryMissingDetail'),
            type: 'error',
            duration: Infinity,
            meta: { source: 'daily-child-events', petClickable: true, closable: true, diaryMissing: true },
          });
          break;
        }
        const isError = message.level === 'error';
        // "去看看" opens the memory page of that day; keep the reminder long enough to click.
        const canOpen = message.action === 'open-memory';
        const memoryDay = typeof message.memory_day === 'string' ? message.memory_day : undefined;
        toaster.create({
          id: `daily-child-event-${isError ? 'error' : 'success'}`,
          title: message.message,
          description: message.description,
          type: isError ? 'error' : 'success',
          duration: canOpen ? 20000 : isError ? 5000 : 3000,
          meta: { source: 'daily-child-events', petClickable: canOpen },
          ...(canOpen ? {
            action: {
              label: t('settings.memory.toastAction'),
              onClick: () => requestOpenSettings({ page: 'memory', day: memoryDay }),
            },
          } : {}),
        });
        break;
      }
      case 'group-update':
        console.log('Received group-update:', message.members);
        if (message.members) {
          setGroupMembers(message.members);
        }
        if (message.is_owner !== undefined) {
          setIsOwner(message.is_owner);
        }
        break;
      case 'group-operation-result':
        if (!message.success) {
          console.error('Group operation failed');
        }
        toaster.create({
          title: message.success
            ? message.message
            : formatGroupError(message.message, t),
          type: message.success ? 'success' : 'error',
          duration: message.success ? 2000 : ERROR_TOAST_DURATION,
          ...(message.success ? {} : { meta: ERROR_TOAST_META }),
        });
        break;
      case 'backend-synth-complete':
        setBackendSynthComplete(true);
        break;
      case 'rinne-outfit-catalog':
      case 'usage-today':
      case 'settings-snapshot':
      case 'settings-test-result':
      case 'settings-saved':
      case 'settings-error':
      case 'settings-memory-snapshot':
      case 'settings-memory-applied':
      case 'settings-library-snapshot':
      case 'settings-library-applied':
      case 'rinne-outfit-switch-result':
        // The outfit provider owns the transactional renderer refresh.
        break;
      case 'conversation-chain-end':
        if (!audioTaskQueue.hasTask()) {
          setAiState((currentState: AiState) => {
            if (currentState === 'thinking-speaking') {
              return 'idle';
            }
            return currentState;
          });
        }
        break;
      case 'force-new-message':
        setForceNewMessage(true);
        break;
      case 'interrupt-signal':
        // Handle forwarded interrupt
        interrupt(false); // do not send interrupt signal to server
        break;
      case 'tool_call_status':
        if (message.tool_id && message.tool_name && message.status) {
          // If there's browser view data included, store it in the browser context
          if (message.browser_view) {
            console.log('Browser view data received:', message.browser_view);
            setBrowserViewData(message.browser_view);
          }

          appendOrUpdateToolCallMessage({
            id: message.tool_id,
            type: 'tool_call_status',
            role: 'ai',
            tool_id: message.tool_id,
            tool_name: message.tool_name,
            name: message.name,
            status: message.status as ('running' | 'completed' | 'error'),
            content: message.content || '',
            timestamp: message.timestamp || new Date().toISOString(),
          });
        } else {
          console.warn('Received incomplete tool_call_status message:', message);
        }
        break;
      default:
        console.warn('Unknown message type:', message.type);
    }
  }, [aiState, addAudioTask, appendHumanMessage, appendSubtitleText, baseUrl, bgUrlContext, setAiState, setConfName, setConfUid, setConfigFiles, setCurrentHistoryUid, setHistoryList, setMessages, setModelInfo, setSubtitleText, startMic, stopMic, setSelfUid, setGroupMembers, setIsOwner, backendSynthComplete, setBackendSynthComplete, clearResponse, handleControlMessage, handleManualTranscription, appendOrUpdateToolCallMessage, interrupt, setBrowserViewData, t]);

  useEffect(() => {
    wsService.connect(wsUrl);
  }, [wsUrl]);

  useEffect(() => {
    const stateSubscription = wsService.onStateChange(setWsState);
    const messageSubscription = wsService.onMessage(handleWebSocketMessage);
    return () => {
      stateSubscription.unsubscribe();
      messageSubscription.unsubscribe();
    };
  }, [wsUrl, handleWebSocketMessage]);

  const webSocketContextValue = useMemo(() => ({
    sendMessage: wsService.sendMessage.bind(wsService),
    wsState,
    reconnect: () => wsService.connect(wsUrl),
    wsUrl,
    setWsUrl,
    baseUrl,
    setBaseUrl,
  }), [wsState, wsUrl, baseUrl]);

  return (
    <WebSocketContext.Provider value={webSocketContextValue}>
      {children}
    </WebSocketContext.Provider>
  );
}

export default WebSocketHandler;
