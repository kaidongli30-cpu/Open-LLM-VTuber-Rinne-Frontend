/* eslint-disable @typescript-eslint/ban-ts-comment */
import {
  Tray, nativeImage, Menu, BrowserWindow, ipcMain, screen, MenuItemConstructorOptions, app, dialog,
} from 'electron';
import { routeMenuItems } from './route-menu';
import { watchMenuItems } from './watch-menu';
// @ts-expect-error
import trayIco from '../../resources/icon.ico?asset';
// @ts-expect-error
import trayPng from '../../resources/tray-32.png?asset';

export interface ConfigFile {
  filename: string;
  name: string;
}

/** Text the main process shows itself after a menu action; Chinese when the window has not said its language. */
const MENU_TEXT = {
  zh: {
    support: '支持开发者',
    routeError: '通道没有切换成功，请重新打开右键菜单确认后再试。',
    watchError: '陪看没有切换成功，请重新打开右键菜单确认后再试。',
  },
  en: {
    support: 'Support the developer',
    routeError: 'The route was not switched. Open the right-click menu again to check, then try again.',
    watchError: 'Watch-together was not switched. Open the right-click menu again to check, then try again.',
  },
  ja: {
    support: '開発者を応援する',
    routeError: 'ルートを切り替えられませんでした。右クリックメニューをもう一度開いて確認してから、やり直してください。',
    watchError: '「一緒に見る」を切り替えられませんでした。右クリックメニューをもう一度開いて確認してから、やり直してください。',
  },
} as const;

/** The window's language as the preload reports it ('zh', 'zh-CN', 'ja' …). */
function menuLanguage(language: unknown, fallback: keyof typeof MENU_TEXT): keyof typeof MENU_TEXT {
  if (typeof language !== 'string') return fallback;
  const primary = language.toLowerCase().split(/[-_]/u)[0];
  return primary === 'zh' || primary === 'en' || primary === 'ja' ? primary : fallback;
}

export class MenuManager {
  private firstRun = false;

  /** The language the window gave with its last menu; the error boxes that follow a menu action use it. */
  private lastMenuLanguage: unknown = undefined;
  setFirstRun(value: boolean): void { this.firstRun = value; this.updateTrayMenu(); }
  private tray: Tray | null = null;

  private currentMode: 'window' | 'pet' = 'window';

  private configFiles: ConfigFile[] = [];

  constructor(private onModeChange: (mode: 'window' | 'pet') => void) {
    this.setupContextMenu();
  }

  createTray(): void {
    const icon = process.platform === 'win32' ? trayIco
      : nativeImage.createFromPath(trayPng).resize({ width: 18, height: 18 });
    this.tray = new Tray(icon);
    this.updateTrayMenu();
  }

  private getModeMenuItems(): MenuItemConstructorOptions[] {
    // console.log('Getting mode menu items, current mode:', this.currentMode)
    return [
      {
        label: 'Window Mode',
        type: 'radio' as const,
        checked: this.currentMode === 'window',
        click: () => {
          this.setMode('window');
        },
      },
      {
        label: 'Pet Mode',
        enabled: !this.firstRun,
        type: 'radio' as const,
        checked: this.currentMode === 'pet',
        click: () => {
          this.setMode('pet');
        },
      },
    ];
  }

  private updateTrayMenu(): void {
    if (!this.tray) return;
    // console.log('Updating tray menu, current mode:', this.currentMode)

    const contextMenu = Menu.buildFromTemplate([
      ...this.getModeMenuItems(),
      { type: 'separator' as const },
      // Only show toggle mouse ignore in pet mode
      ...(this.currentMode === 'pet'
        ? [
          {
            label: 'Toggle Mouse Passthrough',
            click: () => {
              const windows = BrowserWindow.getAllWindows();
              windows.forEach((window) => {
                window.webContents.send('toggle-force-ignore-mouse');
              });
            },
          },
          { type: 'separator' as const },
        ]
        : []),
      {
        label: 'Show',
        click: () => {
          const windows = BrowserWindow.getAllWindows();
          windows.forEach((window) => {
            window.show();
          });
        },
      },
      {
        label: 'Hide',
        click: () => {
          const windows = BrowserWindow.getAllWindows();
          windows.forEach((window) => {
            window.hide();
          });
        },
      },
      {
        label: 'Exit',
        click: () => {
          app.quit();
        },
      },
    ]);

    this.tray.setToolTip("Rinne's Eden");
    this.tray.setContextMenu(contextMenu);
  }

  private getContextMenuItems(event: Electron.IpcMainEvent, routes: unknown = [], watch: unknown = null, language: unknown = app.getLocale()): MenuItemConstructorOptions[] {
    const routeItems = routeMenuItems(routes, (route) => event.sender.send('route-selected', route));
    const watchItems = watchMenuItems(watch, (watching) => event.sender.send('watch-selected', watching));
    const template: MenuItemConstructorOptions[] = [
      {
        label: 'Toggle Microphone',
        enabled: !this.firstRun,
        click: () => {
          event.sender.send('mic-toggle');
        },
      },
      {
        label: 'Interrupt',
        enabled: !this.firstRun,
        click: () => {
          event.sender.send('interrupt');
        },
      },
      { type: 'separator' as const },
      // Only show in pet mode
      ...(this.currentMode === 'pet'
        ? [
          {
            label: 'Toggle Mouse Passthrough',
            click: () => {
              event.sender.send('toggle-force-ignore-mouse');
            },
          },
        ]
        : []),
      {
        label: 'Toggle Scrolling to Resize',
        click: () => {
          event.sender.send('toggle-scroll-to-resize');
        },
      },
      // Only show this item in pet mode
      ...(this.currentMode === 'pet'
        ? [
          {
            label: 'Toggle InputBox and Subtitle',
            click: () => {
              event.sender.send('toggle-input-subtitle');
            },
          },
        ]
        : []),
      { type: 'separator' as const },
      ...this.getModeMenuItems(),
      { type: 'separator' as const },
      {
        label: 'Switch Character',
        enabled: !this.firstRun,
        visible: this.currentMode === 'pet',
        submenu: this.configFiles.map((config) => ({
          label: config.name,
          click: () => {
            event.sender.send('switch-character', config.filename);
          },
        })),
      },
      { type: 'separator' as const },
      ...routeItems,
      ...(routeItems.length ? [{ type: 'separator' as const }] : []),
      ...watchItems,
      ...(watchItems.length ? [{ type: 'separator' as const }] : []),
      {
        label: 'Hide',
        click: () => {
          const windows = BrowserWindow.getAllWindows();
          windows.forEach((window) => {
            window.hide();
          });
        },
      },
      {
        label: 'Exit',
        click: () => {
          app.quit();
        },
      },
      ...(!this.firstRun ? [{
        label: MENU_TEXT[menuLanguage(language, 'en')].support,
        click: () => event.sender.send('support-developer'),
      }] : []),
    ];
    return template;
  }

  private setupContextMenu(): void {
    ipcMain.on('route-switch-error', (event) => {
      if (!BrowserWindow.fromWebContents(event.sender)) return;
      const text = MENU_TEXT[menuLanguage(this.lastMenuLanguage, 'zh')];
      void dialog.showMessageBox({ type: 'error', title: '凛祢', message: text.routeError });
    });
    ipcMain.on('watch-switch-error', (event) => {
      if (!BrowserWindow.fromWebContents(event.sender)) return;
      const text = MENU_TEXT[menuLanguage(this.lastMenuLanguage, 'zh')];
      void dialog.showMessageBox({ type: 'error', title: '凛祢', message: text.watchError });
    });
    ipcMain.on('show-context-menu', (event, routes: unknown = [], watch: unknown = null, language?: unknown) => {
      this.lastMenuLanguage = language;
      const win = BrowserWindow.fromWebContents(event.sender);
      if (win) {
        const screenPoint = screen.getCursorScreenPoint();
        if (win.isDestroyed()) return;
        const menu = Menu.buildFromTemplate(this.getContextMenuItems(event, routes, watch, language));
        menu.popup({
          window: win,
          x: Math.round(screenPoint.x),
          y: Math.round(screenPoint.y),
        });
      }
    });
  }

  setMode(mode: 'window' | 'pet'): void {
    // console.log('Setting mode from', this.currentMode, 'to', mode)
    this.currentMode = mode;
    this.updateTrayMenu();
    this.onModeChange(mode);
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }

  updateConfigFiles(files: ConfigFile[]): void {
    this.configFiles = files;
  }
}
