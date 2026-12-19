import { createSystem, defaultConfig } from '@chakra-ui/react';

const palette = (day: string, night: string) => ({ value: { base: day, _dark: night } });

export const rinneSystem = createSystem(defaultConfig, {
  globalCss: {
    html: {
      bg: 'transparent',
      colorPalette: 'accent',
    },
    // Scope the agreed amber colors to our usage warning; other toasts keep
    // their existing appearance. The stock warning uses white on orange.
    '[data-scope="toast"][data-part="root"][id^="toast:usage-today-"]': {
      background: 'var(--chakra-colors-rinne-warn-bg) !important',
      color: 'var(--chakra-colors-rinne-warn) !important',
      '& [data-part="indicator"]': {
        color: 'var(--chakra-colors-rinne-warn) !important',
      },
    },
  },
  theme: {
    tokens: {
      fonts: {
        body: { value: "var(--rinne-quote-prefix,) 'Noto Sans SC Variable', 'Microsoft YaHei', sans-serif" },
        heading: { value: "var(--rinne-quote-prefix,) 'Noto Serif SC Variable', 'Noto Sans SC Variable', serif" },
      },
      radii: {
        rinne: {
          card: { value: '20px' },
          control: { value: '14px' },
          bubble: { value: '18px' },
          bubbleTail: { value: '6px' },
          pill: { value: '999px' },
        },
      },
    },
    semanticTokens: {
      gradients: {
        rinne: {
          stage: palette(
            'linear-gradient(to bottom, #F6B4CB, #F9C6C4, #FBD9B4)',
            'linear-gradient(to bottom, #252035, #38263C, #513444)',
          ),
        },
      },
      colors: {
        rinne: {
          bg: palette('#FFF8F4', '#1E1923'),
          panel: palette('#FFF1EF', '#29212F'),
          surface: palette('#FFFFFF', '#332938'),
          line: palette('#F3D6DB', '#59465D'),
          lineStrong: palette('#EBC3CB', '#775E7C'),
          blush: palette('#FCE1E6', '#483147'),
          hair: palette('#F4B3C2', '#A56786'),
          accent: palette('#B23A4E', '#F1A9C0'),
          // 「凛祢的乐园」主题的樱花粉，2026-11-14 选定，2026-11-28 指定用于「改」字。
          pink: palette('#D97AA5', '#F08AAE'),
          accentHover: palette('#8E2A3C', '#FFC4D5'),
          cream: palette('#F9E3C4', '#554138'),
          ink: palette('#4A2A33', '#F7EAF0'),
          muted: palette('#7C5560', '#CEB5C7'),
          ok: palette('#2F7A58', '#9BDBB7'),
          warn: palette('#8A5300', '#FFD99A'),
          warnBg: palette('#FFF1D6', '#4D3629'),
        },
        bg: {
          DEFAULT: { value: '{colors.rinne.bg}' },
          subtle: { value: '{colors.rinne.panel}' },
          muted: { value: '{colors.rinne.blush}' },
          emphasized: { value: '{colors.rinne.lineStrong}' },
          panel: { value: '{colors.rinne.surface}' },
          inverted: { value: '{colors.rinne.ink}' },
        },
        fg: {
          DEFAULT: { value: '{colors.rinne.ink}' },
          muted: { value: '{colors.rinne.muted}' },
          subtle: { value: '{colors.rinne.muted}' },
          inverted: { value: '{colors.rinne.surface}' },
        },
        border: {
          DEFAULT: { value: '{colors.rinne.line}' },
          muted: { value: '{colors.rinne.line}' },
          subtle: { value: '{colors.rinne.line}' },
          emphasized: { value: '{colors.rinne.lineStrong}' },
          inverted: { value: '{colors.rinne.accent}' },
        },
        accent: {
          contrast: { value: '{colors.rinne.surface}' },
          fg: { value: '{colors.rinne.accent}' },
          subtle: { value: '{colors.rinne.panel}' },
          muted: { value: '{colors.rinne.blush}' },
          emphasized: { value: '{colors.rinne.lineStrong}' },
          solid: { value: '{colors.rinne.accent}' },
          focusRing: { value: '{colors.rinne.accent}' },
        },
      },
    },
    recipes: {
      heading: {
        base: { fontFamily: 'heading', fontWeight: '600' },
      },
    },
  },
});
