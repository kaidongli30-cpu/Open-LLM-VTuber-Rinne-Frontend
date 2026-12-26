import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const stateFile = 'src/renderer/src/utils/settings-api-state.ts';
const modelsPageFile = 'src/renderer/src/components/settings-window/models-settings-page.tsx';
const companionPageFile = 'src/renderer/src/components/settings-window/companion-settings-page.tsx';

function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports,
    require: (name) => {
      if (name === '@/utils/settings-api-state') return compile(stateFile, {}, { URL });
      if (!(name in modules)) throw new Error(`Unexpected dependency: ${name}`);
      return modules[name];
    },
    ...globals,
  }, { filename: file });
  return module.exports;
}

const { normalizeSettingsSnapshot } = compile(stateFile);
const bothProviders = (efforts) => ({ models: {
  anthropic: [{ id: 'test-anthropic', efforts }],
  openai: [{ id: 'test-openai', efforts }],
} });

test('part4 models: alphabetic backend efforts become low, medium, high, xhigh, max', () => {
  const snapshot = normalizeSettingsSnapshot(bothProviders(['high', 'low', 'max', 'medium', 'xhigh']));
  for (const name of ['anthropic', 'openai']) {
    assert.deepEqual(Array.from(snapshot.models[name][0].efforts), ['low', 'medium', 'high', 'xhigh', 'max']);
  }
});

test('part4 models: max, minimal, low becomes low, max, minimal', () => {
  const snapshot = normalizeSettingsSnapshot(bothProviders(['max', 'minimal', 'low']));
  for (const name of ['anthropic', 'openai']) {
    assert.deepEqual(Array.from(snapshot.models[name][0].efforts), ['low', 'max', 'minimal']);
  }
});

test('part4 models: unknown efforts stay last in their original order, including duplicates', () => {
  const snapshot = normalizeSettingsSnapshot(bothProviders(['zeta', 'high', 'minimal', 'low', 'zeta', 'future', 'max', 'alpha']));
  for (const name of ['anthropic', 'openai']) {
    assert.deepEqual(Array.from(snapshot.models[name][0].efforts), ['low', 'high', 'max', 'zeta', 'minimal', 'zeta', 'future', 'alpha']);
  }
});

test('part4 models: normalization does not mutate frozen input or retain its effort arrays', () => {
  const input = bothProviders(['high', 'low', 'max', 'medium', 'xhigh']);
  const freeze = (value) => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  };
  freeze(input);
  const before = JSON.stringify(input);
  const snapshot = normalizeSettingsSnapshot(input);
  assert.equal(JSON.stringify(input), before);
  for (const name of ['anthropic', 'openai']) {
    assert.notEqual(snapshot.models[name][0].efforts, input.models[name][0].efforts);
    snapshot.models[name][0].efforts.push('output-only');
  }
  assert.equal(JSON.stringify(input), before);
});

function compileModelsSettingsPage(snapshot, overrides = {}, stateHooks = {}) {
  const noop = () => {};
  const jsx = (type, props) => ({ type, props });
  let nextId = 0;
  const api = {
    snapshot, phase: 'ready', draft: {}, saving: false, testResults: {},
    value: (name) => name === 'route' ? snapshot.route : snapshot.values[name],
    setField: noop, testKey: noop, reload: noop, ...overrides,
  };
  return compile(modelsPageFile, {
    react: {
      useId: () => `key-description-${++nextId}`,
      useState: stateHooks.useState ?? ((initial) => [typeof initial === 'function' ? initial() : initial, noop]),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Flex', 'Grid', 'Input', 'Stack', 'Text'].map((name) => [name, name])),
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    '@/context/settings-api-context': { useSettingsApi: () => api },
    '@/components/ui/switch': { Switch: 'Switch' },
    './settings-fields': Object.fromEntries(['SettingsCard', 'SettingsInput', 'SettingsNumber', 'SettingsRow', 'SettingsSelect'].map((name) => [name, name])),
    './memory-models-section': { MemoryModelsSection: 'MemoryModelsSection' },
    './settings-window-state': { scrollSettingsToTop: () => {} },
  }, { URL }).ModelsSettingsPage;
}

function compileCompanionSettingsPage(snapshot, overrides = {}) {
  const noop = () => {};
  const jsx = (type, props) => ({ type, props });
  let nextId = 0;
  const api = {
    snapshot, phase: 'ready', draft: {}, saving: false, testResults: {},
    value: (name) => name === 'route' ? snapshot.route : snapshot.values[name],
    setField: noop, testKey: noop, reload: noop, ...overrides,
  };
  return compile(companionPageFile, {
    react: { useId: () => `companion-description-${++nextId}`, useState: (initial) => [initial, noop] },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Grid', 'Input', 'Stack', 'Text'].map((name) => [name, name])),
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    '@/context/settings-api-context': { useSettingsApi: () => api },
    '@/components/ui/switch': { Switch: 'Switch' },
    './settings-fields': Object.fromEntries(['SettingsCard', 'SettingsInput', 'SettingsRow'].map((name) => [name, name])),
    './listen-consent-popup': { ListenConsentPopup: 'ListenConsentPopup' },
  }, { URL }).CompanionSettingsPage;
}

function renderNodes(node, nodes = []) {
  if (Array.isArray(node)) {
    node.forEach((child) => renderNodes(child, nodes));
  } else if (node && typeof node === 'object') {
    nodes.push(node);
    if (typeof node.type === 'function') renderNodes(node.type(node.props), nodes);
    else renderNodes(node.props?.children, nodes);
  }
  return nodes;
}

function pageSnapshot() {
  return normalizeSettingsSnapshot({
    ...bothProviders(['high', 'low', 'max', 'medium', 'xhigh']),
    official_route_enabled: true, use_mcpp: true, route: 'anthropic',
    values: {
      llm_provider: 'openai_compatible_llm', media_enabled: true,
      relay_base_url: 'https://relay.example.test/v1', relay_model: 'relay-fixture',
      anthropic_model: 'test-anthropic', openai_model: 'test-openai',
    },
    keys: Object.fromEntries(['deepseek', 'relay', 'gemini', 'google'].map((name) => [name, { filled: true }])),
  });
}

for (const [name, page, descriptionKey] of [
  ['deepseek', 'models', 'settings.models.keyHelp'],
  ['relay', 'models-chat', 'settings.models.storedKeyHelp'],
  ['google', 'models-chat', 'settings.models.storedKeyHelp'],
]) {
  test(`part4 models: rendered ${name} KeyField uses its requested description key`, () => {
    const ModelsSettingsPage = compileModelsSettingsPage(pageSnapshot());
    const nodes = renderNodes(ModelsSettingsPage({ page, onNavigate() {} }));
    const keyFields = nodes.filter((node) => typeof node.type === 'function' && node.type.name === 'KeyField' && node.props.name === name);
    assert.equal(keyFields.length, 1, 'the real internal KeyField was rendered');
    const rows = nodes.filter((node) => node.type === 'SettingsRow' && node.props.labelKey === `settings.models.${name}Key`);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].props.descriptionKey, descriptionKey);
    const input = nodes.find((node) => node.type === 'Input' && node.props['aria-label'] === `settings.models.${name}Key`);
    assert.ok(input);
    assert.equal(input.props['aria-describedby'], rows[0].props.descriptionId);
  });
}

test('companion page: renders Gemini key with storedKeyHelp, Test button after model, and stays separate from chat models', () => {
  const tested = [];
  const Page = compileCompanionSettingsPage(pageSnapshot(), {
    testResults: { gemini: 'model_missing' },
    testKey: (target) => tested.push(target),
  });
  const nodes = renderNodes(Page());
  const keyRow = nodes.find((node) => node.type === 'SettingsRow' && node.props.labelKey === 'settings.models.geminiKey');
  assert.equal(keyRow.props.descriptionKey, 'settings.models.storedKeyHelp');
  const input = nodes.find((node) => node.type === 'Input' && node.props['aria-label'] === 'settings.models.geminiKey');
  assert.equal(input.props['aria-describedby'], keyRow.props.descriptionId);
  const modelIndex = nodes.findIndex((node) => node.props?.labelKey === 'settings.models.geminiModel');
  const buttonIndex = nodes.findIndex((node) => node.props?.['data-gemini-test']);
  assert.ok(modelIndex >= 0 && buttonIndex > modelIndex);
  nodes[buttonIndex].props.onClick();
  assert.deepEqual(tested, ['gemini']);
  assert.ok(nodes.find((node) => node.props?.role === 'status'
    && node.props.children === 'settings.models.geminiCheck.model_missing'));
  // Chat models page no longer renders Gemini or watch/listen switches.
  const chatNodes = renderNodes(compileModelsSettingsPage(pageSnapshot())({ page: 'models-chat', onNavigate() {} }));
  assert.equal(chatNodes.some((node) => node.props?.labelKey === 'settings.models.geminiKey'), false);
  assert.equal(chatNodes.some((node) => node.props?.labelKey === 'settings.models.media'), false);
  assert.equal(chatNodes.some((node) => node.props?.labelKey === 'settings.models.listen'), false);
});

test('companion page: video switch can be enabled before a key is entered and shows a gentle key hint', () => {
  const snapshot = pageSnapshot();
  snapshot.keys.gemini = { filled: false };
  snapshot.values.media_enabled = false;
  const changes = [];
  const Page = compileCompanionSettingsPage(snapshot, { setField: (...change) => changes.push(change) });
  const nodes = renderNodes(Page());
  const media = nodes.find((node) => node.type === 'SettingsRow' && node.props.labelKey === 'settings.models.media');
  assert.equal(media.props.descriptionKey, 'settings.models.mediaHelp');
  const toggle = renderNodes(media.props.children).find((node) => node.type === 'Switch');
  assert.equal(toggle.props.checked, false);
  assert.equal(toggle.props.disabled, false);
  toggle.props.onCheckedChange({ checked: true });
  assert.deepEqual(changes, [['media_enabled', true]]);
  // When enabled without a key, show the reminder hint.
  snapshot.values.media_enabled = true;
  const enabledNodes = renderNodes(compileCompanionSettingsPage(snapshot)());
  assert.ok(enabledNodes.some((node) => node.props?.['data-companion-missing-key'] === 'media'));
});

test('part4 models: relay expands inline on models-chat after async load and respects manual collapse', () => {
  // Start while API is still loading, then deliver a snapshot that already has relay configured.
  const apiState = {
    snapshot: null, phase: 'loading', draft: {}, saving: false, testResults: {},
    value: (name) => (apiState.snapshot ? (name === 'route' ? apiState.snapshot.route : apiState.snapshot.values[name]) : undefined),
    setField() {}, testKey() {}, reload() {},
  };
  let override;
  const jsx = (type, props) => ({ type, props });
  let nextId = 0;
  const ModelsSettingsPage = compile(modelsPageFile, {
    react: {
      useId: () => `relay-desc-${++nextId}`,
      useState: (initial) => {
        if (override === undefined) override = typeof initial === 'function' ? initial() : initial;
        return [override, (next) => { override = typeof next === 'function' ? next(override) : next; }];
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Flex', 'Grid', 'Input', 'Stack', 'Text'].map((name) => [name, name])),
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    '@/context/settings-api-context': { useSettingsApi: () => apiState },
    '@/components/ui/switch': { Switch: 'Switch' },
    './settings-fields': Object.fromEntries(['SettingsCard', 'SettingsInput', 'SettingsNumber', 'SettingsRow', 'SettingsSelect'].map((name) => [name, name])),
    './memory-models-section': { MemoryModelsSection: 'MemoryModelsSection' },
    './settings-window-state': { scrollSettingsToTop: () => {} },
  }, { URL }).ModelsSettingsPage;

  // Loading state renders loading status.
  let nodes = renderNodes(ModelsSettingsPage({ page: 'models-chat', onNavigate() {} }));
  assert.ok(nodes.some((node) => node.props?.children === 'settings.models.loading'));

  // Snapshot arrives with saved relay config -> expands automatically without manual click.
  apiState.phase = 'ready';
  apiState.snapshot = pageSnapshot();
  nodes = renderNodes(ModelsSettingsPage({ page: 'models-chat', onNavigate() {} }));
  assert.equal(nodes.some((node) => node.props?.['data-models-relay-fields']), true);
  assert.ok(nodes.some((node) => node.props?.labelKey === 'settings.models.relayUrl'));

  // User manually collapses -> stays collapsed across re-renders.
  nodes.find((node) => node.props?.['data-models-relay-toggle']).props.onClick();
  nodes = renderNodes(ModelsSettingsPage({ page: 'models-chat', onNavigate() {} }));
  assert.equal(nodes.some((node) => node.props?.['data-models-relay-fields']), false);
  nodes = renderNodes(ModelsSettingsPage({ page: 'models-chat', onNavigate() {} }));
  assert.equal(nodes.some((node) => node.props?.['data-models-relay-fields']), false);

  // User clicks again -> expands back.
  nodes.find((node) => node.props?.['data-models-relay-toggle']).props.onClick();
  nodes = renderNodes(ModelsSettingsPage({ page: 'models-chat', onNavigate() {} }));
  assert.equal(nodes.some((node) => node.props?.['data-models-relay-fields']), true);
});

test('part4 models: rendered official effort menus retain Default before the sorted efforts', () => {
  const ModelsSettingsPage = compileModelsSettingsPage(pageSnapshot());
  const nodes = renderNodes(ModelsSettingsPage({ page: 'models-chat', onNavigate() {} }));
  for (const name of ['anthropic', 'openai']) {
    const select = nodes.find((node) => node.type === 'SettingsSelect' && node.props.labelKey === `settings.models.${name}Effort`);
    assert.ok(select);
    assert.deepEqual(Array.from(select.props.options, (option) => option.value), ['__default__', 'low', 'medium', 'high', 'xhigh', 'max']);
    assert.equal(select.props.options[0].label, 'settings.models.defaultEffort');
  }
});

const googleLevels = () => normalizeSettingsSnapshot({ models: { anthropic: [], openai: [], google: [
  { id: 'gemini-helium', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-carbon', efforts: ['low', 'medium', 'high'] },
  { id: '*', efforts: ['low', 'medium', 'high'] },
] } }).models.google;

function googleEffortCard(values, models = googleLevels()) {
  const snapshot = pageSnapshot();
  if (models) snapshot.models.google = models;
  Object.assign(snapshot.values, { google_model: 'gemini-helium', google_effort: null }, values);
  const changes = [];
  const Page = compileModelsSettingsPage(snapshot, { setField: (...change) => changes.push(change) });
  const nodes = renderNodes(Page({ page: 'models-chat', onNavigate() {} }));
  return {
    changes,
    select: nodes.find((node) => node.type === 'SettingsSelect' && node.props.labelKey === 'settings.models.googleEffort'),
    model: nodes.find((node) => node.type === 'SettingsInput' && node.props.labelKey === 'settings.models.googleModel'),
  };
}

test('part4 models: Google thinking levels run lowest first and follow the model name', () => {
  const options = (values) => Array.from(googleEffortCard(values).select.props.options, (option) => option.value);
  assert.deepEqual(options(), ['__default__', 'minimal', 'low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(options({ google_model: 'models/gemini-4-carbon' }), ['__default__', 'low', 'medium', 'high']);
  assert.deepEqual(options({ google_model: 'typed-by-hand' }), ['__default__', 'low', 'medium', 'high']);
  const { select, changes } = googleEffortCard({ google_effort: 'low' });
  assert.deepEqual(Array.from(select.props.value), ['low']);
  select.props.onChange(['__default__']);
  select.props.onChange(['xhigh']);
  assert.deepEqual(changes, [['google_effort', null], ['google_effort', 'xhigh']]);
});

test('part4 models: leaving a model name that lacks the Google level goes back to Default', () => {
  const unsupported = googleEffortCard({ google_model: 'gemini-4-carbon', google_effort: 'xhigh' });
  assert.deepEqual(Array.from(unsupported.select.props.value), []);
  unsupported.model.props.onBlur();
  assert.deepEqual(unsupported.changes, [['google_effort', null]]);
  const supported = googleEffortCard({ google_model: 'gemini-4-carbon', google_effort: 'low' });
  supported.model.props.onBlur();
  assert.deepEqual(supported.changes, []);
});

test('part4 models: an older backend shows no Google thinking menu', () => {
  assert.equal(pageSnapshot().models.google, undefined);
  const { select, model, changes } = googleEffortCard({ google_effort: 'low' }, null);
  assert.equal(select, undefined);
  model.props.onBlur();
  assert.deepEqual(changes, []);
});

test('part4 models: main page puts CNY and USD reminder lines together, while firstRun stays minimal', () => {
  const ModelsSettingsPage = compileModelsSettingsPage(pageSnapshot());
  const normalNodes = renderNodes(ModelsSettingsPage({ page: 'models', onNavigate() {} }));
  assert.ok(normalNodes.some((node) => node.props?.labelKey === 'settings.models.cnyLine'));
  assert.ok(normalNodes.some((node) => node.props?.labelKey === 'settings.models.usdLine'));
  const firstRunNodes = renderNodes(ModelsSettingsPage({ page: 'models', firstRun: true, onNavigate() {} }));
  assert.ok(firstRunNodes.some((node) => node.props?.labelKey === 'settings.models.cnyLine'));
  assert.equal(firstRunNodes.some((node) => node.props?.labelKey === 'settings.models.usdLine'), false);
});

test('part4 models: 高级 on the main page lists its two parts, each opening its own page', () => {
  const ModelsSettingsPage = compileModelsSettingsPage(pageSnapshot());
  const visited = [];
  const nodes = renderNodes(ModelsSettingsPage({ page: 'models', onNavigate: (page) => visited.push(page) }));
  const heading = nodes.find((node) => node.type === 'Text' && node.props.id === 'settings-models-advanced-title');
  assert.equal(heading?.props.as, 'h4');
  assert.equal(heading.props.children, 'settings.models.advancedTitle');
  const links = nodes.filter((node) => typeof node.type === 'function' && node.type.name === 'ModelPageLink');
  assert.deepEqual(links.map((node) => [node.props.titleKey, node.props.description]), [
    ['settings.models.chatSection.title', 'settings.models.chatSection.support'],
    ['settings.models.memoryModels.title', 'settings.models.memoryModels.description'],
  ]);
  links.forEach((node) => node.props.onClick());
  assert.deepEqual(visited, ['models-chat', 'models-memory']);
  assert.equal(nodes.some((node) => node.type === 'MemoryModelsSection'), false);
  assert.equal(JSON.stringify(nodes.map((node) => node.props)).includes('settings.models.advancedSummary'), false);
});

test('part4 models: the chat page has no memory part, the memory page has only it, and 返回 goes one level up', () => {
  const ModelsSettingsPage = compileModelsSettingsPage(pageSnapshot());
  for (const [page, hasMemory, up] of [['models-chat', false, 'models'], ['models-memory', true, 'models']]) {
    const visited = [];
    const nodes = renderNodes(ModelsSettingsPage({ page, onNavigate: (target) => visited.push(target) }));
    assert.equal(nodes.some((node) => node.type === 'MemoryModelsSection'), hasMemory, page);
    const back = nodes.filter((node) => node.type === 'Button' && node.props.children === 'settings.window.back');
    assert.equal(back.length, 1, page);
    back[0].props.onClick();
    assert.deepEqual(visited, [up], page);
  }
  const chat = renderNodes(ModelsSettingsPage({ page: 'models-chat', onNavigate() {} }));
  const title = chat.find((node) => node.type === 'Text' && node.props.as === 'h3');
  assert.equal(title.props.children, 'settings.models.chatSection.title');
});
