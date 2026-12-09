import { css } from '@emotion/react';

const isElectron = window.api !== undefined;

const commonStyles = {
  scrollbar: {
    '&::-webkit-scrollbar': {
      width: '4px',
    },
    '&::-webkit-scrollbar-track': {
      bg: 'rinne.panel',
      borderRadius: 'rinne.pill',
    },
    '&::-webkit-scrollbar-thumb': {
      bg: 'rinne.muted',
      borderRadius: 'rinne.pill',
    },
  },
  panel: {
    border: '1px solid',
    borderColor: 'rinne.line',
    borderRadius: 'rinne.card',
    bg: 'rinne.surface',
  },
  title: {
    fontSize: 'lg',
    fontFamily: 'heading',
    fontWeight: '600',
    color: 'rinne.ink',
    mb: 4,
  },
};

export const sidebarStyles = {
  sidebar: {
    container: (isCollapsed: boolean) => ({
      position: 'absolute' as const,
      left: 0,
      top: 0,
      height: '100%',
      width: '440px',
      bg: 'rinne.panel',
      color: 'rinne.ink',
      fontFamily: 'body',
      transform: isCollapsed
        ? 'translateX(calc(-100% + 24px))'
        : 'translateX(0)',
      transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
      display: 'flex',
      flexDirection: 'column' as const,
      gap: 4,
      overflow: isCollapsed ? 'visible' : 'hidden',
      pb: '4',
    }),
    toggleButton: {
      position: 'absolute',
      right: 0,
      top: 0,
      width: '24px',
      height: '100%',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      cursor: 'pointer',
      color: 'rinne.muted',
      _hover: { color: 'rinne.ink' },
      bg: 'transparent',
      transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
      zIndex: 1,
    },
    content: {
      flex: 1,
      width: '100%',
      display: 'flex',
      flexDirection: 'column' as const,
      gap: 4,
      overflow: 'hidden',
    },
    header: {
      width: '100%',
      display: 'flex',
      alignItems: 'center',
      gap: 1,
      p: 2,
    },
  },

  chatHistoryPanel: {
    container: {
      flex: 1,
      overflow: 'hidden',
      px: 4,
      display: 'flex',
      flexDirection: 'column',
    },
    title: commonStyles.title,
    messageList: {
      ...commonStyles.panel,
      p: 4,
      width: '97%',
      flex: 1,
      overflowY: 'auto',
      css: {
        ...commonStyles.scrollbar,
        scrollPaddingBottom: '1rem',
      },
      display: 'flex',
      flexDirection: 'column',
      gap: 2,
    },
  },

  systemLogPanel: {
    container: {
      width: '100%',
      overflow: 'hidden',
      px: 4,
      minH: '200px',
      marginTop: 'auto',
    },
    title: commonStyles.title,
    logList: {
      ...commonStyles.panel,
      p: 4,
      height: '200px',
      overflowY: 'auto',
      fontFamily: 'body',
      css: commonStyles.scrollbar,
    },
    entry: {
      p: 2,
      borderRadius: 'rinne.control',
      _hover: {
        bg: 'rinne.blush',
      },
    },
  },

  chatBubble: {
    container: {
      display: 'flex',
      position: 'relative',
      _hover: {
        bg: 'rinne.blush',
      },
      py: 1,
      px: 2,
      borderRadius: 'rinne.control',
    },
    message: {
      maxW: '90%',
      bg: 'transparent',
      p: 2,
    },
    text: {
      fontSize: 'xs',
      color: 'rinne.ink',
    },
    dot: {
      position: 'absolute',
      w: '2',
      h: '2',
      borderRadius: 'rinne.pill',
      bg: 'rinne.ink',
      top: '2',
    },
  },

  historyDrawer: {
    listContainer: {
      flex: 1,
      overflowY: 'auto',
      px: 4,
      py: 2,
      css: commonStyles.scrollbar,
    },
    historyItem: {
      mb: 4,
      p: 3,
      borderRadius: 'rinne.control',
      bg: 'rinne.blush',
      cursor: 'pointer',
      transition: 'all 0.2s',
      _hover: {
        bg: 'rinne.panel',
      },
    },
    historyItemSelected: {
      bg: 'rinne.blush',
      borderLeft: '3px solid',
      borderColor: 'rinne.accent',
    },
    historyHeader: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      mb: 2,
    },
    timestamp: {
      fontSize: 'sm',
      color: 'rinne.muted',
      fontFamily: 'body',
    },
    deleteButton: {
      variant: 'ghost' as const,
      colorPalette: 'accent' as const,
      size: 'sm' as const,
      color: 'rinne.accent',
      opacity: 1,
      _hover: {
        opacity: 1,
        bg: 'rinne.line',
      },
    },
    messagePreview: {
      fontSize: 'sm',
      color: 'rinne.ink',
      noOfLines: 2,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    },
    drawer: {
      content: {
        background: 'var(--chakra-colors-rinne-bg)',
        color: 'var(--chakra-colors-rinne-ink)',
        maxWidth: '440px',
        marginTop: isElectron ? '30px' : '0',
        height: isElectron ? 'calc(100vh - 30px)' : '100vh',
      },
      title: {
        color: 'var(--chakra-colors-rinne-ink)',
        fontFamily: 'var(--chakra-fonts-heading)',
        fontWeight: 600,
      },
      closeButton: {
        color: 'var(--chakra-colors-rinne-accent)',
      },
      actionButton: {
        color: 'rinne.accent',
        borderColor: 'rinne.line',
        borderRadius: 'rinne.control',
        _hover: { bg: 'rinne.blush' },
        variant: 'outline' as const,
      },
    },
  },

  cameraPanel: {
    container: {
      width: '97%',
      overflow: 'hidden',
      px: 4,
      minH: '240px',
    },
    header: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      mb: 4,
    },
    title: commonStyles.title,
    videoContainer: {
      ...commonStyles.panel,
      color: 'rinne.ink',
      width: '100%',
      height: '240px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
      transition: 'all 0.2s',
    },
    video: {
      width: '100%',
      height: '100%',
      objectFit: 'cover' as const,
      transform: 'scaleX(-1)',
      borderRadius: 'var(--chakra-radii-rinne-control)',
      display: 'block',
    } as const,
  },

  screenPanel: {
    container: {
      width: '97%',
      overflow: 'hidden',
      px: 4,
      minH: '240px',
    },
    header: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      mb: 4,
    },
    title: commonStyles.title,
    screenContainer: {
      ...commonStyles.panel,
      color: 'rinne.ink',
      width: '100%',
      height: '240px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
      transition: 'all 0.2s',
    },
    video: {
      width: '100%',
      height: '100%',
      objectFit: 'cover' as const,
      borderRadius: 'var(--chakra-radii-rinne-control)',
      display: 'block',
    } as const,
  },

  // Add Browser Panel Styles
  browserPanel: {
    container: {
      width: '97%',
      overflow: 'hidden',
      px: 4,
      minH: '240px',
    },
    header: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      mb: 4,
    },
    title: commonStyles.title,
    browserContainer: {
      ...commonStyles.panel,
      color: 'rinne.ink',
      width: '100%',
      height: '240px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
      transition: 'all 0.2s',
      cursor: 'pointer',
      _hover: {
        bg: 'rinne.panel',
      },
    },
    iframe: {
      width: '100%',
      height: '100%',
      border: 'none',
      borderRadius: 'var(--chakra-radii-rinne-control)',
    } as const,
  },

  bottomTab: {
    container: {
      width: '97%',
      px: 4,
      position: 'relative' as const,
      zIndex: 0,
    },
    tabs: {
      width: '100%',
      bg: 'rinne.blush',
      borderRadius: 'rinne.card',
      p: '1',
    },
    list: {
      borderBottom: 'none',
      gap: '2',
    },
    trigger: {
      boxShadow: 'inset 0 0 0 1px var(--chakra-colors-rinne-line)',
      color: 'rinne.muted',
      display: 'flex',
      alignItems: 'center',
      gap: 2,
      px: 3,
      py: 2,
      borderRadius: 'rinne.control',
      _hover: {
        color: 'rinne.ink',
        bg: 'rinne.blush',
      },
      _selected: {
        color: 'rinne.accent',
        bg: 'rinne.blush',
      },
    },
  },

  groupDrawer: {
    section: {
      mb: 6,
    },
    sectionTitle: {
      fontSize: 'lg',
      fontFamily: 'heading',
      fontWeight: '600',
      color: 'rinne.ink',
      mb: 3,
    },
    inviteBox: {
      display: 'flex',
      gap: 2,
    },
    input: {
      bg: 'rinne.surface',
      border: 'none',
      boxShadow: 'inset 0 0 0 1px var(--chakra-colors-rinne-line-strong)',
      borderRadius: 'rinne.control',
      color: 'rinne.ink',
      _placeholder: {
        color: 'rinne.muted',
      },
    },
    memberList: {
      display: 'flex',
      flexDirection: 'column',
      gap: 2,
    },
    memberItem: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      p: 2,
      borderRadius: 'rinne.control',
      bg: 'rinne.panel',
    },
    memberText: {
      color: 'rinne.ink',
      fontSize: 'sm',
    },
    removeButton: {
      size: 'sm',
      color: 'rinne.accent',
      bg: 'transparent',
      _hover: {
        bg: 'rinne.line',
      },
    },
    button: {
      color: 'rinne.surface',
      bg: 'rinne.accent',
      borderRadius: 'rinne.control',
      _hover: {
        bg: 'rinne.accentHover',
      },
    },
    clipboardButton: {
      color: 'rinne.ink',
      bg: 'transparent',
      _hover: {
        bg: 'rinne.line',
      },
      size: 'sm',
    },
  },

  // Add styles for the Tool Call Indicator
  toolCallIndicator: {
    container: {
      pl: '44px', // Indent to align with message content (avatar width + gap)
      my: '1', // Reduced vertical margin (e.g., 4px if theme space 1 = 4px)
      gap: 2,
      width: '100%',
      minHeight: '24px', // Ensure minimum height
      display: 'flex', // Ensure display is flex
      alignItems: 'center', // Keep vertical alignment
      justifyContent: 'center', // Center items horizontally
    },
    icon: {
      color: 'rinne.accent',
      boxSize: '14px',
    },
    text: {
      fontSize: 'xs',
      color: 'rinne.muted',
      fontStyle: 'italic',
    },
    spinner: {
      size: 'xs',
      color: 'rinne.accent',
      ml: 0,
    },
    completedIcon: {
      color: 'rinne.ok',
      boxSize: '14px',
      ml: 0,
    },
    errorIcon: {
      color: 'rinne.accent',
      boxSize: '14px',
      ml: 0,
    },
  },
};

export const chatPanelStyles = css`
  .cs-message-list {
    background: var(--chakra-colors-rinne-panel) !important;
    padding: var(--chakra-space-4);
  }
  
  .cs-message {
    margin: 12px 0;
    // padding-top: 20px !important;
  }

  .cs-message__content {
    background-color: var(--chakra-colors-rinne-surface) !important;
    border-radius: var(--chakra-radii-rinne-bubble) !important;
    border-bottom-left-radius: var(--chakra-radii-rinne-bubble-tail) !important;
    box-shadow: inset 0 0 0 1px var(--chakra-colors-rinne-line);
    padding: 8px !important;
    color: var(--chakra-colors-rinne-ink) !important;
    font-size: 0.95rem !important;
    line-height: 1.5 !important;
    margin-top: 4px !important;
  }

  .cs-message__text {
    padding: 8px 0 !important;
  }

  .cs-message--outgoing .cs-message__content {
    background-color: var(--chakra-colors-rinne-cream) !important;
    border-bottom-left-radius: var(--chakra-radii-rinne-bubble) !important;
    border-bottom-right-radius: var(--chakra-radii-rinne-bubble-tail) !important;
    box-shadow: none;
  }

  .cs-chat-container {
    background: transparent !important;
    border: 1px solid var(--chakra-colors-rinne-line);
    border-radius: var(--chakra-radii-rinne-card);
    padding: var(--chakra-space-2);
  }

  .cs-main-container {
    border: none !important;
    background: transparent !important;
    width: calc(100% - 24px) !important;
    margin-left: 0 !important;
  }

  .cs-message__sender {
    position: absolute !important;
    top: 0 !important;
    left: 36px !important;
    font-size: 0.875rem !important;
    font-weight: 600 !important;
    font-family: var(--chakra-fonts-heading) !important;
    color: var(--chakra-colors-rinne-ink) !important;
  }

  .cs-message__content-wrapper {
    max-width: 80%;
    margin: 0 8px;
  }

  .cs-avatar {
    box-shadow: 0 0 0 2px var(--chakra-colors-rinne-hair);
    background-color: var(--chakra-colors-rinne-blush) !important;
    color: var(--chakra-colors-rinne-accent) !important;
    width: 28px !important;
    height: 28px !important;
    font-size: 14px !important;
    display: flex !important;
    align-items: center !important;
    justify-content: center !important;
    border-radius: 50% !important;
  }

  .cs-message--outgoing .cs-avatar {
    box-shadow: inset 0 0 0 2px var(--chakra-colors-rinne-hair);
    background-color: var(--chakra-colors-rinne-blush) !important;
  }

  .cs-message__header {
    display: block !important;
    visibility: visible !important;
    opacity: 1 !important;
  }
`;
