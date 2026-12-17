import type { TFunction } from 'i18next';

export function outfitLabel(t: TFunction, language: string | undefined, profileId: string, original: string): string {
  if (language?.split(/[-_]/u)[0] === 'zh') return original;
  return t(`outfitNames.${profileId}`, { defaultValue: '', nsSeparator: false }) || original;
}
