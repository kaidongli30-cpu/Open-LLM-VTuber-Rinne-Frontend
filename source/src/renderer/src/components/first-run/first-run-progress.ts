import type { FirstRunState } from '../../../../shared/first-run';

export function remainingMinutes(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60));
}

export function showDownloadRate(state: FirstRunState): boolean {
  return state.phase === 'preparing' && state.activity === 'downloading'
    && state.progress.speed > 0 && state.progress.done < state.progress.total;
}
