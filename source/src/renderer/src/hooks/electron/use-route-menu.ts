import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { wsService } from '@/services/websocket-service';
import { RouteMenuController } from '@/utils/route-menu';
import { WatchMenuController, type WatchMenuBridge } from '@/utils/watch-menu';

export function useRouteMenu() {
  const { t } = useTranslation();
  useEffect(() => {
    const bridge = window.api as unknown as WatchMenuBridge | undefined;
    if (!bridge?.onContextMenuRequested) return undefined;
    // The "陪看" tick rides on the same menu; the route controller is unchanged.
    const watch = new WatchMenuController(wsService, bridge, () => t('watchTogether.menuItem'));
    const controller = new RouteMenuController(wsService, watch.routeBridge(), (key) => t(key));
    watch.start();
    controller.start();
    return () => { controller.dispose(); watch.dispose(); };
  }, [t]);
}
