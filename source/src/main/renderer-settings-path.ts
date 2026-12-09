import { resolve } from 'node:path';

/** Both the reader and the spawned backend use the same absolute settings path. */
export function resolveRendererSettingsPath(userData: () => string, env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.RINNE_LEGACY_SETTINGS_PATH?.trim() || env.RINNE_RENDERER_SETTINGS_PATH?.trim();
  return configured ? resolve(configured) : resolve(userData(), 'rinne-legacy-renderer.json');
}
