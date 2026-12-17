import type { MenuItemConstructorOptions } from 'electron';

/** The "陪看" tick as the renderer just read it from the backend (MON-98).
 * Anything malformed shows no item; with the master switch off it is greyed out.
 */
export function watchMenuItems(raw: unknown, select: (watching: boolean) => void, localizedLabel?: string): MenuItemConstructorOptions[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const { label, enabled, watching } = raw as Record<string, unknown>;
  if (typeof label !== 'string' || !label.trim() || label.length > 80 || /[\x00-\x1f]/.test(label)
    || typeof enabled !== 'boolean' || typeof watching !== 'boolean') return [];
  const checked = enabled && watching;
  return [{ label: localizedLabel ?? label, type: 'checkbox', checked, enabled, click: () => select(!checked) }];
}
