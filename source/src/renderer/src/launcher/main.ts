/**
 * The small window the desktop client shows while it starts Rinne: she is
 * waking up, yesterday's diary is waiting to be checked, or she could not
 * start and why. Plain DOM, so it opens fast and does not load the main app.
 */
import 'lxgw-wenkai-screen-webfont/lxgwwenkaiscreen.css';
import '../english-quotes.css';
import './launcher.css';
import enTranslation from '../locales/en/translation.json';
import zhTranslation from '../locales/zh/translation.json';
import jaTranslation from '../locales/ja/translation.json';
import { pickUiLanguage, UI_LANGUAGE_LOCALES, type UiLanguage } from '../../../shared/ui-language';

type Params = Record<string, string | number>;
type Dict = { [key: string]: unknown };

/** After this long on one step, say that it is slow but still running. */
const SLOW_STAGE_MS = 90_000;

function readStoredLanguage(): string {
  try {
    return window.localStorage.getItem('i18nextLng') ?? '';
  } catch {
    return '';
  }
}

function desktopInitialLanguage(): string {
  try {
    return window.api?.uiLanguage?.initial ?? '';
  } catch {
    return '';
  }
}

// Same choice as the main window: the saved language first, then the one picked before or in the installer,
// then the system's.
const language: UiLanguage = pickUiLanguage([readStoredLanguage(), desktopInitialLanguage(), navigator.language]);
const strings: Dict = { zh: zhTranslation, en: enTranslation, ja: jaTranslation }[language];
const fallbackStrings: Dict = enTranslation;

function lookup(dict: Dict, key: string): string | undefined {
  let node: unknown = dict;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Dict)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

function has(key: string): boolean {
  return lookup(strings, `launcher.${key}`) !== undefined
    || lookup(fallbackStrings, `launcher.${key}`) !== undefined;
}

function t(key: string, params: Params = {}): string {
  const text = lookup(strings, `launcher.${key}`) ?? lookup(fallbackStrings, `launcher.${key}`) ?? key;
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, name: string) => (
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : ''
  ));
}

function formatDay(day: string | null | undefined): string {
  const match = day ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null;
  if (!match) return day ?? '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat(UI_LANGUAGE_LOCALES[language], {
    month: 'long', day: 'numeric', timeZone: 'UTC',
  }).format(date);
}

interface ElementOptions {
  className?: string;
  text?: string;
  attrs?: Record<string, string>;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, options: ElementOptions = {}, children: Node[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  for (const [name, value] of Object.entries(options.attrs ?? {})) node.setAttribute(name, value);
  for (const child of children) node.appendChild(child);
  return node;
}

function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
  const node = el('button', { className, text, attrs: { type: 'button' } });
  node.addEventListener('click', onClick);
  return node;
}

function iconButton(className: string, label: string, svg: string, onClick: () => void): HTMLButtonElement {
  const node = el('button', { className, attrs: { type: 'button', 'aria-label': label, title: label } });
  node.innerHTML = svg;
  node.addEventListener('click', onClick);
  return node;
}

const ICON_MINIMIZE = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">'
  + '<path d="M1 6h10" stroke="currentColor" stroke-width="1.2" fill="none"/></svg>';
const ICON_CLOSE = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">'
  + '<path d="M1.5 1.5l9 9M10.5 1.5l-9 9" stroke="currentColor" stroke-width="1.2" fill="none"/></svg>';

const launcherApi = window.api?.rinneLauncher;

let state: RinneLauncherState | null = null;
let shownView: HTMLElement | null = null;
let diaryRevision = -1;
/** What the diary file holds now, as far as this window knows. */
let savedText = '';
let busy: 'save' | 'confirm' | null = null;
let notice: { kind: 'info' | 'error'; text: string } | null = null;
let retrying = false;

// ------------------------------------------------------------------ waking

const wakingTitle = el('h1', { className: 'title' });
const stageText = el('p', { className: 'stage', attrs: { role: 'status', 'aria-live': 'polite' } });
const voiceDot = el('span', { className: 'dot' });
const voiceStatus = el('span', { className: 'service-status' });
const backendDot = el('span', { className: 'dot' });
const backendStatus = el('span', { className: 'service-status' });
const voiceItem = el('li', {}, [voiceDot, el('span', { text: t('voice') }), voiceStatus]);
const backendItem = el('li', {}, [backendDot, el('span', { text: t('backend') }), backendStatus]);
const slowNote = el('p', { className: 'slow' }, [
  el('span', { text: t('slow') }),
  button('link', t('openLogs'), () => { void launcherApi?.openLogs(); }),
]);
slowNote.hidden = true;
const wakingView = el('section', { className: 'view view-waking' }, [
  el('div', { className: 'breath', attrs: { 'aria-hidden': 'true' } }),
  wakingTitle,
  stageText,
  el('ul', { className: 'services' }, [voiceItem, backendItem]),
  slowNote,
]);

// ------------------------------------------------------------------- diary

const diaryDay = el('span', { className: 'diary-day' });
const diaryNumber = el('span', { className: 'diary-day', attrs: { 'data-diary-position': '' } });
const diaryTag = el('span', { className: 'tag', text: t('diaryBackfill') });
// DeepSeek wrote it because the chosen model could not (MON-134).
const diaryWriterTag = el('span', { className: 'tag', text: t('diaryWriterDeepseek'), attrs: { 'data-diary-writer': 'deepseek_fallback' } });
const diaryText = el('textarea', {
  className: 'diary-text', attrs: { spellcheck: 'false', 'aria-label': t('diaryTitle') },
});
const diaryStatus = el('span', { className: 'diary-status', attrs: { role: 'status', 'aria-live': 'polite' } });
const diaryCount = el('span', { className: 'diary-count' });
const saveButton = button('button secondary', t('save'), () => { void saveDiary(); });
const confirmButton = button('button primary', t('confirm'), () => { void confirmDiary(); });
const diaryView = el('section', { className: 'view view-diary' }, [
  el('div', { className: 'diary-head' }, [el('h1', { className: 'title', text: t('diaryTitle') }), diaryDay, diaryNumber, diaryTag, diaryWriterTag]),
  el('p', { className: 'hint', text: t('diaryHint') }),
  diaryText,
  el('div', { className: 'diary-foot' }, [
    diaryStatus, diaryCount, el('div', { className: 'actions' }, [saveButton, confirmButton]),
  ]),
]);

// ------------------------------------------------------------------- error

const errorReason = el('p', { className: 'error-reason', attrs: { role: 'alert' } });
const logPre = el('pre');
const logTail = el('details', { className: 'log-tail' }, [el('summary', { text: t('logTail') }), logPre]);
const retryButton = button('button primary', t('retry'), () => { void retry(); });
const errorView = el('section', { className: 'view view-error' }, [
  el('div', { className: 'error-mark', text: '!', attrs: { 'aria-hidden': 'true' } }),
  el('h1', { className: 'title', text: t('errorTitle') }),
  errorReason,
  el('p', { className: 'hint', text: t('errorHint') }),
  logTail,
  el('div', { className: 'actions' }, [
    button('button ghost', t('quit'), () => launcherApi?.quit()),
    button('button secondary', t('openLogs'), () => { void launcherApi?.openLogs(); }),
    retryButton,
  ]),
]);

// ---------------------------------------------------- close confirmation

const keepButton = button('button secondary', t('keepEditing'), () => hideDialog());
const dialogBackdrop = el('div', { className: 'dialog-backdrop' }, [
  el('div', {
    className: 'dialog',
    attrs: {
      role: 'alertdialog', 'aria-modal': 'true',
      'aria-labelledby': 'close-dialog-title', 'aria-describedby': 'close-dialog-text',
    },
  }, [
    el('h2', { text: t('closeDiaryTitle'), attrs: { id: 'close-dialog-title' } }),
    el('p', { text: t('closeDiaryText'), attrs: { id: 'close-dialog-text' } }),
    el('div', { className: 'actions' }, [
      keepButton,
      button('button primary', t('closeAnyway'), () => launcherApi?.close()),
    ]),
  ]),
]);
dialogBackdrop.hidden = true;

// ------------------------------------------------------------------ frame

const frame = el('div', { className: 'frame' }, [
  el('header', { className: 'titlebar' }, [
    el('span', { className: 'titlebar-name', text: t('appName') }),
    el('div', { className: 'titlebar-buttons' }, [
      iconButton('titlebar-button', t('minimize'), ICON_MINIMIZE, () => launcherApi?.minimize()),
      iconButton('titlebar-button close', t('close'), ICON_CLOSE, () => requestClose()),
    ]),
  ]),
  el('main', { className: 'content' }, [wakingView, diaryView, errorView]),
  dialogBackdrop,
]);
document.documentElement.lang = language;
document.title = t('appName');
document.getElementById('launcher-root')?.appendChild(frame);

// ---------------------------------------------------------------- render

function show(view: HTMLElement): void {
  for (const candidate of [wakingView, diaryView, errorView]) candidate.hidden = candidate !== view;
  if (shownView === view) return;
  shownView = view;
  if (view === diaryView) {
    diaryText.focus();
    diaryText.setSelectionRange(0, 0);
    diaryText.scrollTop = 0;
  } else if (view === errorView) {
    retryButton.focus();
  }
}

function renderSlowNote(current: RinneLauncherState): void {
  slowNote.hidden = current.phase !== 'starting' || Date.now() - current.stageSince < SLOW_STAGE_MS;
}

function renderWaking(current: RinneLauncherState): void {
  wakingTitle.textContent = t(current.phase === 'ready' ? 'readyTitle' : 'wakingTitle');
  // Starting the backend gets no line: the title and the service list below already say it.
  const stageKey = `stage.${current.stage}`;
  stageText.textContent =
    current.stage === 'backend'
      ? ''
      : has(stageKey)
        ? t(stageKey, { day: formatDay(current.stageDay) })
        : t('stage.preparing');
  voiceItem.hidden = current.voice === 'absent';
  voiceDot.dataset.status = current.voice;
  voiceStatus.textContent = t(`status.${current.voice}`);
  backendDot.dataset.status = current.backend;
  backendStatus.textContent = t(`status.${current.backend}`);
  renderSlowNote(current);
}

function isDirty(): boolean {
  return diaryText.value !== savedText;
}

function diaryErrorText(code: string | undefined): string {
  const base = (code ?? '').split(':')[0];
  const key = `diaryErrors.${base}`;
  return base && has(key) ? t(key) : t('diaryErrors.other', { code: code ?? '?' });
}

function renderDiaryStatus(): void {
  diaryText.readOnly = busy === 'confirm';
  saveButton.disabled = busy !== null;
  confirmButton.disabled = busy !== null;
  diaryCount.textContent = t('characters', { count: [...diaryText.value].length });
  let kind = '';
  let text = '';
  if (busy === 'save') {
    text = t('saving');
  } else if (busy === 'confirm') {
    text = t('confirming');
  } else if (notice?.kind === 'error') {
    kind = 'error';
    text = notice.text;
  } else if (isDirty()) {
    kind = 'dirty';
    text = t('dirty');
  } else if (notice) {
    text = notice.text;
  }
  diaryStatus.dataset.kind = kind;
  diaryStatus.textContent = text;
}

function renderDiary(current: RinneLauncherState): void {
  const { diary } = current;
  if (!diary) return;
  if (diary.revision !== diaryRevision) {
    // A new diary to check: start from what the backend sent.
    diaryRevision = diary.revision;
    diaryText.value = diary.text;
    diaryText.setSelectionRange(0, 0);
    diaryText.scrollTop = 0;
    savedText = diary.text;
    busy = null;
    notice = null;
  }
  diaryDay.textContent = t('diaryDay', { day: formatDay(diary.memoryDay) });
  // Worth saying only when there is more than one to go through.
  const { position } = diary;
  diaryNumber.hidden = !position || position.total < 2;
  diaryNumber.textContent = position ? t('diaryPosition', position) : '';
  diaryTag.hidden = diary.kind !== 'backfill';
  diaryWriterTag.hidden = diary.writer !== 'deepseek_fallback';
  renderDiaryStatus();
}

function renderError(current: RinneLauncherState): void {
  const { error } = current;
  const code = error?.code ?? 'other';
  const key = `errors.${code}`;
  const params: Params = { ...(error?.params ?? {}) };
  // The backend names a part by a short word; the sentence needs it in words.
  if (typeof params.part === 'string') params.part = t(has(`parts.${params.part}`) ? `parts.${params.part}` : 'parts.unknown');
  errorReason.textContent = has(key) ? t(key, params) : t('errors.other', { code });
  const lines = error?.logTail ?? [];
  logTail.hidden = lines.length === 0;
  logPre.textContent = lines.join('\n');
  retryButton.disabled = retrying;
  retryButton.textContent = t(retrying ? 'retrying' : 'retry');
}

function applyState(next: RinneLauncherState | null): void {
  if (!next) return;
  state = next;
  if (next.phase !== 'diary') dialogBackdrop.hidden = true;
  if (next.phase === 'diary' && next.diary) {
    renderDiary(next);
    show(diaryView);
  } else if (next.phase === 'error') {
    renderError(next);
    show(errorView);
  } else {
    renderWaking(next);
    show(wakingView);
  }
}

// ---------------------------------------------------------------- actions

async function saveDiary(): Promise<void> {
  const diary = state?.diary;
  if (!launcherApi || !diary || busy || state?.phase !== 'diary') return;
  const text = diaryText.value;
  busy = 'save';
  notice = null;
  renderDiaryStatus();
  let result: RinneLauncherDiaryResult;
  try {
    result = await launcherApi.saveDiary(diary.memoryDay, text);
  } catch {
    result = { ok: false, error: 'unknown' };
  }
  busy = null;
  if (result.ok) {
    savedText = text;
    notice = { kind: 'info', text: t(result.changed ? 'saved' : 'unchanged') };
  } else if (result.error !== 'busy') {
    notice = { kind: 'error', text: t('saveFailed', { reason: diaryErrorText(result.error) }) };
  }
  renderDiaryStatus();
}

async function confirmDiary(): Promise<void> {
  const diary = state?.diary;
  if (!launcherApi || !diary || busy || state?.phase !== 'diary') return;
  const text = diaryText.value;
  busy = 'confirm';
  notice = null;
  renderDiaryStatus();
  let result: RinneLauncherDiaryResult;
  try {
    // Unsaved changes are saved first, then the diary is approved.
    result = await launcherApi.approveDiary(diary.memoryDay, text);
  } catch {
    result = { ok: false, error: 'unknown' };
  }
  busy = null;
  if (result.ok) {
    savedText = text;
  } else if (result.error !== 'busy') {
    notice = { kind: 'error', text: t('confirmFailed', { reason: diaryErrorText(result.error) }) };
  }
  renderDiaryStatus();
}

async function retry(): Promise<void> {
  if (!launcherApi || retrying) return;
  retrying = true;
  if (state?.phase === 'error') renderError(state);
  try {
    await launcherApi.retry();
  } finally {
    retrying = false;
    if (state?.phase === 'error') renderError(state);
  }
}

function showDialog(): void {
  dialogBackdrop.hidden = false;
  keepButton.focus();
}

function hideDialog(): void {
  dialogBackdrop.hidden = true;
  if (shownView === diaryView) diaryText.focus();
}

function requestClose(): void {
  if (state?.phase === 'diary' && isDirty()) {
    showDialog();
    return;
  }
  launcherApi?.close();
}

diaryText.addEventListener('input', () => {
  notice = null;
  renderDiaryStatus();
});

document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (state?.phase === 'diary' && dialogBackdrop.hidden) void saveDiary();
    return;
  }
  if (event.key === 'Escape' && !dialogBackdrop.hidden) {
    event.preventDefault();
    hideDialog();
  }
});

window.setInterval(() => {
  if (state && shownView === wakingView) renderSlowNote(state);
}, 1000);

const startedAt = Date.now();
applyState({
  phase: 'starting',
  stage: 'preparing',
  stageDay: null,
  stageSince: startedAt,
  startedAt,
  voice: 'pending',
  backend: 'pending',
  diary: null,
  error: null,
  logsDir: null,
});
if (launcherApi) {
  launcherApi.onState((next) => applyState(next));
  void launcherApi.getState().then(applyState);
}
