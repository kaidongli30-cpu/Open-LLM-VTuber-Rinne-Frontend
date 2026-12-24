import type { MenuItemConstructorOptions } from 'electron';

export function routeMenuItems(raw: unknown, select: (route: string) => void, labels?: Record<string, string>): MenuItemConstructorOptions[] {
  if (!Array.isArray(raw) || raw.length > 4) return [];
  const seen = new Set<string>();
  const valid = raw.filter((item) => {
    if (!item || !['anthropic', 'openai', 'google', 'apinebula'].includes(item.value) || seen.has(item.value)
      || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 80
      || /[\x00-\x1f]/.test(item.label) || typeof item.checked !== 'boolean') return false;
    seen.add(item.value); return true;
  });
  if (valid.length !== raw.length || valid.filter((item) => item.checked).length !== 1) return [];
  return valid.map((item) => ({ label: labels?.[item.value] ?? item.label, type: 'radio', checked: item.checked,
    click: () => select(item.value) }));
}
