export const LEGACY_BASE_URL = 'http://127.0.0.1:12393';
export const LEGACY_WS_URL = `${LEGACY_BASE_URL.replace(/^http/, 'ws')}/client-ws`;
type AddressStorage = Pick<Storage, 'getItem'>;

/** Preload publishes launcher addresses before renderer modules are evaluated. */
export function readBackendUrls(storage?: AddressStorage): { baseUrl: string; wsUrl: string } {
  const read = (key: string, protocols: string[]): string => {
    try {
      const value = JSON.parse(storage?.getItem(key) ?? 'null');
      return typeof value === 'string' && protocols.includes(new URL(value).protocol) ? value : '';
    } catch { return ''; }
  };
  const savedBase = read('baseUrl', ['http:', 'https:']);
  const savedWs = read('wsUrl', ['ws:', 'wss:']);
  const baseUrl = savedBase || (savedWs ? savedWs.replace(/^ws/, 'http').replace(/\/client-ws\/?$/, '') : LEGACY_BASE_URL);
  return { baseUrl, wsUrl: savedWs || `${baseUrl.replace(/^http/, 'ws').replace(/\/$/, '')}/client-ws` };
}

export function rendererBackendUrls(): { baseUrl: string; wsUrl: string } {
  try { return readBackendUrls(window.localStorage); } catch { return readBackendUrls(); }
}

export function resolveBackgroundUrl(saved: string, baseUrl: string): string {
  const fallback = `${baseUrl.replace(/\/$/, '')}/bg/ceiling-window-room-night.jpeg`;
  if (!saved) return fallback;
  try {
    const url = new URL(saved);
    const backend = new URL(baseUrl);
    if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      && ['http:', 'https:'].includes(url.protocol) && url.port !== backend.port) {
      url.protocol = backend.protocol;
      url.host = backend.host;
      return url.href;
    }
  } catch { /* Preserve user-selected relative, data and blob backgrounds. */ }
  return saved;
}
