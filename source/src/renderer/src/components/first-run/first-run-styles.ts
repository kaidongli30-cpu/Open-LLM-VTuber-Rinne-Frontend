export const actionStyle = {
  h: '40px', px: '16px', border: '0', borderRadius: 'rinne.control',
  bg: 'rinne.panel', color: 'rinne.accent', _hover: { bg: 'rinne.blush' },
} as const;

export const mainActionStyle = {
  ...actionStyle, bg: 'rinne.accent', color: 'rinne.surface', _hover: { bg: 'rinne.accentHover' },
} as const;
