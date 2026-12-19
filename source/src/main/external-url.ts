import { KO_FI_URL } from '../shared/support-url';

export function isAllowedExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.replace(/\.$/, '').toLowerCase() === 'ko-fi.com') return url === KO_FI_URL;
    return ['http:', 'https:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}
