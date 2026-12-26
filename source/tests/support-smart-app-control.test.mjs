import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

function load(file, dependencies = {}, globals = {}) {
  const module = { exports: {} };
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(source, {
    module, exports: module.exports,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), name);
      return dependencies[name];
    },
    ...globals,
  }, { filename: file });
  return module.exports;
}

const registryFile = 'src/main/smart-app-control.ts';
const policy = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy';
const valueName = 'VerifiedAndReputablePolicyState';

test('Smart App Control reads a single 64-bit DWORD', async () => {
  let value = 0;
  const state = load(registryFile, {
    'node:path': path,
    'node:child_process': {
      execFile(exe, args, options, callback) {
        assert.equal(exe, 'C:\\Windows\\System32\\reg.exe');
        assert.deepEqual(Array.from(args), ['query', policy, '/v', valueName, '/reg:64']);
        assert.equal(options.windowsHide, true);
        assert.equal(options.timeout, 2000);
        if (value === null) callback(new Error('value missing'));
        else callback(null, '    ' + valueName + '    REG_DWORD    0x' + value + '\r\n');
      },
    },
  }, { process: { platform: 'win32', execPath: 'Rinne.exe', env: { RINNE_TEST_SAC_STATE: '1' } } });
  for (const expected of [0, 1, 2, null]) {
    value = expected;
    assert.equal(await state.readSmartAppControlState(), expected ?? 0);
  }
});

test('the test twin can inject the Smart App Control state without reading the registry', async () => {
  const state = load(registryFile, {
    'node:path': path, 'node:child_process': { execFile: () => assert.fail('looked at the registry') },
  }, { process: { platform: 'win32', execPath: 'RinneEdenFirstRunTest.exe', env: { RINNE_TEST_SAC_STATE: '2' } } });
  assert.equal(await state.readSmartAppControlState(), 2);
});

test('the last context-menu entry in both modes dispatches to the support settings page', () => {
  const listeners = {};
  let template;
  const window = { isDestroyed: () => false };
  const { MenuManager } = load('src/main/menu-manager.ts', {
    electron: {
      Menu: { buildFromTemplate: (items) => { template = items; return { popup() {} }; } },
      ipcMain: { on: (name, run) => { listeners[name] = run; } },
      screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
      BrowserWindow: { fromWebContents: () => window },
      app: { getLocale: () => 'zh-CN' },
    },
    './route-menu': { routeMenuItems: () => [] },
    './watch-menu': { watchMenuItems: () => [], listenMenuItems: () => [] },
    '../shared/ui-language': load('src/shared/ui-language.ts'),
    './ui-language': { currentUiLanguage: () => 'zh' },
    './ui-copy': { uiCopy: Object.fromEntries(['zh', 'en', 'ja'].map((language) => [language,
      JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'))])) },
    '../../resources/icon.ico?asset': {}, '../../resources/tray-32.png?asset': {},
  });
  const menu = new MenuManager(() => {});
  const sent = [];
  const sender = { send: (event) => sent.push(event) };
  listeners['show-context-menu']({ sender }, [], null, 'en');
  assert.equal(template.at(-1).label, 'Support the developer');
  template.at(-1).click();
  menu.setMode('pet');
  listeners['show-context-menu']({ sender });
  assert.equal(template.at(-1).label, '支持开发者');
  template.at(-1).click();
  assert.deepEqual(sent, ['support-developer', 'support-developer']);
  menu.setFirstRun(true);
  listeners['show-context-menu']({ sender });
  assert.ok(!template.some(({ label }) => label === '支持开发者'));

  const { readOpenSettingsDetail } = load('src/renderer/src/utils/open-settings-event.ts');
  assert.equal(readOpenSettingsDetail({ detail: { page: 'support' } }).page, 'support');
});

test('the shipped WeChat reward image matches the approved original byte for byte', () => {
  const image = fs.readFileSync('src/renderer/src/components/settings-window/wechat-reward.jpg');
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '70abae42b369410278110a89d9de602525c03c5fbf05d47719792819acd91d98');
});
test('the support page uses English strings and hides the entire scan area on image error', () => {
  const translations = JSON.parse(fs.readFileSync('src/renderer/src/locales/en/translation.json', 'utf8'));
  const jsx = (type, props) => ({ type, props });
  const asset = 'fixture-wechat-reward.jpg';
  let imageReady = false;
  let language = 'en';
  const opened = [];
  const { KO_FI_URL } = load('src/shared/support-url.ts');
  const { SupportDeveloperPage } = load('src/renderer/src/components/settings-window/support-developer-page.tsx', {
    react: { useState: () => [imageReady, (visible) => { imageReady = visible; }] },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@chakra-ui/react': { Box: 'Box', Button: 'Button', Grid: 'Grid', Stack: 'Stack', Text: 'Text' },
    'react-i18next': { useTranslation: () => ({ i18n: { language }, t: (key) => key.split('.').reduce((value, part) => value[part], translations) }) },
    './wechat-reward.jpg?url': asset,
    './ko-fi.png?url': 'fixture-ko-fi.png',
    '../../../../shared/support-url': { KO_FI_URL },
  }, { window: { open: (...args) => opened.push(args) } });
  const options = (page) => page.props.children[0].props.children[1];
  const getScan = (page) => options(page).props.children[1];
  const page = SupportDeveloperPage();
  const [letter] = page.props.children[0].props.children;
  assert.equal(letter.props.children[0].props.children, 'Support the developer ♡');
  assert.match(letter.props.children[1].props.children[0].props.children, /I currently pay for Rinne's development/u);
  const [koFi] = options(page).props.children;
  koFi.props.children[0].props.onClick();
  assert.deepEqual(opened, [['https://ko-fi.com/moneshizuka', '_blank']]);
  assert.equal(koFi.props.children[2].props.children, 'Card or PayPal, no account needed.');
  let scan = getScan(page);
  assert.equal(scan.props.hidden, true);
  const crop = scan.props.children[1].props.children;
  assert.equal(crop.props.overflow, 'hidden');
  const img = crop.props.children;
  assert.equal(img.props.style.position, 'absolute');
  assert.equal(img.props.src, asset);
  img.props.onLoad();
  scan = getScan(SupportDeveloperPage());
  assert.equal(scan.props.hidden, false);
  assert.equal(scan.props.children[0].props.children, 'If you use WeChat, scan to support the developer');
  img.props.onError();
  scan = getScan(SupportDeveloperPage());
  assert.equal(scan.props.hidden, true);
  assert.equal(scan.props.display, 'none');
  language = 'zh';
  assert.ok(Object.hasOwn(options(SupportDeveloperPage()).props, 'data-support-scan'));
});

test('evaluation is shown until dismissed, and the stored dismissal does not hide an enabled policy', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rinne-sac-settings-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userData = path.join(root, 'user-data');
  const storage = load('src/main/first-run/storage.ts', { electron: {}, 'node:fs': fs, 'node:path': path });
  const { createSmartAppControlStartupNotice } = load('src/main/smart-app-control-startup.ts', {
    'node:fs': fs, 'node:path': path, './first-run/storage': storage,
  });
  const start = (state) => createSmartAppControlStartupNotice(Promise.resolve(state), userData);
  const first = start(2);
  assert.equal(await first.state(), 2);
  assert.equal(await start(2).state(), 2, 'closing the program before dismissing does not acknowledge the notice');
  await first.dismiss();
  assert.equal(await first.state(), 0);
  assert.equal(await start(2).state(), 0, 'the user-data setting survives a new start');
  const enabled = start(1);
  assert.equal(await enabled.state(), 1);
  await enabled.dismiss();
  assert.equal(await enabled.state(), 0);
  assert.equal(await start(1).state(), 1, 'enabled warns again on the next start');
  assert.equal(await start(0).state(), 0);
});

test('the system browser can open only the exact Ko-fi address for that domain', () => {
  const support = load('src/shared/support-url.ts');
  const { isAllowedExternalUrl } = load('src/main/external-url.ts', {
    '../shared/support-url': support,
  }, { URL });
  assert.equal(isAllowedExternalUrl(support.KO_FI_URL), true);
  for (const other of ['http://ko-fi.com/moneshizuka', 'https://ko-fi.com/other',
    'https://ko-fi.com/moneshizuka?redirect=1', 'https://ko-fi.com./moneshizuka']) {
    assert.equal(isAllowedExternalUrl(other), false);
  }
  assert.equal(isAllowedExternalUrl('https://example.com/docs'), true);
});
