import type { RouteMenuBridge, RouteMenuItem } from './route-menu';

/** ``listening`` comes along when the backend can also listen to music. */
export interface WatchMenuState { enabled: boolean; watching: boolean; listening?: boolean }
export interface WatchMenuItem extends WatchMenuState { label: string }
export interface WatchMenuTransport {
  getCurrentState(): string;
  sendMessage(message: any): boolean | void;
  onMessage(callback: (message: any) => void): { unsubscribe(): void };
  onStateChange(callback: (state: string) => void): { unsubscribe(): void };
}
export interface WatchMenuBridge extends RouteMenuBridge {
  showContextMenuWithRoutes(items: RouteMenuItem[], watch?: WatchMenuItem | null): void;
  onWatchSelected?(callback: (watching: boolean) => void): () => void;
  showWatchSwitchError?(): void;
  onListenSelected?(callback: (listening: boolean) => void): () => void;
  showListenSwitchError?(): void;
}

interface WatchRequest {
  accept(state: WatchMenuState): boolean;
  finish(state: WatchMenuState | null): void;
}

const READ_TIMEOUT_MS = 800;
const SET_TIMEOUT_MS = 12000;

/** The right-click "陪看" tick over the pet's own socket (MON-98).
 * It stays off the settings queue: a backend without the watch mode never
 * answers, and an unanswered request must not hold the settings requests.
 */
export class WatchMenuController {
  private pending: WatchRequest | null = null;
  private reading: Promise<WatchMenuState | null> | null = null;
  private shown: WatchMenuState | null = null;
  private unanswered = false;
  private sequence = 0;
  private stopped = false;
  private selecting = false;
  private subscriptions: { unsubscribe(): void }[] = [];
  private unsubscribe: (() => void)[] = [];
  constructor(private transport: WatchMenuTransport, private bridge: WatchMenuBridge,
    private label: () => string) {}

  start() {
    if (!this.bridge.onWatchSelected) return;
    this.subscriptions = [
      this.transport.onMessage((message) => this.receive(message)),
      this.transport.onStateChange((state) => {
        if (state === 'OPEN') return;
        this.unanswered = false; this.finish(null);
      }),
    ];
    this.unsubscribe = [this.bridge.onWatchSelected((watching) => { void this.select(watching); })];
    // No answer to wait for: the next menu shows the tick as it is.
    // Report only when the message is known not to have been sent.
    const stop = this.bridge.onListenSelected?.((listening) => {
      if (this.stopped) return;
      let sent: boolean | void = false;
      try {
        if (this.transport.getCurrentState() === 'OPEN') sent = this.transport.sendMessage({ type: 'listen-together-set', listening });
      } catch { sent = false; }
      if (sent === false) this.bridge.showListenSwitchError?.();
    });
    if (stop) this.unsubscribe.push(stop);
  }

  /** The bridge for the route controller: its menu waits for the tick. */
  routeBridge(): RouteMenuBridge {
    return {
      onContextMenuRequested: (callback) => this.bridge.onContextMenuRequested(() => {
        this.sequence += 1; this.shown = null; this.reading = this.read(); callback();
      }),
      showContextMenuWithRoutes: (items) => {
        const reading = this.reading, sequence = this.sequence;
        if (!reading) { this.bridge.showContextMenuWithRoutes(items); return; }
        void reading.then((state) => {
          if (this.stopped || sequence !== this.sequence) return;
          this.shown = state;
          this.bridge.showContextMenuWithRoutes(items, state && { ...state, label: this.label() });
        });
      },
      onRouteSelected: (callback) => this.bridge.onRouteSelected(callback),
      showRouteSwitchError: () => this.bridge.showRouteSwitchError(),
    };
  }

  private read() {
    if (this.stopped || this.selecting || this.unanswered || !this.subscriptions.length
      || this.transport.getCurrentState() !== 'OPEN') return null;
    return this.request({ type: 'watch-together-read', notice_v2: true }, READ_TIMEOUT_MS, () => true,
      () => { this.unanswered = true; });
  }

  private async select(watching: boolean) {
    const shown = this.shown;
    if (this.stopped || !shown?.enabled || shown.watching === watching) return;
    this.shown = null;
    this.selecting = true;
    try {
      const state = this.transport.getCurrentState() !== 'OPEN' ? null : await this.request(
        { type: 'watch-together-set', watching, notice_v2: true }, SET_TIMEOUT_MS, (reply) => reply.watching === watching);
      if (!state && !this.stopped) this.bridge.showWatchSwitchError?.();
    } finally {
      this.selecting = false;
    }
  }

  private request(message: object, timeout: number, accept: WatchRequest['accept'], timedOut?: () => void) {
    this.finish(null);
    return new Promise<WatchMenuState | null>((resolve) => {
      const job: WatchRequest = { accept, finish: (state) => { clearTimeout(timer); resolve(state); } };
      const timer = setTimeout(() => {
        if (this.pending !== job) return;
        timedOut?.(); this.pending = null; job.finish(null);
      }, timeout);
      this.pending = job;
      try { this.transport.sendMessage(message); } catch { this.finish(null); }
    });
  }

  private receive(message: any) {
    if (message?.type === 'watch-together-error') { this.unanswered = false; this.finish(null); return; }
    if (message?.type === 'watch-together-notice' && message.phase === 'start') {
      this.unanswered = false;
      this.finish({ enabled: true, watching: false });
      return;
    }
    if (message?.type !== 'watch-together-state') return;
    // A late answer still proves the backend knows the watch mode.
    this.unanswered = false;
    const valid = typeof message.enabled === 'boolean' && typeof message.watching === 'boolean';
    this.finish(valid ? {
      enabled: message.enabled, watching: message.watching,
      ...(typeof message.listening === 'boolean' ? { listening: message.listening } : {}),
    } : null, valid);
  }

  private finish(state: WatchMenuState | null, answered = false) {
    const job = this.pending;
    if (!job || (answered && state && !job.accept(state))) return;
    this.pending = null; job.finish(state);
  }

  dispose() {
    this.stopped = true; this.sequence += 1; this.shown = null; this.reading = null;
    this.subscriptions.forEach((subscription) => subscription.unsubscribe());
    this.unsubscribe.forEach((unsubscribe) => unsubscribe());
    this.subscriptions = []; this.unsubscribe = [];
    this.finish(null);
  }
}
