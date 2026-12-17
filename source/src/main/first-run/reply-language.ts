import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createNode, parseDocument } from 'yaml';
import type { UiLanguage } from '../../shared/ui-language';

/** Give the initializer a one-off template so its atomic creation includes the language. */
export async function withReplyLanguageTemplate(
  template: string,
  config: string,
  userData: string,
  language: UiLanguage,
  initialize: (file: string, existing: boolean) => Promise<void>,
): Promise<void> {
  if (existsSync(config)) return initialize(template, true);

  const document = parseDocument(readFileSync(template, 'utf8'));
  const character = document.errors.length === 0 ? document.toJSON()?.character_config : null;
  if (!character || typeof character !== 'object' || Array.isArray(character)) {
    throw new Error('invalid first-run configuration template');
  }
  const reply = createNode(language);
  reply.type = 'QUOTE_SINGLE';
  document.setIn(['character_config', 'reply_language'], reply);
  const temporary = mkdtempSync(join(userData, 'rinne-init-'));
  const localized = join(temporary, 'conf.yaml');
  try {
    writeFileSync(localized, document.toString(), 'utf8');
    await initialize(localized, false);
  } finally {
    rmSync(temporary, { recursive: true });
  }
}
