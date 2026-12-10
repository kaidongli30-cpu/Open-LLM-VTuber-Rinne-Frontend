import type { FirstRunState } from '../../../../shared/first-run';

export function bytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  const index = Math.min(3, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / (1024 ** index)).toFixed(index ? 1 : 0)} ${units[index]}`;
}

export function remainingMinutes(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60));
}

export function showDownloadRate(state: FirstRunState): boolean {
  return state.phase === 'preparing' && state.activity === 'downloading'
    && state.progress.speed > 0 && state.progress.done < state.progress.total;
}
