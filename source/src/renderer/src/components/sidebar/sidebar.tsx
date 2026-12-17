/* eslint-disable react/require-default-props */
import { Box, Button, Menu } from '@chakra-ui/react';
import {
  FiSettings, FiClock, FiPlus, FiChevronLeft, FiLayers, FiSun, FiMoon, FiMonitor
} from 'react-icons/fi';
import { memo } from 'react';
import { useTheme } from 'next-themes';
import { sidebarStyles } from './sidebar-styles';
import { useTranslation } from 'react-i18next';
import ChatHistoryPanel from './chat-history-panel';
import BottomTab from './bottom-tab';
import HistoryDrawer from './history-drawer';
import { useSidebar } from '@/hooks/sidebar/use-sidebar';
import { ModeType } from '@/context/mode-context';

// Type definitions
interface SidebarProps {
  isCollapsed?: boolean
  onToggle: () => void
  onSettingsOpen: () => void
}

interface HeaderButtonsProps {
  onSettingsOpen: () => void
  onNewHistory: () => void
  setMode: (mode: ModeType) => void
  currentMode: 'window' | 'pet'
  isElectron: boolean
}

// Reusable components
const ToggleButton = memo(({ isCollapsed, onToggle }: {
  isCollapsed: boolean
  onToggle: () => void
}) => (
  <Box
    {...sidebarStyles.sidebar.toggleButton}
    style={{
      transform: isCollapsed ? 'rotate(180deg)' : 'rotate(0deg)',
    }}
    onClick={onToggle}
  >
    <FiChevronLeft />
  </Box>
));

ToggleButton.displayName = 'ToggleButton';

const ModeMenu = memo(({ setMode, currentMode, isElectron }: {
  setMode: (mode: ModeType) => void
  currentMode: ModeType
  isElectron: boolean
}) => {
  const { t } = useTranslation();
  return (
    <Menu.Root>
      <Menu.Trigger as={Button} bg="rinne.surface" color="rinne.accent" border="1px solid" borderColor="rinne.line" borderRadius="rinne.control" _hover={{ bg: 'rinne.blush' }} aria-label={t('interfaceControls.modeMenu')} title={t('interfaceControls.changeMode')}>
        <FiLayers />
      </Menu.Trigger>
      <Menu.Positioner>
        <Menu.Content bg="rinne.surface" color="rinne.ink" borderColor="rinne.line" borderRadius="rinne.control">
          <Menu.RadioItemGroup value={currentMode}>
            <Menu.RadioItem _highlighted={{ bg: 'rinne.blush' }} _checked={{ color: 'rinne.accent' }} value="window" onClick={() => setMode('window')}>
              <Menu.ItemIndicator />
              {t('interfaceControls.liveMode')}
            </Menu.RadioItem>
            <Menu.RadioItem
              value="pet"
              _highlighted={{ bg: 'rinne.blush' }} _checked={{ color: 'rinne.accent' }}
              onClick={() => {
                if (isElectron) {
                  setMode('pet');
                }
              }}
              disabled={!isElectron}
              title={!isElectron ? t('interfaceControls.petModeDesktopTip') : undefined}
            >
              <Menu.ItemIndicator />
              {t('interfaceControls.petMode')}
            </Menu.RadioItem>
          </Menu.RadioItemGroup>
        </Menu.Content>
      </Menu.Positioner>
    </Menu.Root>
  );
});

ModeMenu.displayName = 'ModeMenu';

const appearanceOptions = [
  { value: 'light', label: 'common.themeLight', Icon: FiSun },
  { value: 'dark', label: 'common.themeDark', Icon: FiMoon },
  { value: 'system', label: 'common.themeSystem', Icon: FiMonitor },
];

function AppearanceMenu() {
  const { t } = useTranslation();
  const { theme, setTheme } = useTheme();
  const selected = appearanceOptions.find((option) => option.value === theme) ?? appearanceOptions[0];
  const { Icon } = selected;
  return (
    <Menu.Root lazyMount unmountOnExit>
      <Menu.Trigger as={Button}
        bg="rinne.surface" color="rinne.accent" border="1px solid" borderColor="rinne.line"
        borderRadius="rinne.control" _hover={{ bg: 'rinne.blush' }}
        aria-label={t('common.theme')} title={t('common.theme')}
      >
        <Icon />
      </Menu.Trigger>
      <Menu.Positioner>
        <Menu.Content bg="rinne.surface" color="rinne.ink" borderColor="rinne.line" borderRadius="rinne.control">
          <Menu.RadioItemGroup value={selected.value} onValueChange={({ value }) => setTheme(value)}>
            {appearanceOptions.map(({ value, label, Icon: OptionIcon }) => (
              <Menu.RadioItem key={value} value={value}
                _highlighted={{ bg: 'rinne.blush' }} _checked={{ color: 'rinne.accent' }}
              >
                <OptionIcon aria-hidden="true" />
                <Box flex="1">{t(label)}</Box>
                <Menu.ItemIndicator />
              </Menu.RadioItem>
            ))}
          </Menu.RadioItemGroup>
        </Menu.Content>
      </Menu.Positioner>
    </Menu.Root>
  );
}

const HeaderButtons = memo(({ onSettingsOpen, onNewHistory, setMode, currentMode, isElectron }: HeaderButtonsProps) => {
  const { t } = useTranslation();
  return (
  <Box display="flex" gap={1}>
    <Button aria-label={t('common.settings')} bg="rinne.surface" color="rinne.accent" border="1px solid" borderColor="rinne.line" borderRadius="rinne.control" _hover={{ bg: 'rinne.blush' }} onClick={onSettingsOpen}>
      <FiSettings />
    </Button>

    <AppearanceMenu />

    <HistoryDrawer>
      <Button bg="rinne.surface" color="rinne.accent" border="1px solid" borderColor="rinne.line" borderRadius="rinne.control" _hover={{ bg: 'rinne.blush' }}>
        <FiClock />
      </Button>
    </HistoryDrawer>

    <Button bg="rinne.surface" color="rinne.accent" border="1px solid" borderColor="rinne.line" borderRadius="rinne.control" _hover={{ bg: 'rinne.blush' }} onClick={onNewHistory}>
      <FiPlus />
    </Button>

    <ModeMenu setMode={setMode} currentMode={currentMode} isElectron={isElectron} />
  </Box>
  );
});

HeaderButtons.displayName = 'HeaderButtons';

const SidebarContent = memo(({ 
  onSettingsOpen, 
  onNewHistory, 
  setMode, 
  currentMode,
  isElectron
}: HeaderButtonsProps) => (
  <Box {...sidebarStyles.sidebar.content}>
    <Box {...sidebarStyles.sidebar.header}>
      <HeaderButtons
        onSettingsOpen={onSettingsOpen}
        onNewHistory={onNewHistory}
        setMode={setMode}
        currentMode={currentMode}
        isElectron={isElectron}
      />
    </Box>
    <ChatHistoryPanel />
    <BottomTab />
  </Box>
));

SidebarContent.displayName = 'SidebarContent';

// Main component
function Sidebar({ isCollapsed = false, onToggle, onSettingsOpen }: SidebarProps): JSX.Element {
  const {
    createNewHistory,
    setMode,
    currentMode,
    isElectron,
  } = useSidebar();

  return (
    <Box {...sidebarStyles.sidebar.container(isCollapsed)}>
      <ToggleButton isCollapsed={isCollapsed} onToggle={onToggle} />

      {!isCollapsed && (
        <SidebarContent
          onSettingsOpen={onSettingsOpen}
          onNewHistory={createNewHistory}
          setMode={setMode}
          currentMode={currentMode}
          isElectron={isElectron}
        />
      )}

    </Box>
  );
}

export default Sidebar;
