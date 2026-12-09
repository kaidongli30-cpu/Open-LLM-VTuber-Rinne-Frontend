import { normalizeSettingsSnapshot, officialRouteOptions, requestSettings, type SettingsSnapshot, type SettingsTransport } from './settings-api-state';

export interface RouteMenuItem { value: string; label: string; checked: boolean }
export interface RouteMenuBridge {
  onContextMenuRequested(callback: () => void): () => void;
  showContextMenuWithRoutes(items: RouteMenuItem[]): void;
  onRouteSelected(callback: (route: string) => void): () => void;
  showRouteSwitchError(): void;
}

/** Short-lived reads and route-only saves over the existing settings socket. */
export class RouteMenuController {
  private snapshot: SettingsSnapshot | null = null;
  private sequence = 0;
  private saving = false;
  private stopped = false;
  private pending = new Set<() => void>();
  private unsubscribe: (() => void)[] = [];
  constructor(private transport: SettingsTransport, private bridge: RouteMenuBridge,
    private translate: (key: string) => string) {}

  start() {
    this.unsubscribe = [this.bridge.onContextMenuRequested(() => { void this.open(); }),
      this.bridge.onRouteSelected((route) => { void this.select(route); })];
  }

  private request(message: object, reply: string, timeout: number): Promise<any> {
    if (this.stopped || this.transport.getCurrentState() !== 'OPEN') return Promise.resolve(null);
    return new Promise((resolve) => {
      let done = false;
      const finish = (result: any) => {
        if (done) return;
        done = true; this.pending.delete(cancel); resolve(result?.type === reply ? result : null);
      };
      let cancel = () => {};
      cancel = requestSettings(this.transport, message, reply, timeout, finish);
      if (!done) this.pending.add(cancel);
    });
  }

  async open() {
    const sequence = ++this.sequence;
    this.snapshot = null;
    const raw = this.saving ? null : await this.request({ type: 'settings-read' }, 'settings-snapshot', 1500);
    if (this.stopped || sequence !== this.sequence) return;
    this.snapshot = raw ? normalizeSettingsSnapshot(raw) : null;
    const items = officialRouteOptions(this.snapshot).map(({ value, labelKey, checked }) => (
      { value, label: this.translate(labelKey), checked }));
    this.bridge.showContextMenuWithRoutes(items);
  }

  async select(route: string) {
    if (this.stopped || this.saving) return;
    const snapshot = this.snapshot;
    if (!snapshot || !officialRouteOptions(snapshot).some((item) => item.value === route)) return;
    if (route === snapshot.route) return;
    this.saving = true;
    this.snapshot = null;
    const result = await this.request({ type: 'settings-save', revision: snapshot.revision, changes: { route } }, 'settings-saved', 10000);
    this.saving = false;
    if (!result && !this.stopped) this.bridge.showRouteSwitchError();
  }

  dispose() {
    this.stopped = true; this.sequence += 1; this.snapshot = null;
    this.unsubscribe.forEach((unsubscribe) => unsubscribe());
    this.pending.forEach((cancel) => cancel()); this.unsubscribe = [];
  }
}
