import { safeStorage } from 'electron';
import { existsSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Ownership } from './location';

export interface InstallState {
  root: string; createdPaths: Ownership['createdPaths']; pieces: Record<string, boolean>;
  startedAt: number; completedAt?: number; initStarted?: boolean;
  progress?: { done: number; total: number; speed: number; eta: number | null };
  /** The question about an older version was answered. */
  legacySettled?: boolean;
  /** An update has started and has yet to open the chat. */
  updatePending?: boolean;
}
export function writeJson(path: string, value: unknown): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 2), 'utf8');
  renameSync(`${path}.tmp`, path);
}
export function loadState(userData: string): InstallState | null {
  try {
    const state = JSON.parse(readFileSync(join(userData, 'rinne-first-run.json'), 'utf8'));
    if (typeof state.root !== 'string' || !Array.isArray(state.createdPaths) || !state.pieces) return null;
    return state;
  } catch { return null; }
}
export class KeyStore {
  private path: string;
  constructor(userData: string) { this.path = join(userData, 'rinne-first-run-key.bin'); }
  save(key: string): { filled: boolean; last4?: string } {
    if (!key || key.length > 512 || /[\s\x00-\x1f\x7f]/.test(key)) throw new Error('invalid_key');
    if (!safeStorage.isEncryptionAvailable()) throw new Error('secure storage unavailable');
    writeFileSync(this.path, safeStorage.encryptString(key));
    return this.summary();
  }
  read(): string { return existsSync(this.path) ? safeStorage.decryptString(readFileSync(this.path)) : ''; }
  summary(): { filled: boolean; last4?: string } {
    const key = this.read();
    return { filled: Boolean(key), ...(key.length >= 12 ? { last4: key.slice(-4) } : {}) };
  }
  clear(): void { rmSync(this.path, { force: true }); }
}
