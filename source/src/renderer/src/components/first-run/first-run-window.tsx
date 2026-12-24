import { useEffect, useMemo, useState } from 'react';
import { SettingsApiProvider } from '@/context/settings-api-context';
import TitleBar from '../electron/title-bar';
import { SettingsWindow } from '../settings-window/settings-window';
import { ModelsSettingsPage } from '../settings-window/models-settings-page';
import { FirstRunCard } from './first-run-card';
import { FirstRunSettings } from './first-run-settings';
import type { RinneFirstRunApi } from '../../../../shared/first-run';

/** First run cannot be closed.  One stable function, so a redraw changes nothing. */
const keepOpen = () => {};

/** No ModeProvider, backend SettingsClient, files scope or hidden settings pages. */
export function FirstRunWindow({ api }: { api: RinneFirstRunApi }) {
  const [, update] = useState(0);
  const session = useMemo(() => new FirstRunSettings(api, () => update((value) => value + 1)), [api]);
  useEffect(() => { session.start(); return () => session.dispose(); }, [session]);
  return (
    <>
      <TitleBar />
      <SettingsApiProvider adapter={session}>
        <SettingsWindow onClose={keepOpen} busy={session.saving} saveDisabled={!session.canSave}
          beforeSave={async () => (await session.save()).ok}
          firstRunContent={
            <ModelsSettingsPage page="models" onNavigate={() => {}} firstRun controlsLocked={session.locked}
              preparation={<FirstRunCard state={session.state} busy={session.saving} failed={Boolean(session.error)}
                onPickFolder={() => { void session.pickFolder(); }} onRetry={() => { void session.retry(); }} onMeet={() => { void session.meet(); }}
                onLegacy={(action) => { void session.legacy(action); }} onShowDiary={session.showDiary}
                onMoveCancel={session.moveCancel} onMoveContinue={session.moveContinue} />} />
          } />
      </SettingsApiProvider>
    </>
  );
}
