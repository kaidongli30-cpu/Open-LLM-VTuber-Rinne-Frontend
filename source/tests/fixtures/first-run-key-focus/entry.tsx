// The real first-run window over a fake main process, for MON-277.
import { createRoot } from 'react-dom/client';
import '@/i18n';
import { Provider } from '@/components/ui/provider';
import { FirstRunWindow } from '@/components/first-run/first-run-window';
import type { FirstRunState, RinneFirstRunApi } from '../../../src/shared/first-run';

let revision = 1;
let listener: ((state: FirstRunState) => void) | undefined;

/** A download in progress: every push moves the bar, like the real controller. */
const state = (): FirstRunState => ({
  revision,
  phase: 'preparing',
  root: 'G:/fixture',
  existingConfig: false,
  initStarted: false,
  key: { filled: false },
  model: null,
  progress: { done: revision, total: 100000, speed: 1, eta: 99999 },
  item: 'python',
  activity: 'downloading',
  background: null,
  repairing: false,
  error: null,
});

const api: RinneFirstRunApi = {
  initialMode: true,
  getState: async () => state(),
  onState: (next) => {
    listener = next;
    return () => {
      listener = undefined;
    };
  },
  saveKey: async () => ({ ok: true }),
  testKey: async () => ({ status: 'ok' }),
  pickFolder: async () => ({ ok: true }),
  retry: async () => ({ ok: true }),
  meet: async () => ({ ok: true }),
};

Object.assign(window, {
  pushFirstRunState: () => {
    revision += 1;
    listener?.(state());
  },
});

createRoot(document.getElementById('root')!).render(
  <Provider>
    <FirstRunWindow api={api} />
  </Provider>,
);
