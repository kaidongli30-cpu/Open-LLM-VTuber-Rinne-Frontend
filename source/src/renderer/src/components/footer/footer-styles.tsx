import { SystemStyleObject } from '@chakra-ui/react';

interface FooterStyles {
  container: (isCollapsed: boolean) => SystemStyleObject
  toggleButton: SystemStyleObject
  actionButton: SystemStyleObject
  sendButton: SystemStyleObject
  capsule: SystemStyleObject & { css?: SystemStyleObject }
  input: SystemStyleObject
}
interface AIIndicatorStyles {
  container: SystemStyleObject
  text: SystemStyleObject
}

export const footerStyles: { footer: FooterStyles; aiIndicator: AIIndicatorStyles } = {
  footer: {
    container: (isCollapsed) => ({
      bg: isCollapsed ? 'transparent' : 'rinne.bg',
      borderTopRadius: isCollapsed ? 'none' : 'rinne.card',
      fontFamily: 'body',
      position: 'relative',
      overflow: 'visible',
    }),
    toggleButton: {
      height: '24px',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      cursor: 'pointer', color: 'rinne.muted',
      _hover: { color: 'rinne.accent' }, bg: 'transparent',
      transition: 'transform 0.2s',
    },
    actionButton: {
      borderRadius: 'rinne.pill',
      width: '40px', height: '40px', minW: '40px', flexShrink: 0,
    },
    sendButton: {
      width: '40px', height: '40px', minW: '40px', flexShrink: 0,
      borderRadius: 'rinne.pill', bg: 'rinne.accent', color: 'rinne.surface',
      _hover: { bg: 'rinne.accentHover' },
    },
    capsule: {
      minH: '52px', width: '100%',
      p: '5px', gap: '1', alignItems: 'flex-end',
      border: '1px solid', borderColor: 'rinne.line',
      borderRadius: '26px', bg: 'rinne.surface',
      css: { '&:has(> textarea[data-multiline="true"])': { borderRadius: '16px' } },
    },
    input: {
      flex: 1, minW: '0', bg: 'transparent', color: 'rinne.ink',
      border: 'none', outline: 'none', boxShadow: 'none',
      borderRadius: '0', fontFamily: 'body', fontSize: '16px',
      lineHeight: '24px', minH: '24px', height: '24px',
      px: '2', py: '0', my: '8px', resize: 'none', overflowY: 'hidden',
      _placeholder: { color: 'rinne.muted', opacity: 1 },
      _focus: { outline: 'none', boxShadow: 'none' },
    },
  },
  aiIndicator: {
    container: {
      bg: 'rinne.surface/82', color: 'rinne.ink',
      borderRadius: 'rinne.pill', border: '1px solid', borderColor: 'rinne.line',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: '8px 16px', height: '38px', whiteSpace: 'nowrap',
      fontFamily: 'body', fontSize: '14px', fontWeight: 'medium',
    },
    text: { fontSize: '14px', lineHeight: '20px' },
  },
};
