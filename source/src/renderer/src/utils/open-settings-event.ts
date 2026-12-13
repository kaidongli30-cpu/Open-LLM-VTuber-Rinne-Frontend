/**
 * Opens the settings window on one page from anywhere in the page, e.g. the
 * "去看看" button on the memory reminder.
 */
export const OPEN_SETTINGS_EVENT = 'rinne:open-settings';

export interface OpenSettingsDetail { page: 'memory' | 'library' | 'models' | 'support'; day?: string }

export function requestOpenSettings(detail: OpenSettingsDetail) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<OpenSettingsDetail>(OPEN_SETTINGS_EVENT, { detail }));
}

export function readOpenSettingsDetail(event: Event): OpenSettingsDetail | null {
  const detail = (event as CustomEvent<unknown>).detail;
  if (!detail || typeof detail !== 'object') return null;
  const { page, day } = detail as { page?: unknown; day?: unknown };
  if (page !== 'memory' && page !== 'library' && page !== 'models' && page !== 'support') return null;
  return { page, ...(typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? { day } : {}) };
}
