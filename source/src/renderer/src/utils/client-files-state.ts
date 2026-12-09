import { requestSettings, type SettingsTransport } from './settings-api-state';

/**
 * State for the "记忆" and "相册与文件" settings pages.
 *
 * Every change is only staged here. Saving first asks the backend to check
 * all staged changes (dry run) and only then writes them, so one bad part
 * writes nothing. Closing the window without saving drops everything.
 */

export type LibraryKind = 'image' | 'video' | 'document';
export const LIBRARY_KINDS: LibraryKind[] = ['image', 'video', 'document'];
export type MemoryPart = 'layer2' | 'events';
export type LoadProblem = 'legacy' | 'not_local' | 'disconnected' | 'timeout' | 'failed';

export interface FilesError {
  code: string; target?: string; reason?: string; line?: number; item?: number;
  count?: number; length?: number; file?: string; path?: string; name?: string;
}

export interface Layer2Line { text: string; change: 'same' | 'added' | 'removed' }
export interface Layer2Block { title: string; lines: Layer2Line[] }
export interface Layer2View {
  state: 'missing' | 'running' | 'ok'; path: string; editable: boolean; isCurrent: boolean;
  beforeDate: string | null; blocks: Layer2Block[]; overview: string | null; sha256: string | null;
  titleAliases: Record<string, string>;
}
export interface EventItem { file: string; title: string; type: string; description: string; sha256: string }
export interface EventsView { state: string; editable: boolean; dir: string; items: EventItem[]; digest: string }
/** The custom instructions file (MON-134). It is not tied to a day. */
export interface CustomRulesView {
  path: string; status: 'missing' | 'loaded' | 'empty' | 'invalid';
  text: string; sha256: string | null; maxBytes: number;
}
export interface MemorySnapshot {
  root: string; days: string[]; day: string | null;
  layer2: Layer2View | null; events: EventsView | null;
  /** Null when the backend is older than the custom instructions card. */
  customRules: CustomRulesView | null;
}

export interface LibraryFile { name: string; path: string; absPath: string; size: number; modifiedAt: string }
export interface LibraryFolder { path: string; name: string; depth: number; count: number }
export interface LibrarySnapshot {
  root: string; kind: LibraryKind; top: string; folders: LibraryFolder[];
  folder: string; folderAbsPath: string; files: LibraryFile[];
}

export interface EventDraft { title: string; type: string; description: string; deleted?: boolean }
/** A staged change to one line of the background, keyed by {@link layer2RowKey}. */
export interface Layer2RowEdit { text?: string; deleted?: boolean; restored?: boolean }
/** A line the user added. It follows the row named by `anchor` (a row key or a block end key). */
export interface Layer2NewRow { id: string; anchor: string; text: string }
export interface MemoryDraft {
  /** Edits of the lines the page shows, keyed by {@link layer2RowKey}. */
  layer2Rows?: Record<string, Layer2RowEdit>;
  /** New lines, in the order they read within each anchor. */
  layer2New?: Layer2NewRow[];
  events?: Record<string, EventDraft>;
}
/** A staged custom instructions text and the file version it was written against. */
export interface CustomRulesDraft { text: string; sha256: string | null }
export interface LibraryFileDraft { name?: string; folder?: string; deleted?: boolean }
export interface PlannedFolder { parent: string; name: string }

export interface SaveProblem { section: 'memory' | 'library'; stage: 'check' | 'apply'; day?: string }

const READ_TIMEOUT = 8000;
const CHECK_TIMEOUT = 15000;
const APPLY_TIMEOUT = 30000;
export const EVENT_TYPES = ['事件', '瞬间'];

const str = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const record = (value: unknown): Record<string, unknown> => (
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});

export function normalizeError(raw: unknown): FilesError {
  const input = record(raw);
  const error: FilesError = { code: str(input.code, 'write_failed') || 'write_failed' };
  for (const key of ['target', 'reason', 'file', 'path', 'name'] as const) {
    if (typeof input[key] === 'string') error[key] = input[key] as string;
  }
  for (const key of ['line', 'item', 'count', 'length'] as const) {
    if (typeof input[key] === 'number' && Number.isFinite(input[key])) error[key] = input[key] as number;
  }
  return error;
}

export function normalizeMemorySnapshot(raw: unknown): MemorySnapshot {
  const input = record(raw);
  const layer2Raw = input.layer2 ? record(input.layer2) : null;
  const eventsRaw = input.events ? record(input.events) : null;
  return {
    root: str(input.root),
    days: list(input.days).filter((day): day is string => typeof day === 'string'),
    day: typeof input.day === 'string' ? input.day : null,
    layer2: layer2Raw ? {
      state: (['missing', 'running', 'ok'].includes(str(layer2Raw.state)) ? layer2Raw.state : 'missing') as Layer2View['state'],
      path: str(layer2Raw.path),
      editable: layer2Raw.editable === true,
      isCurrent: layer2Raw.is_current === true,
      beforeDate: typeof layer2Raw.before_date === 'string' ? layer2Raw.before_date : null,
      blocks: list(layer2Raw.blocks).map((block) => {
        const value = record(block);
        return {
          title: str(value.title),
          lines: list(value.lines).map((line) => {
            const item = record(line);
            const change = ['same', 'added', 'removed'].includes(str(item.change)) ? item.change : 'same';
            return { text: str(item.text), change: change as Layer2Line['change'] };
          }),
        };
      }),
      overview: typeof layer2Raw.overview === 'string' ? layer2Raw.overview : null,
      sha256: typeof layer2Raw.sha256 === 'string' ? layer2Raw.sha256 : null,
      titleAliases: Object.fromEntries(Object.entries(record(layer2Raw.title_aliases))
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
    } : null,
    events: eventsRaw ? {
      state: str(eventsRaw.state, 'missing'),
      editable: eventsRaw.editable === true,
      dir: str(eventsRaw.dir),
      digest: str(eventsRaw.digest),
      items: list(eventsRaw.items).map((entry) => {
        const item = record(entry);
        return {
          file: str(item.file), title: str(item.title), type: str(item.type),
          description: str(item.description), sha256: str(item.sha256),
        };
      }).filter((item) => item.file),
    } : null,
    customRules: normalizeCustomRules(input.custom_rules),
  };
}

const CUSTOM_RULES_STATUSES = ['missing', 'loaded', 'empty', 'invalid'];
const DEFAULT_CUSTOM_RULES_BYTES = 32 * 1024;

export function normalizeCustomRules(raw: unknown): CustomRulesView | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = record(raw);
  const maxBytes = typeof input.max_bytes === 'number' && Number.isFinite(input.max_bytes) && input.max_bytes > 0
    ? input.max_bytes : DEFAULT_CUSTOM_RULES_BYTES;
  return {
    path: str(input.path),
    status: (CUSTOM_RULES_STATUSES.includes(str(input.status)) ? input.status : 'invalid') as CustomRulesView['status'],
    text: str(input.text),
    sha256: typeof input.sha256 === 'string' ? input.sha256 : null,
    maxBytes,
  };
}

export function normalizeLibrarySnapshot(raw: unknown): LibrarySnapshot {
  const input = record(raw);
  const kind = (LIBRARY_KINDS as string[]).includes(str(input.kind)) ? input.kind as LibraryKind : 'image';
  return {
    root: str(input.root), kind, top: str(input.top),
    folder: str(input.folder), folderAbsPath: str(input.folder_abs_path),
    folders: list(input.folders).map((entry) => {
      const item = record(entry);
      return {
        path: str(item.path), name: str(item.name),
        depth: typeof item.depth === 'number' ? item.depth : 0,
        count: typeof item.count === 'number' ? item.count : 0,
      };
    }).filter((folder) => folder.path),
    files: list(input.files).map((entry) => {
      const item = record(entry);
      return {
        name: str(item.name), path: str(item.path), absPath: str(item.abs_path),
        size: typeof item.size === 'number' ? item.size : 0, modifiedAt: str(item.modified_at),
      };
    }).filter((file) => file.path),
  };
}

// ------------------------------------------------------------- memory helpers

// --------------------------------------------------- background line editing
//
// The page lists the background the way the backend's diff does: blocks in
// reading order, each with its lines marked same, added or removed. The
// current text is exactly the same and added lines, in order. Edits are kept
// per shown line and applied to the original text only where something
// changed, so every untouched line is saved byte for byte.

export function layer2RowKey(block: number, row: number) {
  return `${block}:${row}`;
}

/** Anchor for lines added at the end of a block. */
export function layer2BlockEndKey(block: number) {
  return `${block}:end`;
}

/** One line of the background as it is saved: single spaces, no line breaks. */
export function cleanLayer2Line(text: string) {
  return text.split(/\s+/).filter(Boolean).join(' ');
}

interface ParsedBullet { start: number; end: number; text: string }
interface ParsedOverview { lines: string[]; headings: Map<string, number>; bullets: Map<string, ParsedBullet[]> }

/**
 * Reads the background the way the backend's display parser does (headings
 * mapped through `aliases`, repeated headings merged, continuation lines
 * joined), keeping where each line sits in the text.
 */
export function parseLayer2Overview(overview: string, aliases: Record<string, string> = {}): ParsedOverview {
  const lines = overview.replace(/\r\n/g, '\n').split('\n');
  const headings = new Map<string, number>();
  const bullets = new Map<string, ParsedBullet[]>();
  let title: string | null = null;
  lines.forEach((raw, index) => {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) return;
    if (line.startsWith('### ')) {
      const heading = line.slice(4).trim();
      title = aliases[heading] ?? heading;
      if (!headings.has(title)) headings.set(title, index);
      if (!bullets.has(title)) bullets.set(title, []);
      return;
    }
    if (title === null) {
      title = '';
      if (!bullets.has(title)) bullets.set(title, []);
    }
    const list = bullets.get(title)!;
    if (line.startsWith('- ')) {
      list.push({ start: index, end: index, text: line.slice(2).trim() });
    } else if (list.length) {
      const last = list[list.length - 1];
      last.end = Math.max(last.end, index);
      last.text += ` ${line.trim()}`;
    } else {
      list.push({ start: index, end: index, text: line.trim() });
    }
  });
  return { lines, headings, bullets };
}

/**
 * True when the shown lines line up one to one with the text, so edits can be
 * put back exactly. Anything unexpected keeps the background read-only.
 */
export function layer2LinesMatch(overview: string, blocks: Layer2Block[], aliases: Record<string, string> = {}) {
  const parsed = parseLayer2Overview(overview, aliases);
  const shown = new Set<string>();
  for (const block of blocks) {
    if (shown.has(block.title)) return false;
    shown.add(block.title);
    const current = block.lines.filter((line) => line.change !== 'removed');
    const bullets = parsed.bullets.get(block.title) ?? [];
    if (current.length !== bullets.length) return false;
    if (current.some((line, index) => line.text !== bullets[index].text)) return false;
  }
  for (const [title, list] of parsed.bullets) {
    if (list.length && !shown.has(title)) return false;
  }
  return true;
}

/** New lines grouped by their anchor, in reading order. */
export function layer2NewRowsByAnchor(rows: Layer2NewRow[]) {
  const groups = new Map<string, Layer2NewRow[]>();
  for (const row of rows) {
    const list = groups.get(row.anchor) ?? [];
    list.push(row);
    groups.set(row.anchor, list);
  }
  return groups;
}

/** Whether a shown line carries a real staged change. */
export function layer2RowChanged(line: Layer2Line, edit: Layer2RowEdit | undefined) {
  if (!edit) return false;
  if (line.change === 'removed') return edit.restored === true;
  if (edit.deleted) return true;
  return edit.text !== undefined && cleanLayer2Line(edit.text) !== cleanLayer2Line(line.text);
}

export interface Layer2DiffSpan { text: string; change: Layer2Line['change'] }
interface Layer2Fragment { text: string; punctuation: boolean }

export function layer2Fragments(text: string): Layer2Fragment[] {
  return text.split(/((?:[，。、；：！？…—～“”‘’「」『』（）《》〈〉【】〔〕［］,;:!?()[\]"']|\.(?=\s|$))+)/u)
    .map((part, index) => ({ text: part, punctuation: index % 2 === 1 }))
    .filter((part) => part.text !== '');
}

interface Layer2DiffRun extends Layer2DiffSpan { content: string }

/** Walks the longest common subsequence, keeping equal fragments first and preferring removals on ties. */
function layer2DiffRuns(oldParts: Layer2Fragment[], newParts: Layer2Fragment[]): Layer2DiffRun[] {
  const lengths = Array.from({ length: oldParts.length + 1 }, () => new Uint32Array(newParts.length + 1));
  for (let old = oldParts.length - 1; old >= 0; old -= 1) {
    for (let next = newParts.length - 1; next >= 0; next -= 1) {
      lengths[old][next] = oldParts[old].text === newParts[next].text
        ? 1 + lengths[old + 1][next + 1] : Math.max(lengths[old + 1][next], lengths[old][next + 1]);
    }
  }
  const runs: Layer2DiffRun[] = [];
  const append = (change: Layer2DiffRun['change'], text: string, punctuation: boolean) => {
    const content = punctuation ? '' : text;
    const previous = runs[runs.length - 1];
    if (previous?.change === change) {
      previous.text += text;
      previous.content += content;
    } else {
      runs.push({ change, text, content });
    }
  };
  let old = 0;
  let next = 0;
  while (old < oldParts.length || next < newParts.length) {
    const left = oldParts[old];
    const right = newParts[next];
    if (left && right && left.text === right.text) {
      append('same', left.text, left.punctuation || right.punctuation);
      old += 1;
      next += 1;
    } else if (left && lengths[old + 1][next] === lengths[old][next]) {
      append('removed', left.text, left.punctuation);
      old += 1;
    } else {
      append('added', right.text, right.punctuation);
      next += 1;
    }
  }
  return runs;
}

export function layer2ClauseDiff(oldText: string, newText: string): Layer2DiffSpan[] {
  return layer2DiffRuns(layer2Fragments(oldText), layer2Fragments(newText))
    .map(({ change, text }) => ({ change, text }));
}

function commonCharacterCount(oldText: string, newText: string) {
  const right = Array.from(newText);
  const lengths = new Uint32Array(right.length + 1);
  for (const character of oldText) {
    let diagonal = 0;
    right.forEach((other, index) => {
      const above = lengths[index + 1];
      lengths[index + 1] = character === other ? diagonal + 1 : Math.max(above, lengths[index]);
      diagonal = above;
    });
  }
  return lengths[right.length];
}

function layer2Comparison(oldParts: Layer2Fragment[], newParts: Layer2Fragment[]) {
  if (oldParts.length > 400 || newParts.length > 400) return { similarity: 0, canPair: false, spans: [] };
  const runs = layer2DiffRuns(oldParts, newParts);
  const contentLength = (parts: Layer2Fragment[]) => parts.reduce((total, part) => (
    total + (part.punctuation ? 0 : Array.from(part.text).length)
  ), 0);
  const oldLength = contentLength(oldParts);
  const newLength = contentLength(newParts);
  let unchanged = 0;
  let nearby = 0;
  runs.forEach((run, index) => {
    if (run.change === 'same') unchanged += Array.from(run.content).length;
    const next = runs[index + 1];
    if (run.change === 'removed' && next?.change === 'added') {
      nearby += commonCharacterCount(run.content, next.content);
    }
  });
  const similarity = oldLength && newLength ? 2 * (unchanged + nearby) / (oldLength + newLength) : 0;
  return {
    similarity,
    canPair: unchanged > 0 && similarity >= 0.5,
    spans: runs.map(({ change, text }) => ({ change, text })),
  };
}

export function compareLayer2Lines(oldText: string, newText: string) {
  return layer2Comparison(layer2Fragments(oldText), layer2Fragments(newText));
}

interface Layer2DisplayLine { key: string; line: Layer2Line }
export interface Layer2PairedRow extends Layer2DisplayLine {
  pair: Layer2DisplayLine & { spans: Layer2DiffSpan[] };
}
export type Layer2DisplayRow = Layer2DisplayLine & { pair?: Layer2PairedRow['pair'] };

function pairLayer2Run(removed: Layer2DisplayLine[], added: Layer2DisplayLine[]): Layer2DisplayRow[] {
  const newParts = added.map(({ line }) => layer2Fragments(line.text));
  const pairs = removed.map(({ line }) => {
    const oldParts = layer2Fragments(line.text);
    return newParts.map((parts) => layer2Comparison(oldParts, parts));
  });
  // totals[i][j] is the best sum attainable using only the remaining rows.
  const totals = Array.from({ length: removed.length + 1 }, () => new Float64Array(added.length + 1));
  for (let old = removed.length - 1; old >= 0; old -= 1) {
    for (let next = added.length - 1; next >= 0; next -= 1) {
      const pair = pairs[old][next];
      const score = pair.canPair ? pair.similarity + totals[old + 1][next + 1] : 0;
      totals[old][next] = Math.max(score, totals[old + 1][next], totals[old][next + 1]);
    }
  }

  const unmatched: Layer2DisplayLine[] = [];
  const newRows: Layer2DisplayRow[] = [...added];
  let start = 0;
  removed.forEach((row, old) => {
    const best = totals[old][start];
    // Visit the earliest old row first, then the earliest matching new row.
    for (let next = start; next < added.length; next += 1) {
      const pair = pairs[old][next];
      const score = pair.similarity + totals[old + 1][next + 1];
      if (pair.canPair && best - score <= Number.EPSILON * Math.max(1, best)) {
        newRows[next] = { ...added[next], pair: { ...row, spans: pair.spans } };
        start = next + 1;
        return;
      }
    }
    unmatched.push(row);
  });
  return [...unmatched, ...newRows];
}

/** Display rows keep the keys of the original backend rows. */
export function layer2DisplayRows(block: Layer2Block, blockIndex: number): Layer2DisplayRow[] {
  const source = block.lines.map((line, index) => ({ key: layer2RowKey(blockIndex, index), line }));
  const rows: Layer2DisplayRow[] = [];
  let start = 0;
  while (start < source.length) {
    let end = start + 1;
    if (source[start].line.change !== 'same') {
      while (end < source.length && source[end].line.change !== 'same') end += 1;
    }
    const run = source.slice(start, end);
    const split = run.findIndex(({ line }) => line.change === 'added');
    if (split > 0 && run.slice(split).every(({ line }) => line.change === 'added')) {
      rows.push(...pairLayer2Run(run.slice(0, split), run.slice(split)));
    } else {
      rows.push(...run);
    }
    start = end;
  }
  return rows;
}

export type Layer2PairAction = { type: 'revert' | 'remove' | 'undo' } | { type: 'text'; text: string };

export function layer2PairEdit(
  row: Layer2PairedRow,
  action: Layer2PairAction,
  current?: Layer2RowEdit,
): { key: string; edit: Layer2RowEdit | null } {
  const key = row.key;
  switch (action.type) {
    case 'revert': return { key, edit: { text: row.pair.line.text } };
    case 'remove': return { key, edit: { ...current, deleted: true } };
    case 'undo': return { key, edit: null };
    case 'text': {
      const edit = { ...current, text: action.text };
      const matchesNew = cleanLayer2Line(action.text) === cleanLayer2Line(row.line.text);
      return { key, edit: matchesNew && !edit.deleted ? null : edit };
    }
  }
}

/**
 * What a folded heading in the full view tells about the part under it: how
 * many lines this version changed, added or took away, and whether it holds an
 * unsaved edit (an empty new line is not one: saving drops it).
 */
export function layer2BlockMarks(
  block: Layer2Block,
  blockIndex: number,
  edits: Record<string, Layer2RowEdit>,
  newRows: Layer2NewRow[],
  rows = layer2DisplayRows(block, blockIndex),
) {
  let changed = 0;
  let added = 0;
  let removed = 0;
  let pending = false;
  rows.forEach(({ key, line, pair }) => {
    if (pair) changed += 1;
    else if (line.change === 'added') added += 1;
    else if (line.change === 'removed') removed += 1;
    if (layer2RowChanged(line, edits[key])) pending = true;
  });
  const prefix = `${blockIndex}:`;
  if (newRows.some((row) => row.anchor.startsWith(prefix) && cleanLayer2Line(row.text) !== '')) pending = true;
  return { changed, added, removed, pending };
}

/**
 * The background text with the staged line edits applied, or null when the
 * shown lines don't line up with the text. Untouched lines stay as they were;
 * an emptied line is dropped; restored and new lines are written as "- text"
 * where the page showed them.
 */
export function applyLayer2Edits(
  overview: string,
  blocks: Layer2Block[],
  rows: Record<string, Layer2RowEdit>,
  added: Layer2NewRow[],
  aliases: Record<string, string> = {},
): string | null {
  if (!layer2LinesMatch(overview, blocks, aliases)) return null;
  const parsed = parseLayer2Overview(overview, aliases);
  const drop = new Set<number>();
  const replace = new Map<number, string>();
  const after = new Map<number, string[]>();
  const appended: Array<{ title: string; lines: string[] }> = [];
  const groups = layer2NewRowsByAnchor(added);
  blocks.forEach((block, blockIndex) => {
    const bullets = parsed.bullets.get(block.title) ?? [];
    // Where the next inserted line goes: after the block heading, at the very
    // top for text before any heading, or in a new block at the end.
    let anchor: number | null = block.title === '' ? -1 : parsed.headings.get(block.title) ?? null;
    const insert = (text: string) => {
      const line = cleanLayer2Line(text);
      if (!line) return;
      if (anchor === null) {
        let target = appended.find((item) => item.title === block.title);
        if (!target) { target = { title: block.title, lines: [] }; appended.push(target); }
        target.lines.push(`- ${line}`);
      } else {
        after.set(anchor, [...(after.get(anchor) ?? []), `- ${line}`]);
      }
    };
    const insertGroup = (key: string) => { for (const row of groups.get(key) ?? []) insert(row.text); };
    let current = 0;
    block.lines.forEach((line, rowIndex) => {
      const key = layer2RowKey(blockIndex, rowIndex);
      const edit = rows[key];
      if (line.change === 'removed') {
        if (edit?.restored) insert(edit.text ?? line.text);
      } else {
        const bullet = bullets[current];
        current += 1;
        const text = edit?.text !== undefined ? cleanLayer2Line(edit.text) : null;
        if (edit?.deleted || text === '') {
          for (let index = bullet.start; index <= bullet.end; index += 1) drop.add(index);
        } else if (text !== null && text !== cleanLayer2Line(line.text)) {
          replace.set(bullet.start, `- ${text}`);
          for (let index = bullet.start + 1; index <= bullet.end; index += 1) drop.add(index);
        }
        anchor = bullet.end;
      }
      insertGroup(key);
    });
    insertGroup(layer2BlockEndKey(blockIndex));
  });
  const output: string[] = [...(after.get(-1) ?? [])];
  parsed.lines.forEach((line, index) => {
    if (!drop.has(index)) output.push(replace.get(index) ?? line);
    output.push(...(after.get(index) ?? []));
  });
  if (appended.length) {
    // One blank line before each block that only the previous day had.
    while (output.length && !output[output.length - 1].trim()) output.pop();
    for (const block of appended) output.push('', `### ${block.title}`, ...block.lines);
  }
  return output.join('\n').trim();
}

export function cleanEventDescription(text: string) {
  return text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(/\s+$/, ''))
    .filter((line) => line.trim()).join('\n').trim();
}

function eventChanged(item: EventItem, draft: EventDraft) {
  return draft.deleted === true || draft.title.trim() !== item.title || draft.type !== item.type
    || cleanEventDescription(draft.description) !== cleanEventDescription(item.description);
}

/** The body of one `settings-memory-apply`, or null when nothing changed. */
export function memoryChanges(snapshot: MemorySnapshot, draft: MemoryDraft | undefined) {
  if (!snapshot.day || !draft) return null;
  const changes: Record<string, unknown> = {};
  const layer2 = snapshot.layer2;
  if (layer2?.editable && layer2.overview !== null && (draft.layer2Rows || draft.layer2New?.length)) {
    const overview = applyLayer2Edits(
      layer2.overview, layer2.blocks, draft.layer2Rows ?? {}, draft.layer2New ?? [], layer2.titleAliases,
    );
    if (overview !== null && overview !== layer2.overview.replace(/\r\n/g, '\n').trim()) {
      changes.layer2 = { sha256: layer2.sha256, overview };
    }
  }
  const events = snapshot.events;
  if (draft.events && events?.editable) {
    const ops = events.items.flatMap((item) => {
      const edit = draft.events?.[item.file];
      if (!edit || !eventChanged(item, edit)) return [];
      if (edit.deleted) return [{ file: item.file, action: 'delete' }];
      return [{ file: item.file, action: 'edit', title: edit.title.trim(), type: edit.type, description: cleanEventDescription(edit.description) }];
    });
    if (ops.length) changes.events = { digest: events.digest, ops };
  }
  return Object.keys(changes).length ? { day: snapshot.day, ...changes } : null;
}

/** The custom instructions as the backend writes them (it adds the last line break). */
export function cleanCustomRules(text: string) {
  return text.replace(/\r\n?/g, '\n').trim();
}

/** About how many bytes the saved file takes (UTF-8, one byte per line break). */
export function customRulesBytes(text: string) {
  const body = cleanCustomRules(text);
  if (!body) return 0;
  let bytes = 1;
  for (const char of body) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Rule 7 is the one Rinne is reminded of again on every turn (`attention_slot.build_response_reminder`). */
export function customRulesHasReminder(text: string) {
  return /^7\. /m.test(text.replace(/\r\n?/g, '\n'));
}

/** The `custom_rules` part of a save, or null when there is nothing to write. */
export function customRulesChange(view: CustomRulesView | null, draft: CustomRulesDraft | null) {
  if (!view || !draft || view.status === 'invalid') return null;
  const text = cleanCustomRules(draft.text);
  if (text === cleanCustomRules(view.text)) return null;
  return { text, sha256: draft.sha256 };
}

// ------------------------------------------------------------ library helpers

/**
 * Every path in the operations is the path before saving: the backend makes
 * new folders, then renames and moves files, then renames folders (deepest
 * first), and deletes last.
 */
export function libraryOperations(
  drafts: Record<string, LibraryFileDraft>, folders: PlannedFolder[], folderRenames: Record<string, string> = {},
) {
  const ops: Record<string, unknown>[] = folders.map((folder) => ({ action: 'mkdir', parent: folder.parent, name: folder.name }));
  for (const [path, draft] of Object.entries(drafts)) {
    if (draft.deleted) ops.push({ action: 'delete', path });
    else if (draft.name !== undefined || draft.folder !== undefined) {
      ops.push({ action: 'update', path, ...(draft.name !== undefined ? { name: draft.name } : {}), ...(draft.folder !== undefined ? { folder: draft.folder } : {}) });
    }
  }
  for (const [path, name] of Object.entries(folderRenames)) ops.push({ action: 'rename_folder', path, name });
  return ops;
}

/**
 * The diary file of one memory day. The backend keeps it at
 * <memory folder>/diaries/diary_<day>.txt; the folder's own separator is kept.
 */
export function diaryPath(root: string, day: unknown) {
  if (!root || typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  const sep = root.includes('\\') ? '\\' : '/';
  const base = root.endsWith(sep) ? root.slice(0, -1) : root;
  return `${base}${sep}diaries${sep}diary_${day}.txt`;
}

export function parentFolder(path: string) {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

export function fileName(path: string) {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** New uploads land in these folders right under each tab, so they keep their names. */
export const INBOX_FOLDER_NAMES = ['待整理', 'QQ收件箱'];

/** Why a folder can't be renamed: the tab's own folder, or an inbox. */
export function folderRenameBlocked(path: string): 'top' | 'inbox' | null {
  const parts = path.split('/');
  if (parts.length < 2) return 'top';
  if (parts.length === 2 && INBOX_FOLDER_NAMES.some((name) => name.toLowerCase() === parts[1].toLowerCase())) return 'inbox';
  return null;
}

/** A library path as it reads after the staged folder renames (deepest first, like the backend). */
export function renamedLibraryPath(path: string, folderRenames: Record<string, string>) {
  const order = Object.keys(folderRenames).sort((a, b) => b.split('/').length - a.split('/').length);
  let result = path;
  for (const old of order) {
    const target = `${parentFolder(old)}/${folderRenames[old]}`;
    if (result === old) result = target;
    else if (result.startsWith(`${old}/`)) result = target + result.slice(old.length);
  }
  return result;
}

export function extensionOf(name: string) {
  const index = name.lastIndexOf('.');
  return index <= 0 ? '' : name.slice(index).toLowerCase();
}

const BAD_NAME = /[\\/:*?"<>|\u0000-\u001f]/;
const RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  ...Array.from({ length: 9 }, (_, index) => `COM${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `LPT${index + 1}`),
]);
export const MAX_LIBRARY_NAME_CHARS = 120;

/** The same name rules the backend checks, so mistakes show while typing. */
export function libraryNameProblem(value: string): 'name_invalid' | 'name_too_long' | null {
  const name = value.trim();
  const stem = name ? name.split('.')[0].toUpperCase() : '';
  if (!name || name === '.' || name === '..' || name.startsWith('.') || name.endsWith('.')
    || BAD_NAME.test(name) || RESERVED_NAMES.has(stem)) return 'name_invalid';
  if ([...name].length > MAX_LIBRARY_NAME_CHARS) return 'name_too_long';
  return null;
}

/** "images/旅行/东京" under top "images" reads "旅行 / 东京"; the top itself is "". */
export function folderLabel(path: string, top: string) {
  if (path === top) return '';
  return (path.startsWith(`${top}/`) ? path.slice(top.length + 1) : path).split('/').join(' / ');
}

// ---------------------------------------------------------------------- store

interface Reply { ok: true; body: Record<string, unknown> }
interface Failure { ok: false; problem?: LoadProblem; error?: FilesError }

export class ClientFilesStore {
  memory: MemorySnapshot | null = null;
  memoryDay: string | null = null;
  memoryLoading = false;
  memoryProblem: LoadProblem | null = null;
  memoryDrafts: Record<string, MemoryDraft> = {};
  memoryErrors: Record<string, Partial<Record<MemoryPart | 'general', FilesError>>> = {};
  private memoryCache: Record<string, MemorySnapshot> = {};
  private newRowCounter = 0;
  /** From the newest read; every memory read brings it along. */
  customRules: CustomRulesView | null = null;
  customRulesDraft: CustomRulesDraft | null = null;
  customRulesError: FilesError | null = null;

  library: LibrarySnapshot | null = null;
  libraryKind: LibraryKind = 'image';
  libraryLoading = false;
  libraryProblem: LoadProblem | null = null;
  libraryDrafts: Record<string, LibraryFileDraft> = {};
  plannedFolders: PlannedFolder[] = [];
  /** Staged folder renames: the folder's path before saving → its new name. */
  folderRenames: Record<string, string> = {};
  libraryError: FilesError | null = null;
  /** Folder names known per kind, kept so moves can target any folder. */
  libraryFolders: Partial<Record<LibraryKind, LibraryFolder[]>> = {};

  saving = false;
  saveProblem: SaveProblem | null = null;
  private memoryRequested = false;
  private libraryRequested = false;
  private pending = new Set<() => void>();
  private disposed = false;
  private memoryTicket = 0;
  private libraryTicket = 0;

  constructor(private transport: SettingsTransport, private changed: () => void, initialDay?: string) {
    this.memoryDay = initialDay ?? null;
  }

  start() { this.disposed = false; }

  dispose() {
    this.disposed = true;
    this.pending.forEach((cancel) => cancel());
    this.pending.clear();
  }

  private request(message: object, reply: string, timeout: number): Promise<Reply | Failure> {
    if (this.transport.getCurrentState() !== 'OPEN') return Promise.resolve({ ok: false, problem: 'disconnected' });
    return new Promise((resolve) => {
      let finished = false;
      let cancel = () => {};
      cancel = requestSettings(this.transport, message, reply, timeout, (result) => {
        finished = true;
        this.pending.delete(cancel);
        if (!result) {
          resolve({ ok: false, problem: this.transport.getCurrentState() === 'OPEN' ? 'timeout' : 'disconnected' });
        } else if (result.type === 'settings-error') {
          // Before the memory pages existed, the backend answered unknown
          // settings messages with a generic settings error.
          resolve({ ok: false, problem: result.code === 'not_local' ? 'not_local' : 'legacy' });
        } else if (result.ok === true) {
          resolve({ ok: true, body: record(result) });
        } else {
          const error = normalizeError(result.error);
          resolve({ ok: false, error, problem: error.code === 'not_local' ? 'not_local' : undefined });
        }
      });
      if (!finished) this.pending.add(cancel);
    });
  }

  private notify() { if (!this.disposed) this.changed(); }

  // ------------------------------------------------------------------ memory

  ensureMemory() {
    if (this.memoryRequested) return;
    this.memoryRequested = true;
    void this.loadMemory(this.memoryDay ?? undefined);
  }

  async loadMemory(day?: string, force = false) {
    if (day && !force && this.memoryCache[day]) {
      this.memory = this.memoryCache[day]; this.memoryDay = day; this.notify(); return;
    }
    const ticket = ++this.memoryTicket;
    this.memoryLoading = true; this.memoryProblem = null; this.notify();
    const result = await this.request({ type: 'settings-memory-read', ...(day ? { day } : {}) }, 'settings-memory-snapshot', READ_TIMEOUT);
    if (this.disposed || ticket !== this.memoryTicket) return;
    this.memoryLoading = false;
    if (!result.ok) {
      this.memoryProblem = result.problem ?? 'failed';
    } else {
      const snapshot = normalizeMemorySnapshot(result.body);
      this.memory = snapshot;
      this.memoryDay = snapshot.day;
      if (snapshot.day) this.memoryCache[snapshot.day] = snapshot;
      if (snapshot.customRules) this.customRules = snapshot.customRules;
    }
    this.notify();
  }

  /** Reads the custom instructions again; the shown day stays as it is. */
  async refreshCustomRules() {
    const result = await this.request({ type: 'settings-memory-read' }, 'settings-memory-snapshot', READ_TIMEOUT);
    if (this.disposed || !result.ok) return;
    const view = normalizeCustomRules(result.body.custom_rules);
    if (view) { this.customRules = view; this.notify(); }
  }

  /** Stages new custom instructions; the first edit remembers which file version it changes. */
  setCustomRules(text: string) {
    const view = this.customRules;
    if (this.saving || !view || view.status === 'invalid') return;
    this.customRulesDraft = { text, sha256: this.customRulesDraft ? this.customRulesDraft.sha256 : view.sha256 };
    this.customRulesError = null;
    this.saveProblem = null;
    this.notify();
  }

  resetCustomRules() {
    if (this.saving) return;
    this.customRulesDraft = null;
    this.customRulesError = null;
    this.saveProblem = null;
    this.notify();
  }

  customRulesPending() { return customRulesChange(this.customRules, this.customRulesDraft) !== null; }

  showDay(day: string) { void this.loadMemory(day); }

  /** Shows `day` now, or as soon as the page first loads. */
  focusDay(day: string) {
    if (!this.memoryRequested) { this.memoryDay = day; return; }
    if (this.memoryLoading && this.memoryDay === day) return;
    void this.loadMemory(day);
  }

  /** Reloads the shown day from disk and drops its staged changes. */
  refreshMemory() {
    const day = this.memoryDay;
    if (day) { delete this.memoryDrafts[day]; delete this.memoryErrors[day]; delete this.memoryCache[day]; }
    this.saveProblem = null;
    void this.loadMemory(day ?? undefined, true);
  }

  draftFor(day: string | null): MemoryDraft { return (day && this.memoryDrafts[day]) || {}; }

  private updateDraft(part: MemoryPart, update: (draft: MemoryDraft) => MemoryDraft) {
    const day = this.memoryDay;
    if (!day || this.saving) return;
    this.memoryDrafts = { ...this.memoryDrafts, [day]: update({ ...(this.memoryDrafts[day] ?? {}) }) };
    const errors = { ...(this.memoryErrors[day] ?? {}) };
    delete errors[part];
    this.memoryErrors = { ...this.memoryErrors, [day]: errors };
    this.saveProblem = null;
    this.notify();
  }

  /** Stages an edit of one shown background line; null undoes that line. */
  setLayer2Row(key: string, edit: Layer2RowEdit | null) {
    this.updateDraft('layer2', (draft) => {
      const rows = { ...(draft.layer2Rows ?? {}) };
      if (edit === null || (!edit.deleted && !edit.restored && edit.text === undefined)) delete rows[key];
      else rows[key] = edit;
      return { ...draft, layer2Rows: rows };
    });
  }

  /**
   * Adds new lines after `anchor`'s row: right after the row itself, or right
   * after the new line `afterId`, or (with `atEnd`) after the last new line
   * already there. Returns the new lines' ids in order.
   */
  insertLayer2Rows(anchor: string, texts: string[], options: { afterId?: string; atEnd?: boolean } = {}) {
    const ids = texts.map(() => `n${(this.newRowCounter += 1)}`);
    if (!this.memoryDay || this.saving || !texts.length) return [];
    this.updateDraft('layer2', (draft) => {
      const list = [...(draft.layer2New ?? [])];
      const rows = texts.map((text, index) => ({ id: ids[index], anchor, text }));
      let at = list.length;
      if (options.afterId) {
        const index = list.findIndex((row) => row.id === options.afterId);
        if (index >= 0) at = index + 1;
      } else if (options.atEnd) {
        for (let index = list.length - 1; index >= 0; index -= 1) {
          if (list[index].anchor === anchor) { at = index + 1; break; }
        }
      } else {
        const index = list.findIndex((row) => row.anchor === anchor);
        if (index >= 0) at = index;
      }
      list.splice(at, 0, ...rows);
      return { ...draft, layer2New: list };
    });
    return ids;
  }

  setLayer2NewRow(id: string, text: string) {
    this.updateDraft('layer2', (draft) => ({
      ...draft, layer2New: (draft.layer2New ?? []).map((row) => (row.id === id ? { ...row, text } : row)),
    }));
  }

  removeLayer2NewRow(id: string) {
    this.updateDraft('layer2', (draft) => ({ ...draft, layer2New: (draft.layer2New ?? []).filter((row) => row.id !== id) }));
  }

  resetLayer2() {
    this.updateDraft('layer2', (draft) => {
      const next = { ...draft };
      delete next.layer2Rows; delete next.layer2New;
      return next;
    });
  }

  setEvent(file: string, edit: EventDraft) {
    this.updateDraft('events', (draft) => ({ ...draft, events: { ...(draft.events ?? {}), [file]: edit } }));
  }

  resetEvent(file: string) {
    this.updateDraft('events', (draft) => {
      const events = { ...(draft.events ?? {}) };
      delete events[file];
      return { ...draft, events };
    });
  }

  memoryChangeCount() {
    return Object.keys(this.memoryDrafts).filter((day) => {
      const snapshot = this.memoryCache[day];
      return snapshot && memoryChanges(snapshot, this.memoryDrafts[day]) !== null;
    }).length;
  }

  // ----------------------------------------------------------------- library

  ensureLibrary() {
    if (this.libraryRequested) return;
    this.libraryRequested = true;
    void this.loadLibrary(this.libraryKind);
  }

  async loadLibrary(kind: LibraryKind, folder?: string) {
    const ticket = ++this.libraryTicket;
    this.libraryKind = kind; this.libraryLoading = true; this.libraryProblem = null; this.notify();
    const result = await this.request({ type: 'settings-library-read', kind, ...(folder ? { folder } : {}) }, 'settings-library-snapshot', READ_TIMEOUT);
    if (this.disposed || ticket !== this.libraryTicket) return;
    this.libraryLoading = false;
    if (!result.ok) {
      this.libraryProblem = result.problem ?? 'failed';
    } else {
      this.library = normalizeLibrarySnapshot(result.body);
      this.libraryFolders = { ...this.libraryFolders, [this.library.kind]: this.library.folders };
    }
    this.notify();
  }

  refreshLibrary() {
    this.libraryDrafts = {}; this.plannedFolders = []; this.folderRenames = {}; this.libraryError = null; this.saveProblem = null;
    void this.loadLibrary(this.libraryKind, this.library?.folder);
  }

  private updateLibrary(update: () => void) {
    if (this.saving) return;
    update();
    this.libraryError = null; this.saveProblem = null;
    this.notify();
  }

  stageFile(path: string, change: LibraryFileDraft | null) {
    this.updateLibrary(() => {
      const drafts = { ...this.libraryDrafts };
      if (change === null) delete drafts[path];
      else {
        const merged: LibraryFileDraft = { ...(drafts[path] ?? {}), ...change };
        if (merged.name === fileName(path)) delete merged.name;
        if (merged.folder === parentFolder(path)) delete merged.folder;
        if (!merged.deleted) delete merged.deleted;
        if (Object.keys(merged).length) drafts[path] = merged; else delete drafts[path];
      }
      this.libraryDrafts = drafts;
    });
  }

  planFolder(parent: string, name: string) {
    this.updateLibrary(() => { this.plannedFolders = [...this.plannedFolders, { parent, name: name.trim() }]; });
  }

  unplanFolder(path: string) {
    this.updateLibrary(() => {
      this.plannedFolders = this.plannedFolders.filter((folder) => `${folder.parent}/${folder.name}` !== path);
      const drafts: Record<string, LibraryFileDraft> = {};
      for (const [file, draft] of Object.entries(this.libraryDrafts)) {
        const next = { ...draft };
        if (next.folder === path) delete next.folder;
        if (Object.keys(next).length) drafts[file] = next;
      }
      this.libraryDrafts = drafts;
    });
  }

  /** Stages a new name for an existing folder; null (or its own name) undoes it. */
  stageFolderRename(path: string, name: string | null) {
    this.updateLibrary(() => {
      const renames = { ...this.folderRenames };
      const value = name?.trim() ?? '';
      if (!value || value === fileName(path)) delete renames[path];
      else renames[path] = value;
      this.folderRenames = renames;
    });
  }

  /** How a library path will read after the staged folder renames. */
  shownPath(path: string) { return renamedLibraryPath(path, this.folderRenames); }

  libraryChangeCount() { return libraryOperations(this.libraryDrafts, this.plannedFolders, this.folderRenames).length; }

  hasChanges() { return this.memoryChangeCount() > 0 || this.customRulesPending() || this.libraryChangeCount() > 0; }

  // -------------------------------------------------------------------- save

  private memoryRequests(dryRun: boolean) {
    return Object.keys(this.memoryDrafts).sort().flatMap((day) => {
      const snapshot = this.memoryCache[day];
      const changes = snapshot ? memoryChanges(snapshot, this.memoryDrafts[day]) : null;
      return changes ? [{ type: 'settings-memory-apply', dry_run: dryRun, ...changes }] : [];
    });
  }

  /** Custom instructions go in a message of their own, without a day. */
  private customRulesRequest(dryRun: boolean) {
    const change = customRulesChange(this.customRules, this.customRulesDraft);
    return change ? { type: 'settings-memory-apply', dry_run: dryRun, custom_rules: change } : null;
  }

  private libraryRequest(dryRun: boolean) {
    const ops = libraryOperations(this.libraryDrafts, this.plannedFolders, this.folderRenames);
    return ops.length ? { type: 'settings-library-apply', dry_run: dryRun, ops } : null;
  }

  private recordCustomRulesFailure(stage: 'check' | 'apply', result: Failure) {
    const error = result.error ?? { code: result.problem ?? 'write_failed' };
    this.customRulesError = error;
    if (result.problem) this.memoryProblem = result.problem;
    this.saveProblem = { section: 'memory', stage };
    // Someone changed the file: read it again, so undoing shows what is there now.
    if (error.code === 'changed_on_disk') void this.refreshCustomRules();
  }

  private recordFailure(section: 'memory' | 'library', stage: 'check' | 'apply', result: Failure, day?: string) {
    const error = result.error ?? { code: result.problem ?? 'write_failed' };
    if (section === 'memory' && day) {
      const part = (['layer2', 'events'] as const).find((name) => name === error.target);
      this.memoryErrors = { ...this.memoryErrors, [day]: { ...(this.memoryErrors[day] ?? {}), [part ?? 'general']: error } };
      // Show the day that needs fixing.
      if (day !== this.memoryDay) void this.loadMemory(day);
    } else if (section === 'library') {
      this.libraryError = error;
    }
    if (result.problem) {
      if (section === 'memory') this.memoryProblem = result.problem; else this.libraryProblem = result.problem;
    }
    this.saveProblem = { section, stage, day };
  }

  /** Dry run of every staged change; nothing is written. */
  async verify(): Promise<boolean> {
    if (this.saving) return false;
    const memory = this.memoryRequests(true);
    const rules = this.customRulesRequest(true);
    const library = this.libraryRequest(true);
    if (!memory.length && !rules && !library) return true;
    this.saving = true; this.saveProblem = null; this.notify();
    try {
      for (const message of memory) {
        const result = await this.request(message, 'settings-memory-applied', CHECK_TIMEOUT);
        if (this.disposed) return false;
        if (!result.ok) { this.recordFailure('memory', 'check', result, String(message.day)); return false; }
      }
      if (rules) {
        const result = await this.request(rules, 'settings-memory-applied', CHECK_TIMEOUT);
        if (this.disposed) return false;
        if (!result.ok) { this.recordCustomRulesFailure('check', result); return false; }
      }
      if (library) {
        const result = await this.request(library, 'settings-library-applied', CHECK_TIMEOUT);
        if (this.disposed) return false;
        if (!result.ok) { this.recordFailure('library', 'check', result); return false; }
      }
      return true;
    } finally {
      this.saving = false; this.notify();
    }
  }

  /** Writes every staged change; call after {@link verify} passed. */
  async apply(): Promise<boolean> {
    if (this.saving) return false;
    const memory = this.memoryRequests(false);
    const rules = this.customRulesRequest(false);
    const library = this.libraryRequest(false);
    if (!memory.length && !rules && !library) return true;
    this.saving = true; this.saveProblem = null; this.notify();
    const written: string[] = [];
    // The window stays open after a failure, so show what is on disk now.
    const reloadWritten = () => {
      if (this.memoryDay && written.includes(this.memoryDay)) void this.loadMemory(this.memoryDay, true);
    };
    try {
      for (const message of memory) {
        const day = String(message.day);
        const result = await this.request(message, 'settings-memory-applied', APPLY_TIMEOUT);
        if (this.disposed) return false;
        if (!result.ok) { this.recordFailure('memory', 'apply', result, day); reloadWritten(); return false; }
        delete this.memoryDrafts[day]; delete this.memoryCache[day];
        written.push(day);
      }
      if (rules) {
        const result = await this.request(rules, 'settings-memory-applied', APPLY_TIMEOUT);
        if (this.disposed) return false;
        if (!result.ok) { this.recordCustomRulesFailure('apply', result); reloadWritten(); return false; }
        this.customRulesDraft = null;
      }
      if (library) {
        const result = await this.request(library, 'settings-library-applied', APPLY_TIMEOUT);
        if (this.disposed) return false;
        if (!result.ok) {
          this.recordFailure('library', 'apply', result); reloadWritten();
          // The window stays open: the custom instructions file has a new version now.
          if (rules) void this.refreshCustomRules();
          void this.loadLibrary(this.libraryKind, this.library?.folder);
          return false;
        }
        this.libraryDrafts = {}; this.plannedFolders = []; this.folderRenames = {};
      }
      return true;
    } finally {
      this.saving = false; this.notify();
    }
  }
}
