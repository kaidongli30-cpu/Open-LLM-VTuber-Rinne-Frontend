export type UsageCurrency = "cny" | "usd";
export type UsageTranslator = (
  key: string,
  values?: Record<string, string | number>,
) => string;

export interface UsagePart {
  id: string;
  label: string;
  spent: number;
}

export interface UsageItem extends UsagePart {
  status: "ok" | "error";
  error?: string | null;
  since?: string | null;
  read_at?: string | null;
  parts?: UsagePart[];
  balance?: number | null;
}

export interface UsageCurrencyPayload {
  total: number;
  line: number | null;
  over_line: boolean;
  items: UsageItem[];
}

export interface UsageCount {
  id: string;
  label: string;
  calls: number;
}

export interface UsageReminder {
  day: string;
  currency: UsageCurrency;
  total: number;
  line: number;
}

export interface UsageTodayPayload {
  type?: "usage-today";
  day: string;
  day_starts_at: string;
  updated_at: string | null;
  cny: UsageCurrencyPayload | null;
  usd: UsageCurrencyPayload | null;
  counts: UsageCount[];
  reminder: UsageReminder | null;
}

export interface UsagePill {
  text: string;
  over: boolean;
  error: boolean;
}

export interface UsageCardPart {
  id: string;
  label: string;
  amount: string;
}

export interface UsageCardRow extends UsageCardPart {
  balance?: string;
  error?: string;
  since?: string;
  parts: UsageCardPart[];
}

export interface UsageCardSection {
  currency: UsageCurrency;
  title: string;
  rows: UsageCardRow[];
  line?: string;
}

export interface UsageCard {
  title: string;
  updated: string;
  sections: UsageCardSection[];
  counts: string[];
  note: string;
}

const currencies: UsageCurrency[] = ["cny", "usd"];
const sourceKeys: Record<string, string> = {
  relay: "usage.sources.relay",
  relay_chat: "usage.sources.relay_chat",
  relay_media: "usage.sources.relay_media",
  deepseek: "usage.sources.deepseek",
  anthropic: "usage.sources.anthropic",
  openai: "usage.sources.openai",
  openai_chat: "usage.sources.openai_chat",
  openai_diary_edit: "usage.sources.openai_diary_edit",
  bocha: "usage.sources.bocha",
};
const errorKeys: Record<string, string> = {
  超时: "usage.errors.timeout",
  连不上: "usage.errors.connection",
  密钥无效: "usage.errors.invalidKey",
  读不到: "usage.errors.unavailable",
};

function translatedLabel(
  item: { id: string; label: string },
  t: UsageTranslator,
): string {
  if (item.id.startsWith("old_key_")) return t("usage.sources.oldKey");
  return Object.prototype.hasOwnProperty.call(sourceKeys, item.id)
    ? t(sourceKeys[item.id])
    : item.label;
}

function money(value: number, currency: UsageCurrency): string {
  return `${currency === "cny" ? "¥" : "$"}${value.toFixed(2)}`;
}

// Reminder lines use the backend's compact threshold style (30, not 30.00).
function reminderLine(value: number, currency: UsageCurrency): string {
  return `${currency === "cny" ? "¥" : "$"}${value}`;
}

// Display the wall time written by the backend, independent of the UI's timezone.
function clockTime(value?: string | null): string {
  return value?.match(/T(\d{2}:\d{2})/)?.[1] ?? "";
}

export function formatUsagePill(
  payload: UsageTodayPayload | null | undefined,
  t: UsageTranslator,
  compact = false,
): UsagePill | null {
  if (!payload) return null;
  const sections = currencies.flatMap((currency) => {
    const section = payload[currency];
    return section ? [{ currency, section }] : [];
  });
  if (sections.length === 0) return null;
  const amounts = sections
    .map(({ currency, section }) => money(section.total, currency))
    .join(" · ");
  return {
    text: compact ? amounts : t("usage.pill", { amounts }),
    over: sections.some(({ section }) => section.over_line),
    error: sections.some(({ section }) =>
      section.items.some((item) => item.status === "error"),
    ),
  };
}

export function formatUsageCard(
  payload: UsageTodayPayload,
  t: UsageTranslator,
): UsageCard {
  const sections: UsageCardSection[] = [];
  for (const currency of currencies) {
    const section = payload[currency];
    if (!section) continue;
    sections.push({
      currency,
      title: t(`usage.currencies.${currency}`),
      rows: section.items.map((item): UsageCardRow => {
        const row: UsageCardRow = {
          id: item.id,
          label: translatedLabel(item, t),
          amount: money(item.spent, currency),
          parts: (item.parts ?? []).map((part) => ({
            id: part.id,
            label: translatedLabel(part, t),
            amount: money(part.spent, currency),
          })),
        };
        if (item.balance != null)
          row.balance = t("usage.balance", {
            amount: money(item.balance, currency),
          });
        if (item.status === "error") {
          const reason = item.error ?? t("usage.errors.unavailable");
          const translatedReason = Object.prototype.hasOwnProperty.call(
            errorKeys,
            reason,
          )
            ? t(errorKeys[reason])
            : reason;
          const time = clockTime(item.read_at);
          row.error = t(time ? "usage.readErrorPrevious" : "usage.readError", {
            reason: translatedReason,
            time,
          });
        }
        const sinceTime = clockTime(item.since);
        if (
          sinceTime &&
          item.since &&
          Date.parse(item.since) - Date.parse(payload.day_starts_at) >
            20 * 60 * 1000
        ) {
          row.since = t("usage.since", { time: sinceTime });
        }
        return row;
      }),
      ...(section.line != null
        ? {
            line: t(`usage.lines.${currency}`, {
              amount: reminderLine(section.line, currency),
            }),
          }
        : {}),
    });
  }
  const updatedTime = clockTime(payload.updated_at);
  return {
    title: t("usage.title"),
    updated: updatedTime ? t("usage.updated", { time: updatedTime }) : "",
    sections,
    counts: payload.counts.map((count) =>
      t("usage.count", {
        label: translatedLabel(count, t),
        calls: count.calls,
      }),
    ),
    note: t("usage.note"),
  };
}

export function formatUsageReminder(
  reminder: UsageReminder,
  t: UsageTranslator,
): string {
  return t(`usage.reminders.${reminder.currency}`, {
    total: money(reminder.total, reminder.currency),
    line: reminderLine(reminder.line, reminder.currency),
  });
}

export function reminderKey(reminder: UsageReminder): string {
  return `${reminder.day}:${reminder.currency}`;
}

// The caller owns this set for the lifetime of the current UI session.
export function claimUsageReminder(
  reminder: UsageReminder | null | undefined,
  seen: Set<string>,
): boolean {
  if (!reminder) return false;
  const key = reminderKey(reminder);
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}
