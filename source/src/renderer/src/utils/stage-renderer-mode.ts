import { useSyncExternalStore } from 'react';

export type StageRendererMode = 'checking' | 'live2d' | 'rinne' | 'rinne-spirit';

let rendererMode: StageRendererMode = 'checking';
const listeners = new Set<() => void>();

export function getStageRendererMode(): StageRendererMode {
  return rendererMode;
}

export function setStageRendererMode(mode: StageRendererMode): void {
  if (mode === rendererMode) return;
  rendererMode = mode;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useStageRendererMode(): StageRendererMode {
  return useSyncExternalStore(subscribe, getStageRendererMode, () => 'checking');
}
