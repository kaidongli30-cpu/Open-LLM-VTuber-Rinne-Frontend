import { SystemStyleObject } from '@chakra-ui/react';

export const inputSubtitleStyles = {
  container: {
    display: 'flex',
    alignItems: 'flex-end',
    justifyContent: 'center',
    maxW: 'fit-content',
    position: 'absolute' as const,
    bottom: '120px',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 1000,
    userSelect: 'none',
    willChange: 'transform',
    padding: 0,
  },

  box: {
    w: '400px',
    rounded: '22px',
    overflow: 'hidden',
    boxShadow: '0 8px 28px rgba(178,58,78,0.14)',
    bg: 'rinne.surface/90',
    fontFamily: 'body',
    backdropFilter: 'blur(8px)',
    css: { WebkitUserSelect: 'none' },
  },

  messageStack: {
    p: '3',
    gap: 1,
    alignItems: 'stretch',
    justify: 'flex-end',
  },

  messageText: {
    color: 'rinne.ink',
    fontSize: 'sm',
    lineHeight: '1.5',
    transition: 'all 0.3s',
  },

  statusBox: {
    bg: 'transparent',
    p: '3',
    borderTop: '1px',
    borderColor: 'rinne.line',
  },

  statusText: {
    fontSize: 'xs',
    color: 'inherit',
    transition: 'all 0.3s',
  },

  iconButton: {
    size: 'xs',
    variant: 'ghost',
    boxShadow: 'inset 0 0 0 1px var(--chakra-colors-rinne-line)',
    color: 'rinne.accent',
    borderRadius: 'rinne.pill',
    _hover: { bg: 'rinne.blush' },
  },

  inputBox: {
    bg: 'transparent',
    borderTop: '1px',
    borderColor: 'rinne.line',
  },

  draggableContainer: (isDragging: boolean): SystemStyleObject => ({
    cursor: isDragging ? 'grabbing' : 'grab',
    transition: isDragging ? 'none' : 'transform 0.1s ease',
    _active: { cursor: 'grabbing' },
  }),

  closeButton: {
    position: 'absolute' as const,
    top: 0,
    right: 0,
    size: '2xs',
    minW: '6',
    height: '6',
    padding: 0,
    variant: 'ghost',
    color: 'rinne.muted',
    bg: 'transparent',
    _hover: {
      bg: 'rinne.blush',
      color: 'rinne.accent',
    },
    zIndex: 10,
  },
} as const;
