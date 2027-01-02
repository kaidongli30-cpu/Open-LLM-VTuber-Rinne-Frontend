export interface KeySummary { filled: boolean; last4?: string }
export interface SettingsModel { id: string; efforts: string[]; always_thinking?: boolean }
/** The four memory jobs that can each use their own model (MON-134). */
export const MEMORY_JOBS = ['diary', 'layer2', 'events'] as const;
export type MemoryJob = typeof MEMORY_JOBS[number];
export type MemoryTarget = `memory_${MemoryJob}`;
export type KeyTestTarget = 'deepseek' | 'relay' | 'gemini' | 'google' | MemoryTarget;
/** Where a memory job's model comes from now: its own, DeepSeek, the original setup, or switched off. */
export interface MemoryModelState { source: 'custom' | 'deepseek' | 'default' | 'off' | 'nokey'; model: string | null; official: boolean }
export interface SettingsSnapshot {
  revision: string; pending_restart: boolean; official_route_enabled: boolean; use_mcpp: boolean; route: string;
  values: Record<string, unknown>; keys: Record<string, KeySummary>;
  /** google is absent when the backend is older than its thinking levels. */
  models: { anthropic: SettingsModel[]; openai: SettingsModel[]; google?: SettingsModel[] };
  /** null when the backend is older than the memory models. */
  memory_models: Record<MemoryJob, MemoryModelState> | null;
  /** What turning 陪听 on still needs; null where it cannot run. */
  listen: { consent_needed: boolean; gemini_ready: boolean } | null;
}
export interface SettingsError { code: string; field?: string }
/** Summarize only this job's saved source; never borrow another row's model. */
export function memoryModelSummary(snapshot: SettingsSnapshot | null, job: MemoryJob): { last4: string; model: string | null } | null {
  const state = snapshot?.memory_models?.[job];
  if (!state || state.source === 'off' || state.source === 'nokey') return null;
  const key = snapshot?.keys[state.source === 'deepseek' ? 'deepseek' : `memory_${job}`];
  return key?.filled && typeof key.last4 === 'string' && key.last4.length === 4
    ? { last4: key.last4, model: state.model } : null;
}
export function relayReadiness(value: (name: string) => unknown, hasKey: boolean) {
  let host = '', urlValid = false;
  const address = value('relay_base_url'), model = value('relay_model');
  try {
    const url = new URL(typeof address === 'string' ? address : '');
    host = url.hostname;
    urlValid = ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
      && (url.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(url.hostname));
  } catch { /* Incomplete addresses remain editable. */ }
  return { host, urlValid, ready: urlValid && typeof model === 'string' && Boolean(model.trim())
    && !/\s/.test(model) && model.length <= 200 && hasKey };
}

export function officialRouteOptions(snapshot: SettingsSnapshot | null,
  value = (name: string): unknown => snapshot?.values[name],
  relayKey = snapshot?.keys.relay?.filled === true, current = snapshot?.route,
  googleKey = snapshot?.keys.google?.filled === true) {
  if (!snapshot?.official_route_enabled) return [];
  const relay = relayReadiness(value, relayKey).ready;
  // Google needs both its key and a model name (MON-346).
  const model = value('google_model');
  const google = googleKey && typeof model === 'string' && Boolean(model.trim());
  return ['anthropic', 'openai', 'google', 'apinebula'].filter((route) => route === current
    || (route === 'apinebula' ? relay : route === 'google' ? google : snapshot.keys[route]?.filled === true))
    .map((route) => ({ value: route, labelKey: `settings.models.providers.${route === 'apinebula' ? 'relay' : route}`, checked: route === current }));
}
export const SETTINGS_FIELDS = ['llm_provider', 'search_enabled', 'cny_line', 'usd_line', 'relay_base_url', 'relay_model', 'anthropic_model', 'anthropic_thinking', 'anthropic_effort', 'openai_model', 'openai_effort', 'media_enabled', 'listen_enabled', 'own_calendar_enabled', 'gemini_base_url', 'gemini_model', 'google_model', 'google_effort', 'deepseek_key', 'relay_key', 'gemini_key', 'google_key', 'route', 'reply_language'] as const;
/** memory_<job>_base_url / _key / _model: the key is write-only, null clears it. */
export const MEMORY_FIELDS = MEMORY_JOBS.flatMap((job) => [`memory_${job}_base_url`, `memory_${job}_key`, `memory_${job}_model`]);
export const MEMORY_TARGETS = MEMORY_JOBS.map((job) => `memory_${job}` as MemoryTarget);
const memoryTextFields = MEMORY_JOBS.flatMap((job) => [`memory_${job}_base_url`, `memory_${job}_model`]);
const memoryKeyFields = new Set(MEMORY_JOBS.map((job) => `memory_${job}_key`));
const fields = new Set<string>([...SETTINGS_FIELDS, ...MEMORY_FIELDS]);
const secretFields = new Set(['deepseek_key', 'relay_key', 'gemini_key', 'google_key', ...memoryKeyFields]);
const trimmedFields = new Set([...secretFields, 'relay_base_url', 'relay_model', 'gemini_base_url', 'gemini_model', 'google_model', ...memoryTextFields]);
const errorCodes = new Set(['not_local', 'changed_on_disk', 'invalid_value', 'validation_failed', 'write_failed', 'official_route_off', 'save_timeout', 'disconnected', 'memory_incomplete', 'new_key_required', 'https_address_required', 'listen_needs_gemini', 'listen_consent_required']);
const testTargets = new Set<string>(['deepseek', 'relay', 'gemini', 'google', ...MEMORY_TARGETS]);
const testStatuses = new Set(['ok', 'invalid_key', 'unreachable', 'timeout', 'error', 'model_missing']);
const geminiStatuses = new Set([
  ...testStatuses, 'testing', 'invalid_url', 'missing_key', 'new_key_required', 'https_address_required', 'quota', 'rate_limit', 'proxy_failed',
]);

function geminiTestStatus(status: unknown) {
  return typeof status === 'string' && (geminiStatuses.has(status) || /^http_[1-5][0-9]{2}$/.test(status))
    ? status : 'error';
}

export function geminiCheckCopy(status: unknown) {
  const safe = geminiTestStatus(status);
  if (safe === 'https_address_required') return { key: 'settings.models.errors.https_address_required' };
  return safe.startsWith('http_')
    ? { key: 'settings.models.geminiCheck.http', code: safe.slice(5) }
    : { key: `settings.models.geminiCheck.${safe}` };
}

const defaults: Record<string, unknown> = { llm_provider: '', search_enabled: false, cny_line: null, usd_line: null, relay_base_url: '', relay_model: '', anthropic_model: '', anthropic_thinking: false, anthropic_effort: null, openai_model: '', openai_effort: null, media_enabled: false, listen_enabled: null, own_calendar_enabled: null, gemini_base_url: '', gemini_model: '', google_model: '', google_effort: null };
const OFFICIAL_HOSTS = new Set(['api.anthropic.com', 'api.openai.com']);

/** The same rule as the backend: an official host, or an Anthropic key. */
export function memoryOfficialHost(baseUrl: unknown) {
  try {
    return typeof baseUrl === 'string' && OFFICIAL_HOSTS.has(new URL(baseUrl.trim()).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Whether a memory job's current form points at an official API. The saved
 * key is never sent back, so a saved Anthropic key is known only from the
 * snapshot's flag while the saved address is not itself official.
 */
export function memoryOfficial(snapshot: SettingsSnapshot | null, job: MemoryJob, value: (name: string) => unknown, draft: Record<string, unknown>) {
  if (memoryOfficialHost(value(`memory_${job}_base_url`))) return true;
  const key = draft[`memory_${job}_key`];
  if (typeof key === 'string' && key) return key.startsWith('sk-ant-');
  if (key === null) return false;
  return snapshot?.memory_models?.[job]?.official === true && !memoryOfficialHost(snapshot?.values[`memory_${job}_base_url`]);
}
const effortOrder = new Map(['low', 'medium', 'high', 'xhigh', 'max'].map((effort, rank) => [effort, rank] as const));

function normalizeEfforts(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((effort: unknown): effort is string => typeof effort === 'string')
      .sort((a, b) => (effortOrder.get(a) ?? effortOrder.size) - (effortOrder.get(b) ?? effortOrder.size))
    : [];
}

export function normalizeSettingsSnapshot(raw: any): SettingsSnapshot {
  const values = { ...defaults };
  for (const key of Object.keys(defaults)) {
    const value = raw?.values?.[key];
    if (value === null || ['string', 'boolean', 'number'].includes(typeof value)) values[key] = value;
  }
  const replyLanguage = raw?.values?.reply_language;
  if (replyLanguage === 'zh' || replyLanguage === 'en' || replyLanguage === 'ja') values.reply_language = replyLanguage;
  // An absent memory address or model reads as empty, the way the form shows it.
  for (const key of memoryTextFields) values[key] = typeof raw?.values?.[key] === 'string' ? raw.values[key] : '';
  const keys: Record<string, KeySummary> = {};
  for (const name of ['deepseek', 'relay', 'gemini', 'google', 'anthropic', 'openai', ...MEMORY_TARGETS]) {
    const input = raw?.keys?.[name];
    keys[name] = { filled: input?.filled === true };
    if (!['anthropic', 'openai'].includes(name) && keys[name].filled && typeof input.last4 === 'string' && input.last4.length === 4) keys[name].last4 = input.last4;
  }
  const models = (name: string): SettingsModel[] => (Array.isArray(raw?.models?.[name]) ? raw.models[name] : [])
    .filter((m: any) => typeof m?.id === 'string').map((m: any) => ({ id: m.id, efforts: normalizeEfforts(m.efforts), always_thinking: m.always_thinking === true }));
  let memoryModels: SettingsSnapshot['memory_models'] = null;
  if (raw?.memory_models && typeof raw.memory_models === 'object') {
    memoryModels = {} as Record<MemoryJob, MemoryModelState>;
    for (const job of MEMORY_JOBS) {
      const input = raw.memory_models[job];
      memoryModels[job] = {
        source: ['custom', 'deepseek', 'default', 'off', 'nokey'].includes(input?.source) ? input.source : 'default',
        model: typeof input?.model === 'string' && input.model ? input.model : null,
        official: input?.official === true,
      };
    }
  }
  // Only Google lists 'minimal', the level below 'low'.
  const google = Array.isArray(raw?.models?.google) ? { google: models('google').map((model) => (model.efforts.includes('minimal')
    ? { ...model, efforts: ['minimal', ...model.efforts.filter((effort) => effort !== 'minimal')] } : model)) } : {};
  return { revision: typeof raw?.revision === 'string' ? raw.revision : '', pending_restart: raw?.pending_restart === true, official_route_enabled: raw?.official_route_enabled === true, use_mcpp: raw?.use_mcpp === true, route: typeof raw?.route === 'string' ? raw.route : '', values, keys, models: { anthropic: models('anthropic'), openai: models('openai'), ...google }, memory_models: memoryModels,
    listen: raw?.listen && typeof raw.listen === 'object'
      ? { consent_needed: raw.listen.consent_needed !== false, gemini_ready: raw.listen.gemini_ready === true } : null };
}

export interface SettingsTransport {
  getCurrentState(): string;
  sendMessage(message: any): void;
  onMessage(callback: (message: any) => void): { unsubscribe(): void };
  onStateChange(callback: (state: string) => void): { unsubscribe(): void };
}

interface SettingsRequest {
  message: any; reply: string; callback: (message: any) => void;
  live: boolean; timer?: ReturnType<typeof setTimeout>;
}
const requestQueues = new WeakMap<SettingsTransport, SettingsRequestQueue>();

/** The legacy protocol has no request ID, so never send overlapping requests.
 * A timed-out active request keeps its slot until its late reply or disconnect.
 */
class SettingsRequestQueue {
  private active: SettingsRequest | null = null;
  private waiting: SettingsRequest[] = [];
  private subscriptions: { unsubscribe(): void }[] = [];
  constructor(private transport: SettingsTransport) {}
  submit(message: any, reply: string, timeout: number, callback: (message: any) => void) {
    const job: SettingsRequest = { message, reply, callback, live: true };
    const cancel = () => {
      if (!job.live) return;
      job.live = false; job.message = {}; clearTimeout(job.timer);
      this.waiting = this.waiting.filter((pending) => pending !== job);
      callback(null);
    };
    job.timer = setTimeout(cancel, timeout);
    this.waiting.push(job); this.pump();
    return cancel;
  }
  private clearListeners() {
    this.subscriptions.forEach((s) => s.unsubscribe()); this.subscriptions = [];
  }
  private pump() {
    if (this.active) return;
    const job = this.waiting.shift();
    if (!job) { this.clearListeners(); return; }
    if (!job.live) { this.pump(); return; }
    this.active = job;
    if (!this.subscriptions.length) {
      this.subscriptions.push(this.transport.onMessage((message) => {
        const current = this.active;
        if (!current || (message?.type !== current.reply && message?.type !== 'settings-error')) return;
        this.active = null;
        current.message = {};
        if (current.live) { current.live = false; clearTimeout(current.timer); current.callback(message); }
        this.pump();
      }));
      this.subscriptions.push(this.transport.onStateChange((state) => {
        if (state === 'OPEN') return;
        const jobs = [...(this.active ? [this.active] : []), ...this.waiting];
        this.active = null; this.waiting = []; this.clearListeners();
        for (const pending of jobs) if (pending.live) {
          pending.live = false; pending.message = {}; clearTimeout(pending.timer); pending.callback(null);
        }
      }));
    }
    if (this.active !== job) { if (!this.active) this.clearListeners(); return; }
    if (this.transport.getCurrentState() !== 'OPEN') {
      this.active = null; job.live = false; clearTimeout(job.timer); job.callback(null); this.pump(); return;
    }
    try { this.transport.sendMessage(job.message); }
    catch { this.active = null; job.live = false; clearTimeout(job.timer); job.callback(null); this.pump(); }
  }
}

export function requestSettings(transport: SettingsTransport, message: object, reply: string,
  timeout: number, callback: (message: any) => void) {
  let queue = requestQueues.get(transport);
  if (!queue) { queue = new SettingsRequestQueue(transport); requestQueues.set(transport, queue); }
  return queue.submit(message, reply, timeout, callback);
}

export interface SettingsSaveResult { ok: boolean; restart_needed?: boolean; listen_started?: boolean }

/** A settings-window session. It never copies stored secrets into its draft. */
export class SettingsClient {
  snapshot: SettingsSnapshot | null = null;
  phase: 'loading' | 'ready' | 'legacy' | 'error' = 'loading';
  error: SettingsError | null = null;
  draft: Record<string, unknown> = {};
  saving = false;
  testResults: Partial<Record<KeyTestTarget, string>> = {};
  private readTimer?: ReturnType<typeof setTimeout>;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private keyTests = new Set<string>();
  private resolveSave?: (result: SettingsSaveResult) => void;
  /** The pop-up's yes to 陪听; it goes with the save that turns it on. */
  private listenConsent: { accepted: true; no_prompt: boolean; language: string } | null = null;
  private subscriptions: { unsubscribe(): void }[] = [];
  private requests = new Set<() => void>();
  private disposed = false;
  constructor(private transport: SettingsTransport, private changed: () => void) {}

  start() {
    this.disposed = false;
    let reloaded = false;
    this.subscriptions = [this.transport.onStateChange((s) => { if (s === 'OPEN') { reloaded = true; this.reload(); } })];
    if (!reloaded) this.reload();
  }
  private send(message: any, reply: string, timeout: number) {
    let finished = false, cancel = () => {};
    cancel = requestSettings(this.transport, message, reply, timeout, (result) => {
      finished = true; this.requests.delete(cancel);
      if (this.disposed) return;
      if (result) this.receive(result);
      else if (reply === 'settings-saved') this.failSave({ code: 'save_timeout' });
      else if (reply === 'settings-snapshot') { this.phase = 'legacy'; this.changed(); }
      else if (reply === 'settings-test-result' && this.keyTests.has(message.target)) {
        this.keyTests.delete(message.target); this.testResults = { ...this.testResults, [message.target]: 'timeout' }; this.changed();
      }
    });
    if (!finished) this.requests.add(cancel);
  }
  reload() {
    clearTimeout(this.readTimer);
    this.phase = 'loading';
    this.readTimer = setTimeout(() => { this.phase = 'legacy'; this.changed(); }, 3000);
    if (this.transport.getCurrentState() === 'OPEN') this.send({ type: 'settings-read' }, 'settings-snapshot', 3000);
    this.changed();
  }
  value(name: string) { return Object.prototype.hasOwnProperty.call(this.draft, name) ? this.draft[name] : name === 'route' ? this.snapshot?.route : this.snapshot?.values[name]; }
  setField(name: string, input: unknown) {
    if (!fields.has(name) || this.saving) return;
    if (name === 'listen_enabled' && input !== true) this.listenConsent = null;
    if (name === 'reply_language' && (this.snapshot?.values.reply_language === undefined
      || (input !== 'zh' && input !== 'en' && input !== 'ja'))) return;
    const value = trimmedFields.has(name) && typeof input === 'string' ? input.trim() : input;
    const original = name === 'route' ? this.snapshot?.route : this.snapshot?.values[name];
    this.draft = { ...this.draft };
    // A memory key can also be cleared (null), but only one that is stored.
    const clearsKey = memoryKeyFields.has(name) && value === null && this.snapshot?.keys[name.slice(0, -'_key'.length)]?.filled === true;
    if (!clearsKey && ((secretFields.has(name) && !value) || value === original)) delete this.draft[name]; else this.draft[name] = value;
    this.error = null;
    if (name.startsWith('gemini_') && !this.keyTests.has('gemini')) {
      delete this.testResults.gemini;
    }
    if (name.startsWith('google_') && !this.keyTests.has('google')) delete this.testResults.google;
    this.changed();
  }
  allowListening(noPrompt: boolean, language: string) {
    if (this.saving) return;
    const short = language.slice(0, 2);
    this.listenConsent = { accepted: true, no_prompt: noPrompt, language: ['zh', 'en', 'ja'].includes(short) ? short : '' };
    this.setField('listen_enabled', true);
  }
  testKey(target: KeyTestTarget) {
    if (!testTargets.has(target) || this.saving || this.transport.getCurrentState() !== 'OPEN' || this.phase !== 'ready' || this.keyTests.has(target)) return;
    const hasModelField = target === 'gemini' || target.startsWith('memory_');
    this.keyTests.add(target);
    this.testResults = { ...this.testResults, [target]: 'testing' };
    // An empty key uses the stored one. The URL and model can be unsaved.
    this.send({
      type: 'settings-test-key', target, key: this.draft[`${target}_key`] || '',
      ...(target === 'relay' ? { base_url: this.value('relay_base_url') } : {}),
      ...(hasModelField ? { base_url: this.value(`${target}_base_url`) ?? '', model: this.value(`${target}_model`) ?? '' } : {}),
      ...(target === 'google' ? { model: this.value('google_model') ?? '' } : {}),
    }, 'settings-test-result', 16000);
    this.changed();
  }
  save(): Promise<SettingsSaveResult> {
    if (!Object.keys(this.draft).length) return Promise.resolve({ ok: true });
    if (this.saving) return Promise.resolve({ ok: false });
    if (this.phase !== 'ready' || !this.snapshot || this.transport.getCurrentState() !== 'OPEN') {
      this.error = { code: 'disconnected' }; this.changed(); return Promise.resolve({ ok: false });
    }
    const changes = { ...this.draft };
    for (const key of ['cny_line', 'usd_line']) if (Object.prototype.hasOwnProperty.call(changes, key)) {
      changes[key] = changes[key] === '' || changes[key] === null ? null : Number(changes[key]);
      if (changes[key] !== null && !Number.isFinite(changes[key])) {
        this.error = { code: 'invalid_value', field: key }; this.changed(); return Promise.resolve({ ok: false });
      }
    }
    this.saving = true; this.error = null;
    const promise = new Promise<SettingsSaveResult>((resolve) => { this.resolveSave = resolve; });
    this.send({
      type: 'settings-save', revision: this.snapshot.revision, changes,
      ...(changes.listen_enabled === true && this.listenConsent ? { listen_consent: this.listenConsent } : {}),
    }, 'settings-saved', 10000);
    this.changed();
    return promise;
  }
  private failSave(error: SettingsError) {
    clearTimeout(this.saveTimer); this.saving = false; this.error = error;
    this.resolveSave?.({ ok: false }); this.resolveSave = undefined; this.changed();
  }
  private receive(message: any) {
    if (message?.type === 'settings-snapshot') {
      const keepDraft = this.phase === 'ready';
      clearTimeout(this.readTimer); this.snapshot = normalizeSettingsSnapshot(message); this.phase = 'ready';
      if (!keepDraft) { this.draft = {}; this.listenConsent = null; }
      this.changed();
    } else if (message?.type === 'settings-saved' && this.saving) {
      clearTimeout(this.saveTimer); this.saving = false;
      if (this.snapshot && typeof this.draft.reply_language === 'string') {
        this.snapshot = {
          ...this.snapshot,
          revision: typeof message.revision === 'string' ? message.revision : this.snapshot.revision,
          values: { ...this.snapshot.values, reply_language: this.draft.reply_language },
          pending_restart: message.restart_needed === true,
        };
      }
      this.draft = {}; this.listenConsent = null;
      this.resolveSave?.({
        ok: true, restart_needed: message.restart_needed === true,
        ...(typeof message.listen_started === 'boolean' ? { listen_started: message.listen_started } : {}),
      });
      this.resolveSave = undefined; this.changed();
    } else if (message?.type === 'settings-test-result' && testTargets.has(message.target)) {
      const target = message.target as KeyTestTarget;
      if (!this.keyTests.has(target)) return;
      this.keyTests.delete(target);
      // model_missing only exists for a memory job's or Google's test.
      const status = target === 'gemini'
        ? (message.status === 'testing' ? 'error' : geminiTestStatus(message.status))
        : (testStatuses.has(message.status) && (message.status !== 'model_missing' || target === 'google' || target.startsWith('memory_')) ? message.status : 'error');
      this.testResults = { ...this.testResults, [target]: status }; this.changed();
    } else if (message?.type === 'settings-error') {
      this.keyTests.clear();
      this.requests.forEach((cancel) => cancel()); this.requests.clear();
      this.testResults = { ...this.testResults };
      for (const target of testTargets as Set<KeyTestTarget>) {
        if (this.testResults[target] === 'testing') this.testResults[target] = 'error';
      }
      const error = { code: errorCodes.has(message.code) ? message.code : 'write_failed', ...(fields.has(message.field) ? { field: message.field } : {}) };
      clearTimeout(this.readTimer); this.failSave(error);
      if (error.code === 'changed_on_disk' || (error.code === 'write_failed' && error.field === 'route')) { this.draft = {}; this.reload(); }
      else if (!this.snapshot) { this.phase = 'error'; this.changed(); }
    }
  }
  dispose() {
    this.disposed = true; this.requests.forEach((cancel) => cancel()); this.requests.clear();
    clearTimeout(this.readTimer); clearTimeout(this.saveTimer); this.keyTests.clear();
    this.subscriptions.forEach((s) => s.unsubscribe()); this.subscriptions = [];
    this.draft = {}; this.resolveSave?.({ ok: false }); this.resolveSave = undefined;
  }
}
