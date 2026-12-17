import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import type { UiLanguage } from '../../shared/ui-language';

function readYaml(text: string) {
  const document = parseDocument(text);
  if (document.errors.length) throw new Error('invalid configuration template');
  return document.toJSON();
}

function localizeTemplate(template: string, language: UiLanguage): string {
  const lines = template.split(/(?<=\n)/u);
  const header = lines.findIndex((line) => /^\uFEFF?character_config:[ \t]*(?:#[^\r\n]*)?\r?\n$/u.test(line));
  if (header === -1) throw new Error('missing character configuration block');

  const nextBlock = lines.findIndex((line, index) => index > header && /^[^ #\r\n]/u.test(line));
  const children = lines.slice(header + 1, nextBlock === -1 ? lines.length : nextBlock);
  const indent = children.find((line) => /^ +[^ #\r\n]/u.test(line))?.match(/^ +/u)?.[0];
  if (!indent) throw new Error('missing character configuration keys');

  const reply = children.findIndex((line) => line.startsWith(`${indent}reply_language:`));
  if (reply === -1) {
    const newline = lines[header].endsWith('\r\n') ? '\r\n' : '\n';
    lines.splice(header + 1, 0, `${indent}reply_language: '${language}'${newline}`);
  } else {
    const index = header + 1 + reply;
    const scalar = /^( +reply_language:[ \t]*)(['"])[a-z]+\2(?=[ \t]*(?:#[^\r\n]*)?(?:\r?\n)?$)/u;
    if (!scalar.test(lines[index])) throw new Error('unsupported reply language syntax');
    lines[index] = lines[index].replace(scalar, (_, key, quote) => `${key}${quote}${language}${quote}`);
  }

  const localized = lines.join('');
  const { character_config: before, ...restBefore } = readYaml(template);
  const { character_config: after, ...restAfter } = readYaml(localized);
  if (!before || typeof before !== 'object' || Array.isArray(before) || after?.reply_language !== language) {
    throw new Error('invalid character configuration');
  }
  const { reply_language: oldLanguage, ...characterBefore } = before;
  const { reply_language: newLanguage, ...characterAfter } = after;
  if (!isDeepStrictEqual(restBefore, restAfter) || !isDeepStrictEqual(characterBefore, characterAfter)) {
    throw new Error('unexpected configuration changes');
  }
  return localized;
}

/** Give the initializer a one-off template so its atomic creation includes the language. */
export async function withReplyLanguageTemplate(
  template: string,
  config: string,
  userData: string,
  language: UiLanguage,
  initialize: (file: string, existing: boolean) => Promise<void>,
  log: (message: string) => void,
): Promise<void> {
  const existing = existsSync(config);
  if (existing || language === 'zh') return initialize(template, existing);

  const warn = (message: string) => {
    try { log(message); } catch { console.warn(message); }
  };
  let temporary: string | undefined;
  let file = template;
  try {
    const bytes = readFileSync(template);
    const source = bytes.toString('utf8');
    if (!Buffer.from(source, 'utf8').equals(bytes)) throw new Error('invalid UTF-8 template');
    const localized = localizeTemplate(source, language);
    temporary = mkdtempSync(join(userData, 'rinne-init-'));
    const target = join(temporary, 'conf.yaml');
    writeFileSync(target, localized, 'utf8');
    file = target;
  } catch {
    warn('Unable to set the first reply language; initializing with the original template');
  }

  try {
    await initialize(file, false);
  } finally {
    if (temporary) {
      try {
        rmSync(temporary, { recursive: true });
      } catch {
        warn('Unable to remove the temporary first-run configuration template');
      }
    }
  }
}
