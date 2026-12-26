import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { wsService } from '@/services/websocket-service';
import { SettingsClient, type KeyTestTarget } from '@/utils/settings-api-state';
import { useStageRendererMode } from '@/utils/stage-renderer-mode';

function useClient() {
  const [, update] = useState(0);
  const client = useMemo(() => new SettingsClient(wsService, () => update((v) => v + 1)), []);
  const rendererMode = useStageRendererMode();
  useEffect(() => { client.start(); return () => client.dispose(); }, [client]);
  return {
    snapshot: client.snapshot, phase: client.phase, error: client.error, draft: client.draft,
    saving: client.saving, testResults: client.testResults, rendererMode,
    setField: (name: string, value: unknown) => client.setField(name, value),
    value: (name: string) => client.value(name), testKey: (target: KeyTestTarget) => client.testKey(target),
    reload: () => client.reload(), save: () => client.save(),
    allowListening: (noPrompt: boolean, language: string) => client.allowListening(noPrompt, language),
  };
}
const Context = createContext<ReturnType<typeof useClient> | null>(null);
export type SettingsApiAdapter = ReturnType<typeof useClient>;
function ConnectedProvider({ children }: { children: ReactNode }) {
  const client = useClient();
  return <Context.Provider value={client}>{children}</Context.Provider>;
}
/** An injected adapter never creates or starts the backend SettingsClient. */
export function SettingsApiProvider({ children, adapter }: { children: ReactNode; adapter?: SettingsApiAdapter }) {
  return adapter ? <Context.Provider value={adapter}>{children}</Context.Provider>
    : <ConnectedProvider>{children}</ConnectedProvider>;
}
export function useSettingsApi() {
  const client = useContext(Context);
  if (!client) throw new Error('SettingsApiProvider is required');
  return client;
}
