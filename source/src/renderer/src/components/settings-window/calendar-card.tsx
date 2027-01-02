import { Box } from '@chakra-ui/react';
import { useSettingsApi } from '@/context/settings-api-context';
import { SettingsCard, SettingsSwitch } from './settings-fields';

/** Her own calendar. An older backend does not send the value, so nothing is shown. */
export function CalendarCard() {
  const { snapshot, phase, saving, value, setField } = useSettingsApi();
  const enabled = value('own_calendar_enabled');
  if (!snapshot || typeof enabled !== 'boolean') return null;
  return (
    <Box data-memory-calendar="true">
      <SettingsCard>
        <SettingsSwitch
          labelKey="settings.memory.calendar" descriptionKey="settings.memory.calendarHelp"
          checked={enabled} disabled={phase !== 'ready' || saving}
          onChange={(next) => setField('own_calendar_enabled', next)}
        />
      </SettingsCard>
    </Box>
  );
}
