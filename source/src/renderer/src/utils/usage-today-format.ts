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
  // What the money was for; older backends do not send it.
  by_function?: UsagePart[];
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

export interface UsageBreakdownSection {
  currency: UsageCurrency;
  title: string;
  total: string;
  rows: UsageCardPart[];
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
  google: "usage.sources.google",
  openai_chat: "usage.sources.openai_chat",
  openai_diary_edit: "usage.sources.openai_diary_edit",
  bocha: "usage.sources.bocha",
};
const functionKeys: Record<string, string> = {
  chat: "usage.functions.chat",
  watch: "usage.functions.watch",
  listen: "usage.functions.listen",
  memory: "usage.functions.memory",
  qq: "usage.functions.qq",
  search: "usage.functions.search",
  outside: "usage.functions.outside",
};
// The four short words that older backends give as the reason for a failed reading.
const errorKeys: Record<string, string> = {
  超时: "usage.errors.timeout",
  连不上: "usage.errors.connection",
  密钥无效: "usage.errors.invalidKey",
  读不到: "usage.errors.unavailable",
};
// The sentences the backend gives now (usage_today.py, 2026-12-16). Each says that chat is not affected. The
// Chinese text is the backend's own sentence; the other languages translate it by key.
const errorSentenceKeys: Record<string, string> = {
  "查询等太久没回音，稍后会再试，不影响聊天": "usage.errors.queryTimeout",
  "这家服务不提供用量查询，不影响聊天": "usage.errors.noQuery",
  "服务那边暂时忙或出错，稍后会再试，不影响聊天": "usage.errors.busy",
  "服务返回的内容看不懂，不影响聊天": "usage.errors.unreadable",
  "服务返回的内容里没有余额这一项，不影响聊天": "usage.errors.noBalance",
  "查询时出了意外，不影响聊天": "usage.errors.other",
  "还没查询过，不影响聊天": "usage.errors.notYet",
};
// The one sentence that carries the status code of the service's reply.
const unexpectedStatusSentence = /^服务返回了意外的状态（(\d{1,4})），不影响聊天$/;

function reasonText(reason: string, t: UsageTranslator): string {
  for (const keys of [errorKeys, errorSentenceKeys]) {
    if (Object.prototype.hasOwnProperty.call(keys, reason)) return t(keys[reason]);
  }
  const status = unexpectedStatusSentence.exec(reason);
  return status ? t("usage.errors.unexpectedStatus", { status: status[1] }) : reason;
}

function translatedLabel(
  item: { id: string; label: string },
  t: UsageTranslator,
): string {
  if (item.id.startsWith("old_key_")) return t("usage.sources.oldKey");
  return Object.prototype.hasOwnProperty.call(sourceKeys, item.id)
    ? t(sourceKeys[item.id])
    : item.label;
}

function currencyPrefix(currency: UsageCurrency, language: string): string {
  if (currency === "usd") return "$";
  return /^(en|ja)(?:$|[-_])/i.test(language) ? "CN¥" : "¥";
}

function money(value: number, currency: UsageCurrency, language: string): string {
  return `${currencyPrefix(currency, language)}${value.toFixed(2)}`;
}

// Reminder lines use the backend's compact threshold style (30, not 30.00).
function reminderLine(value: number, currency: UsageCurrency, language: string): string {
  return `${currencyPrefix(currency, language)}${value}`;
}

// Display the wall time written by the backend, independent of the UI's timezone.
function clockTime(value?: string | null): string {
  return value?.match(/T(\d{2}:\d{2})/)?.[1] ?? "";
}

export function formatUsagePill(
  payload: UsageTodayPayload | null | undefined,
  t: UsageTranslator,
  compact = false,
  language = "zh",
): UsagePill | null {
  if (!payload) return null;
  const sections = currencies.flatMap((currency) => {
    const section = payload[currency];
    return section ? [{ currency, section }] : [];
  });
  if (sections.length === 0) return null;
  const amounts = sections
    .map(({ currency, section }) => money(section.total, currency, language))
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
  language = "zh",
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
          amount: money(item.spent, currency, language),
          parts: (item.parts ?? []).map((part) => ({
            id: part.id,
            label: translatedLabel(part, t),
            amount: money(part.spent, currency, language),
          })),
        };
        if (item.balance != null)
          row.balance = t("usage.balance", {
            amount: money(item.balance, currency, language),
          });
        if (item.status === "error") {
          const reason = item.error ?? t("usage.errors.unavailable");
          const translatedReason = reasonText(reason, t);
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
              amount: reminderLine(section.line, currency, language),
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

// The list shown on hover: dollars first, then yuan, each with what it went to.
export function formatUsageBreakdown(
  payload: UsageTodayPayload | null | undefined,
  t: UsageTranslator,
): UsageBreakdownSection[] {
  const order: UsageCurrency[] = ["usd", "cny"];
  return order.flatMap((currency) => {
    const section = payload?.[currency];
    if (!section?.by_function?.length) return [];
    return [
      {
        currency,
        title: t(`usage.currencies.${currency}`),
        total: section.total.toFixed(2),
        rows: section.by_function.map((part) => ({
          id: part.id,
          label: Object.prototype.hasOwnProperty.call(functionKeys, part.id)
            ? t(functionKeys[part.id])
            : part.label,
          amount: part.spent.toFixed(2),
        })),
      },
    ];
  });
}

export function formatUsageReminder(
  reminder: UsageReminder,
  t: UsageTranslator,
  language = "zh",
): string {
  return t(`usage.reminders.${reminder.currency}`, {
    total: money(reminder.total, reminder.currency, language),
    line: reminderLine(reminder.line, reminder.currency, language),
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
