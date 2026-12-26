/* eslint-disable global-require */
/* eslint-disable @typescript-eslint/no-var-requires */
/* eslint-disable no-use-before-define */
import i18next from "i18next";
import { BehaviorSubject, Subject } from "rxjs";
import { ModelInfo } from "@/context/live2d-config-context";
import { HistoryInfo } from "@/context/websocket-context";
import { ConfigFile } from "@/context/character-config-context";
import { toaster } from "@/components/ui/toaster";
import {
  ERROR_TOAST_DURATION,
  ERROR_TOAST_META,
  sanitizeErrorForLog,
} from "@/utils/friendly-error";

export interface DisplayText {
  text: string;
  name: string;
  avatar: string;
}

interface BackgroundFile {
  name: string;
  url: string;
}

export interface AudioPayload {
  type: "audio";
  audio?: string;
  volumes?: number[];
  slice_length?: number;
  display_text?: DisplayText;
  actions?: Actions;
}

export interface Message {
  id: string;
  content: string;
  role: "ai" | "human";
  timestamp: string;
  name?: string;
  avatar?: string;
  attachments?: AttachmentRef[];

  // Fields for different message types (make optional)
  type?: "text" | "tool_call_status"; // Add possible types, default to 'text' if omitted
  tool_id?: string; // Specific to tool calls
  tool_name?: string; // Specific to tool calls
  status?: "running" | "completed" | "error"; // Specific to tool calls
}

export interface AttachmentRef {
  file_id: string;
  name: string;
  relative_path: string;
  kind: "document" | "image" | "video";
  mime_type: string;
  size: number;
  modified_at?: string;
}

export interface Actions {
  expressions?: string[] | number[];
  pictures?: string[];
  sounds?: string[];
}

export interface MessageEvent {
  tool_id: any;
  tool_name: any;
  name: any;
  status: any;
  content: string;
  timestamp: string;
  type: string;
  phase?: 'start' | 'watching';
  audio?: string;
  volumes?: number[];
  slice_length?: number;
  files?: BackgroundFile[];
  actions?: Actions;
  text?: string;
  model_info?: ModelInfo;
  conf_name?: string;
  conf_uid?: string;
  uids?: string[];
  messages?: Message[];
  history_uid?: string;
  success?: boolean;
  histories?: HistoryInfo[];
  configs?: ConfigFile[];
  message?: string;
  request?: string;
  description?: string;
  level?: "success" | "error";
  /** Memory reminder: "open-memory" adds a button that opens that day. */
  action?: string;
  memory_day?: string;
  /** Memory reminder kind, e.g. "diary_missing" (MON-134). */
  code?: string;
  reason?: string;
  sticky?: boolean;
  members?: string[];
  is_owner?: boolean;
  client_uid?: string;
  forwarded?: boolean;
  segment_id?: string;
  attachments?: AttachmentRef[];
  display_text?: DisplayText;
  live2d_model?: string;
  available?: boolean;
  current_profile_id?: string | null;
  profile_id?: string;
  error?: string;
  profiles?: Array<{
    ready?: boolean;
    profile_id: string;
    menu_label: string;
    group: "game" | "custom";
    asset_kind: "outfit" | "spirit" | "custom_outfit";
  }>;
  browser_view?: {
    debuggerFullscreenUrl: string;
    debuggerUrl: string;
    pages: {
      id: string;
      url: string;
      faviconUrl: string;
      title: string;
      debuggerUrl: string;
      debuggerFullscreenUrl: string;
    }[];
    wsUrl: string;
    sessionId?: string;
  };
}

class WebSocketService {
  private static instance: WebSocketService;

  private ws: WebSocket | null = null;

  private messageSubject = new Subject<MessageEvent>();

  private stateSubject = new BehaviorSubject<
    "CONNECTING" | "OPEN" | "CLOSING" | "CLOSED"
  >("CLOSED");

  private currentState: "CONNECTING" | "OPEN" | "CLOSING" | "CLOSED" = "CLOSED";

  static getInstance() {
    if (!WebSocketService.instance) {
      WebSocketService.instance = new WebSocketService();
    }
    return WebSocketService.instance;
  }

  private initializeConnection() {
    this.sendMessage({
      type: "fetch-backgrounds",
    });
    this.sendMessage({
      type: "fetch-configs",
    });
    this.sendMessage({
      type: "fetch-history-list",
    });
    this.sendMessage({
      type: "create-new-history",
    });
  }

  connect(url: string) {
    if (
      this.ws?.readyState === WebSocket.CONNECTING ||
      this.ws?.readyState === WebSocket.OPEN
    ) {
      this.disconnect();
    }

    try {
      const socket = new WebSocket(url);
      this.ws = socket;
      this.currentState = "CONNECTING";
      this.stateSubject.next("CONNECTING");

      socket.onopen = () => {
        if (this.ws !== socket) return;
        this.initializeConnection();
      };

      socket.onmessage = (event) => {
        if (this.ws !== socket) return;
        try {
          const message = JSON.parse(event.data);
          // These request replies arrive after backend session/memory setup;
          // opening the transport or receiving the initial model does not.
          if (this.currentState === "CONNECTING" && [
            "background-files", "config-files", "history-list", "new-history-created",
          ].includes(message.type)) {
            this.currentState = "OPEN";
            this.stateSubject.next("OPEN");
          }
          this.messageSubject.next(message);
        } catch (error) {
          console.error("Failed to parse WebSocket message:", sanitizeErrorForLog(error));
          toaster.create({
            title: i18next.t("error.failedParseWebSocket"),
            type: "error",
            duration: ERROR_TOAST_DURATION,
            meta: ERROR_TOAST_META,
          });
        }
      };

      socket.onclose = () => {
        if (this.ws !== socket) return;
        this.currentState = "CLOSED";
        this.stateSubject.next("CLOSED");
      };

      socket.onerror = () => {
        if (this.ws !== socket) return;
        this.currentState = "CLOSED";
        this.stateSubject.next("CLOSED");
      };
    } catch (error) {
      console.error("Failed to connect to WebSocket:", sanitizeErrorForLog(error));
      this.currentState = "CLOSED";
      this.stateSubject.next("CLOSED");
    }
  }

  sendMessage(message: object): boolean {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
      return true;
    }
    const type = "type" in message && typeof (message as { type?: unknown }).type === "string"
      ? (message as { type: string }).type : "";
    if (type.startsWith("settings-")) {
      console.warn("WebSocket is not open. Settings request was not sent.");
    } else {
      console.warn("WebSocket is not open. Unable to send message:", type || "unknown");
    }
    // The right-click 陪听 tick says so itself.
    if (type !== "listen-together-set") {
      toaster.create({
        title: i18next.t("error.websocketNotOpen"),
        type: "error",
        duration: ERROR_TOAST_DURATION,
        meta: ERROR_TOAST_META,
      });
    }
    return false;
  }

  onMessage(callback: (message: MessageEvent) => void) {
    return this.messageSubject.subscribe(callback);
  }

  onStateChange(
    callback: (state: "CONNECTING" | "OPEN" | "CLOSING" | "CLOSED") => void,
  ) {
    return this.stateSubject.subscribe(callback);
  }

  disconnect() {
    const socket = this.ws;
    this.ws = null;
    this.currentState = "CLOSED";
    this.stateSubject.next("CLOSED");
    socket?.close();
  }

  getCurrentState() {
    return this.currentState;
  }
}

export const wsService = WebSocketService.getInstance();
