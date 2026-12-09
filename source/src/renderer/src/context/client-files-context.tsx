import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import { wsService } from '@/services/websocket-service';
import { ClientFilesStore } from '@/utils/client-files-state';

interface FilesValue { store: ClientFilesStore; version: number }

const Context = createContext<FilesValue | null>(null);

/**
 * One store per settings window; closing the window drops staged changes.
 * `request` opens a page (and a memory day) from outside; a new nonce opens
 * it again. A refused save also jumps to the page that needs fixing.
 */
export function useSettingsFiles<P extends string>(request?: { page: P; day?: string; nonce: number } | null) {
  const [version, setVersion] = useState(0);
  const store = useMemo(() => new ClientFilesStore(wsService, () => setVersion((value) => value + 1), request?.day), []);
  useEffect(() => { store.start(); return () => store.dispose(); }, [store]);
  const counter = useRef(0);
  const [jump, setJump] = useState<{ page: P | 'memory' | 'library'; nonce: number } | null>(
    request ? { page: request.page, nonce: 0 } : null,
  );
  useEffect(() => {
    if (!request) return;
    if (request.day) store.focusDay(request.day);
    counter.current += 1;
    setJump({ page: request.page, nonce: counter.current });
  }, [request?.nonce]);
  const showProblem = useCallback((section: 'memory' | 'library') => {
    counter.current += 1;
    setJump({ page: section, nonce: counter.current });
  }, []);
  return { store, version, jump, showProblem };
}

/** Gives the memory and library pages the window's store. */
export function ClientFilesScope({ files, children }: { files: FilesValue; children: ReactNode }) {
  const value = useMemo(() => ({ store: files.store, version: files.version }), [files.store, files.version]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useClientFiles() {
  const value = useContext(Context);
  if (!value) throw new Error('ClientFilesScope is required');
  return value.store;
}
