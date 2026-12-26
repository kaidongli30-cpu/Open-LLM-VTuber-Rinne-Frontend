import type { FirstRunActionResult, FirstRunState, LegacyAction, RinneFirstRunApi } from '../../../../shared/first-run';
import { MEMORY_JOBS, normalizeSettingsSnapshot, type KeyTestTarget, type SettingsError, type SettingsSnapshot } from '../../utils/settings-api-state';

export const firstRunLocked = (state: FirstRunState | null) => {
  if (!state) return true;
  // The importer can take a key before copying; the update reminder only asks a question.
  if (state.phase === 'legacy') return state.legacy?.updatePrompt === true || state.legacy?.step === 'copying';
  return state.existingConfig || state.initStarted || ['initializing', 'launching', 'ready'].includes(state.phase);
};

export const firstRunPickerLocked = (state: FirstRunState | null) => !state || state.initStarted
  || ['initializing', 'launching', 'ready'].includes(state.phase)
  // An import asked for in Settings replaces the data right where it is.
  || state.importRequested === true
  || (state.phase === 'legacy' && (state.legacy?.replacing === true || state.legacy?.updatePrompt === true || ['checking', 'copying'].includes(state.legacy?.step ?? '')));

/**
 * During an update or a move to another folder the page above the card is locked, so the card is scrolled to
 * when it appears and each time its stage changes. Null leaves the page where it is: a new installation types its key above.
 */
export const firstRunScrollKey = (state: FirstRunState | null) => {
  if (state?.move) return `move-${state.move.step}-${state.phase}`;
  return state?.updating ? state.phase : null;
};

/** A first-run settings session. Its only transport is the dedicated preload API. */
export class FirstRunSettings {
  state: FirstRunState | null = null;
  snapshot: SettingsSnapshot | null = null;
  phase: 'loading' | 'ready' = 'loading';
  error: SettingsError | null = null;
  draft: Record<string, unknown> = {};
  testResults: Partial<Record<KeyTestTarget, string>> = {};
  rendererMode = 'checking' as const;
  private pending: 'save' | 'test' | 'pick' | 'retry' | 'meet' | 'legacy' | null = null;
  private unsubscribe?: () => void;
  private generation = 0;
  private active = false;

  constructor(private bridge: RinneFirstRunApi, private changed: () => void) {}

  get saving() { return this.pending !== null; }
  get locked() { return firstRunLocked(this.state); }
  get canSave() { return !this.locked && !this.saving && typeof this.draft.deepseek_key === 'string' && Boolean(this.draft.deepseek_key.trim()); }

  start() {
    this.active = true;
    this.generation += 1;
    this.unsubscribe = this.bridge.onState((state) => this.receive(state));
    this.reload();
  }

  private receive(state: FirstRunState) {
    if (!this.active || (this.state && state.revision <= this.state.revision)) return;
    this.state = state;
    this.phase = 'ready';
    // Only summary data comes back from main; never put a key in a snapshot.
    // Tools, web search and the reminder line are shown as the settings file has them (with no file to
    // read: as a new installation starts, tools and search on). Nothing here writes them.
    this.snapshot = normalizeSettingsSnapshot({
      revision: String(state.revision), official_route_enabled: false, use_mcpp: state.shown?.useMcpp ?? true,
      values: { llm_provider: 'deepseek_llm', search_enabled: state.shown?.webSearch ?? true, cny_line: state.shown?.cnyLine ?? null },
      keys: { deepseek: state.key },
      memory_models: Object.fromEntries(MEMORY_JOBS.map((job) => [job, { source: 'deepseek', model: state.model, official: false }])),
    });
    if (this.locked) this.draft = {};
    this.changed();
  }

  reload = () => {
    const generation = this.generation;
    const revision = this.state?.revision;
    void this.bridge.getState().then((state) => {
      if (this.active && generation === this.generation) this.receive(state);
    }).catch(() => {
      if (this.active && generation === this.generation && this.state?.revision === revision) { this.error = { code: 'write_failed' }; this.changed(); }
    });
  };

  value = (name: string): unknown => Object.prototype.hasOwnProperty.call(this.draft, name)
    ? this.draft[name] : this.snapshot?.values[name];

  setField = (name: string, input: unknown) => {
    if (!this.active || this.locked || this.saving || name !== 'deepseek_key' || typeof input !== 'string') return;
    this.draft = input ? { deepseek_key: input } : {};
    this.testResults = {};
    this.error = null;
    this.changed();
  };

  private async run(action: NonNullable<FirstRunSettings['pending']>, invoke: () => Promise<FirstRunActionResult>) {
    if (!this.active || this.pending) return { ok: false };
    const generation = this.generation;
    this.pending = action;
    this.error = null;
    this.changed();
    try {
      const result = await invoke();
      if (this.active && generation === this.generation) {
        // Folder-dialog cancellation has no error. A failed location is in state.error,
        // and the older-version step shows its own problems.
        if (!result.ok && action !== 'legacy' && (action !== 'pick' || result.error)) this.error = { code: 'write_failed' };
        // meet revokes first-run IPC before main reloads the page.
        if (action !== 'meet' || !result.ok) this.reload();
      }
      return { ok: result.ok };
    } catch {
      if (this.active && generation === this.generation) this.error = { code: 'write_failed' };
      return { ok: false };
    } finally {
      if (this.active && generation === this.generation) { this.pending = null; this.changed(); }
    }
  }

  save = (): Promise<{ ok: boolean; restart_needed?: boolean }> => {
    if (!this.canSave) return Promise.resolve({ ok: false });
    let key = (this.draft.deepseek_key as string).trim();
    // Erase the form immediately. The IPC call is the only destination.
    this.draft = {};
    return this.run('save', () => {
      try { return this.bridge.saveKey(key); }
      finally { key = ''; }
    });
  };

  // 陪听 is not offered during first-run setup.
  allowListening = () => {};

  testKey = (target: KeyTestTarget) => {
    if (!this.active || this.locked || this.saving || target !== 'deepseek') return;
    let key = typeof this.draft.deepseek_key === 'string' ? this.draft.deepseek_key.trim() : '';
    if (!key && !this.state?.key.filled) return;
    const generation = this.generation;
    this.testResults = { deepseek: 'testing' };
    void this.run('test', async () => {
      try {
        let resultPromise;
        try { resultPromise = this.bridge.testKey(key); }
        finally { key = ''; }
        const result = await resultPromise;
        if (this.active && generation === this.generation && !this.locked) this.testResults = { deepseek: result.status };
      } catch {
        if (this.active && generation === this.generation && !this.locked) this.testResults = { deepseek: 'error' };
      }
      return { ok: true };
    });
  };

  pickFolder = () => firstRunPickerLocked(this.state) ? Promise.resolve({ ok: false }) : this.run('pick', () => this.bridge.pickFolder());
  retry = () => this.run('retry', () => this.bridge.retry());
  legacy = (action: LegacyAction): Promise<{ ok: boolean }> => {
    // Leaving a folder check has to get through while the check itself is still pending.
    if ((action === 'skip' || action === 'choose') && this.state?.legacy?.step === 'checking') {
      return this.active ? this.bridge.legacy(action).then(({ ok }) => ({ ok }), () => ({ ok: false })) : Promise.resolve({ ok: false });
    }
    return this.run('legacy', () => this.bridge.legacy(action));
  };
  // Only brings a window forward: nothing to wait for and nothing to report.
  showDiary = () => { if (this.active) void this.bridge.showDiary().catch(() => {}); };
  // Giving up a move, or carrying on after one that did not work out: main knows what each means.
  moveCancel = () => { if (this.active) void this.bridge.moveCancel().catch(() => {}); };
  moveContinue = () => { if (this.active) void this.bridge.moveContinue().catch(() => {}); };
  meet = () => this.state?.phase === 'ready' ? this.run('meet', () => this.bridge.meet()) : Promise.resolve({ ok: false });

  dispose() {
    this.active = false;
    this.generation += 1;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.draft = {};
    this.pending = null;
    this.testResults = {};
  }
}
