/* eslint-disable @typescript-eslint/ban-ts-comment */
import {
  Tray, nativeImage, Menu, BrowserWindow, ipcMain, screen, MenuItemConstructorOptions, app, dialog,
} from 'electron';
import { routeMenuItems } from './route-menu';
import { watchMenuItems } from './watch-menu';
import { normalizeUiLanguage, type UiLanguage } from '../shared/ui-language';
import { currentUiLanguage } from './ui-language';
import { uiCopy } from './ui-copy';
// @ts-expect-error
import trayIco from '../../resources/icon.ico?asset';
// @ts-expect-error
import trayPng from '../../resources/tray-32.png?asset';

export interface ConfigFile {
  filename: string;
  name: string;
}

export class MenuManager {
  private firstRun = false;

  /** The language the window gave with its last menu; the error boxes that follow a menu action use it. */
  private lastMenuLanguage: UiLanguage | undefined;
  setFirstRun(value: boolean): void { this.firstRun = value; this.updateTrayMenu(); }

  /** Windows: restarts the client as administrator; set only while it does not run as one. */
  private adminRestart: (() => void) | null = null;

  setAdminRestart(restart: (() => void) | null): void { this.adminRestart = restart; this.updateTrayMenu(); }
  private tray: Tray | null = null;

  private currentMode: 'window' | 'pet' = 'window';

  private configFiles: ConfigFile[] = [];

  constructor(private onModeChange: (mode: 'window' | 'pet') => void) {
    this.setupContextMenu();
    ipcMain.on('ui-language:set', () => this.updateTrayMenu());
  }

  createTray(): void {
    const icon = process.platform === 'win32' ? trayIco
      : nativeImage.createFromPath(trayPng).resize({ width: 18, height: 18 });
    this.tray = new Tray(icon);
    this.updateTrayMenu();
  }

  private getModeMenuItems(text: typeof uiCopy.zh.desktopMenu): MenuItemConstructorOptions[] {
    // console.log('Getting mode menu items, current mode:', this.currentMode)
    return [
      {
        label: text.window,
        type: 'radio' as const,
        checked: this.currentMode === 'window',
        click: () => {
          this.setMode('window');
        },
      },
      {
        label: text.pet,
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

    const { desktopMenu: text } = uiCopy[currentUiLanguage()];
    const contextMenu = Menu.buildFromTemplate([
      ...this.getModeMenuItems(text),
      { type: 'separator' as const },
      // Only show toggle mouse ignore in pet mode
      ...(this.currentMode === 'pet'
        ? [
          {
            label: text.mouse,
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
      // A game that runs as administrator only lets F8 through to a client that runs as one too.
      ...(this.adminRestart
        ? [
          {
            label: text.adminRestart,
            enabled: !this.firstRun,
            click: () => { this.adminRestart?.(); },
          },
          { type: 'separator' as const },
        ]
        : []),
      {
        label: text.show,
        click: () => {
          const windows = BrowserWindow.getAllWindows();
          windows.forEach((window) => {
            window.show();
          });
        },
      },
      {
        label: text.hide,
        click: () => {
          const windows = BrowserWindow.getAllWindows();
          windows.forEach((window) => {
            window.hide();
          });
        },
      },
      {
        label: text.exit,
        click: () => {
          app.quit();
        },
      },
    ]);

    this.tray.setToolTip("Rinne's Eden");
    this.tray.setContextMenu(contextMenu);
  }

  private getContextMenuItems(event: Electron.IpcMainEvent, routes: unknown, watch: unknown, language: UiLanguage): MenuItemConstructorOptions[] {
    const copy = uiCopy[language];
    const { desktopMenu: text } = copy;
    const { providers } = copy.settings.models;
    const routeLabels = language === 'zh' ? undefined : {
      anthropic: providers.anthropic, openai: providers.openai, apinebula: providers.relay,
    };
    const routeItems = routeMenuItems(routes, (route) => event.sender.send('route-selected', route), routeLabels);
    const watchLabel = language === 'zh' ? undefined : copy.watchTogether.menuItem;
    const watchItems = watchMenuItems(watch, (watching) => event.sender.send('watch-selected', watching), watchLabel);
    const template: MenuItemConstructorOptions[] = [
      {
        label: text.microphone,
        enabled: !this.firstRun,
        click: () => {
          event.sender.send('mic-toggle');
        },
      },
      {
        label: text.interrupt,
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
            label: text.mouse,
            click: () => {
              event.sender.send('toggle-force-ignore-mouse');
            },
          },
        ]
        : []),
      {
        label: text.resize,
        click: () => {
          event.sender.send('toggle-scroll-to-resize');
        },
      },
      // Only show this item in pet mode
      ...(this.currentMode === 'pet'
        ? [
          {
            label: text.inputSubtitle,
            click: () => {
              event.sender.send('toggle-input-subtitle');
            },
          },
        ]
        : []),
      { type: 'separator' as const },
      ...this.getModeMenuItems(text),
      { type: 'separator' as const },
      {
        label: text.character,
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
        label: text.hide,
        click: () => {
          const windows = BrowserWindow.getAllWindows();
          windows.forEach((window) => {
            window.hide();
          });
        },
      },
      {
        label: text.exit,
        click: () => {
          app.quit();
        },
      },
      ...(!this.firstRun ? [{
        label: text.support,
        click: () => event.sender.send('support-developer'),
      }] : []),
    ];
    return template;
  }

  private setupContextMenu(): void {
    ipcMain.on('route-switch-error', (event) => {
      if (!BrowserWindow.fromWebContents(event.sender)) return;
      const { desktopMenu: text } = uiCopy[this.lastMenuLanguage ?? currentUiLanguage()];
      void dialog.showMessageBox({ type: 'error', title: text.errorTitle, message: text.routeError });
    });
    ipcMain.on('watch-switch-error', (event) => {
      if (!BrowserWindow.fromWebContents(event.sender)) return;
      const { desktopMenu: text } = uiCopy[this.lastMenuLanguage ?? currentUiLanguage()];
      void dialog.showMessageBox({ type: 'error', title: text.errorTitle, message: text.watchError });
    });
    ipcMain.on('show-context-menu', (event, routes: unknown = [], watch: unknown = null, language?: unknown) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (win) {
        const screenPoint = screen.getCursorScreenPoint();
        if (win.isDestroyed()) return;
        this.lastMenuLanguage = normalizeUiLanguage(language) ?? currentUiLanguage();
        const menu = Menu.buildFromTemplate(this.getContextMenuItems(event, routes, watch, this.lastMenuLanguage));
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
