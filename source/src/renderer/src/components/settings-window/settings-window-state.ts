export type SettingsHandler = () => void;

/** Registrations stay stable while all setting pages remain mounted. */
export function createSettingsCallbacks() {
  const saves = new Set<SettingsHandler>();
  const cancels = new Set<SettingsHandler>();
  const register = (list: Set<SettingsHandler>, handler: SettingsHandler) => {
    list.add(handler);
    return () => { list.delete(handler); };
  };
  return {
    onSave: (handler: SettingsHandler) => register(saves, handler),
    onCancel: (handler: SettingsHandler) => register(cancels, handler),
    save: () => [...saves].forEach((handler) => handler()),
    cancel: () => [...cancels].forEach((handler) => handler()),
    clear: () => { saves.clear(); cancels.clear(); },
  };
}

/**
 * Scrolls a part of a settings page into view once that page is shown, e.g.
 * after a link on another page switched to it. Gives up after `frames`
 * animation frames, e.g. when the part never appears.
 */
export function scrollToWhenShown(selector: string, frames = 20) {
  if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined') return;
  const step = (left: number) => {
    const element = document.querySelector<HTMLElement>(selector);
    if (element && element.getClientRects().length) { element.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
    if (left > 0) requestAnimationFrame(() => step(left - 1));
  };
  requestAnimationFrame(() => step(frames));
}

/**
 * All settings pages share one scroll area, so a page opened from a link
 * further down would otherwise start halfway. Shows it from its top.
 */
export function scrollSettingsToTop() {
  if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined') return;
  requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-settings-scroll="true"]')?.scrollTo({ top: 0 }));
}

export const OPEN_SETTINGS_DROPDOWN = '[data-scope="select"][data-part="content"][data-state="open"], [role="listbox"][data-state="open"], [data-scope="menu"][data-part="content"][data-state="open"], [data-settings-popup="true"]';

export function escapeCancelsSettings(
  event: { key: string; defaultPrevented: boolean; isComposing: boolean },
  dropdownOpen: boolean,
) {
  return event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !dropdownOpen;
}
