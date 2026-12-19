import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { toaster } from '@/components/ui/toaster';
import { useMode } from '@/context/mode-context';
import { wsService } from '@/services/websocket-service';
import {
  claimUsageReminder, formatUsageReminder, reminderKey,
  type UsageTodayPayload,
} from '@/utils/usage-today-format';

interface UsageTodayContextValue {
  data: UsageTodayPayload | null;
  petReminder: string | null;
  refresh: () => void;
}

const UsageTodayContext = createContext<UsageTodayContextValue | null>(null);

export function UsageTodayProvider({ children }: { children: ReactNode }) {
  const { mode } = useMode();
  const { t, i18n } = useTranslation();
  const language = i18n?.resolvedLanguage ?? i18n?.language;
  const [data, setData] = useState<UsageTodayPayload | null>(null);
  const [petReminder, setPetReminder] = useState<string | null>(null);
  const seen = useRef(new Set<string>());
  const reminderTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRefreshes = useRef(new Set<ReturnType<typeof setTimeout>>());
  const lastPetDay = useRef<string | null>(null);

  const refresh = useCallback(() => {
    if (wsService.getCurrentState() === 'OPEN') {
      wsService.sendMessage({ type: 'fetch-usage-today' });
    }
  }, []);

  useEffect(() => {
    const messages = wsService.onMessage((message) => {
      if (message.type === 'usage-today') {
        const payload = message as unknown as UsageTodayPayload;
        if (typeof payload.day === 'string' && typeof payload.updated_at === 'string') {
          setData(payload);
        }
      } else if (message.type === 'conversation-chain-end') {
        const timer = setTimeout(() => {
          pendingRefreshes.current.delete(timer);
          refresh();
        }, 2000);
        pendingRefreshes.current.add(timer);
      }
    });
    const connection = wsService.onStateChange((state) => {
      if (state === 'OPEN') refresh();
      else if (state === 'CLOSED') setData(null);
    });
    refresh();
    const interval = setInterval(refresh, 60000);
    return () => {
      messages.unsubscribe();
      connection.unsubscribe();
      clearInterval(interval);
      pendingRefreshes.current.forEach(clearTimeout);
      pendingRefreshes.current.clear();
    };
  }, [refresh]);

  useEffect(() => {
    if (lastPetDay.current !== data?.day) {
      setPetReminder(null);
      if (reminderTimer.current) clearTimeout(reminderTimer.current);
      lastPetDay.current = data?.day ?? null;
    }
    const reminder = data?.reminder;
    if (!reminder || seen.current.has(reminderKey(reminder))) return undefined;
    const text = formatUsageReminder(reminder, (key, values) => String(t(key, values)), language);
    let retry: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      if (seen.current.has(reminderKey(reminder))) return;
      if (mode === 'pet') {
        const panel = (window as unknown as { inputSubtitle?: { open?: () => void } }).inputSubtitle;
        // The real panel registers this controller after mounting. Do not ack
        // until it can actually be opened; never manufacture an Electron API.
        if (typeof panel?.open !== 'function') {
          retry = setTimeout(show, 100);
          return;
        }
        panel.open();
        setPetReminder(text);
        if (reminderTimer.current) clearTimeout(reminderTimer.current);
        reminderTimer.current = setTimeout(() => setPetReminder(null), 10000);
      } else {
        toaster.create({ id: `usage-today-${reminder.day}-${reminder.currency}`, title: text, type: 'warning', duration: 8000 });
      }
      if (claimUsageReminder(reminder, seen.current)) {
        wsService.sendMessage({ type: 'usage-reminder-seen', day: reminder.day, currency: reminder.currency });
      }
    };
    // Chakra's toaster flushes synchronously. Schedule outside React's effect
    // lifecycle so the actual browser does not emit a flushSync warning.
    retry = setTimeout(show, 0);
    return () => { if (retry) clearTimeout(retry); };
  }, [data, mode, t, language]);

  useEffect(() => () => {
    if (reminderTimer.current) clearTimeout(reminderTimer.current);
  }, []);

  const value = useMemo(() => ({ data, petReminder, refresh }), [data, petReminder, refresh]);
  return <UsageTodayContext.Provider value={value}>{children}</UsageTodayContext.Provider>;
}

export function useUsageToday() {
  const value = useContext(UsageTodayContext);
  if (!value) throw new Error('UsageTodayProvider is required');
  return value;
}
