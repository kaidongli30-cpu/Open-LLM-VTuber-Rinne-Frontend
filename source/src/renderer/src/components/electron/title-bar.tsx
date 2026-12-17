import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { Box, IconButton } from '@chakra-ui/react';
import {
  FiMinus, FiMaximize2, FiMinimize2, FiX, FiChevronsDown,
} from 'react-icons/fi';
import { layoutStyles } from '@/layout';

const APP_TITLE = "Rinne's Eden";

function TitleBar(): JSX.Element {
  const { t } = useTranslation();
  const [isMaximized, setIsMaximized] = useState(false);
  const [isFullScreen, setIsFullScreen] = useState(false);
  const isMac = window.electron?.process.platform === 'darwin';

  useEffect(() => {
    const handleMaximizeChange = (_event: any, maximized: boolean) => {
      setIsMaximized(maximized);
    };

    const handleFullScreenChange = (_event: any, fullScreen: boolean) => {
      setIsFullScreen(fullScreen);
    };

    window.electron?.ipcRenderer.on('window-maximized-change', handleMaximizeChange);
    window.electron?.ipcRenderer.on('window-fullscreen-change', handleFullScreenChange);

    return () => {
      window.electron?.ipcRenderer.removeAllListeners('window-maximized-change');
      window.electron?.ipcRenderer.removeAllListeners('window-fullscreen-change');
    };
  }, []);

  const handleMaximizeClick = () => {
    if (isFullScreen) {
      window.electron?.ipcRenderer.send('window-unfullscreen');
    } else {
      window.electron?.ipcRenderer.send('window-maximize');
    }
  };

  const getButtonLabel = () => {
    if (isFullScreen) return t('interfaceControls.fullScreenExit');
    if (isMaximized) return t('interfaceControls.restore');
    return t('interfaceControls.maximize');
  };

  const getButtonIcon = () => {
    if (isFullScreen) return <FiChevronsDown />;
    if (isMaximized) return <FiMinimize2 />;
    return <FiMaximize2 />;
  };

  if (isMac) {
    return (
      <Box {...layoutStyles.macTitleBar}>
        <Box {...layoutStyles.titleBarTitle}>
          {APP_TITLE}
        </Box>
      </Box>
    );
  }

  return (
    <Box {...layoutStyles.windowsTitleBar}>
      <Box {...layoutStyles.titleBarTitle}>
        {APP_TITLE}
      </Box>
      <Box {...layoutStyles.titleBarButtons}>
        <IconButton
          {...layoutStyles.titleBarButton}
          onClick={() => window.electron?.ipcRenderer.send('window-minimize')}
          aria-label={t('interfaceControls.minimize')}
        >
          <FiMinus />
        </IconButton>
        <IconButton
          {...layoutStyles.titleBarButton}
          onClick={handleMaximizeClick}
          aria-label={getButtonLabel()}
        >
          {getButtonIcon()}
        </IconButton>
        <IconButton
          {...layoutStyles.closeButton}
          onClick={() => window.electron?.ipcRenderer.send('window-close')}
          aria-label={t('interfaceControls.close')}
        >
          <FiX />
        </IconButton>
      </Box>
    </Box>
  );
}

export default TitleBar;
