import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const stateFile = 'src/renderer/src/utils/settings-api-state.ts';
const modelsPageFile = 'src/renderer/src/components/settings-window/models-settings-page.tsx';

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

function compileModelsSettingsPage(snapshot) {
  const noop = () => {};
  const jsx = (type, props) => ({ type, props });
  let nextId = 0;
  const api = {
    snapshot, phase: 'ready', draft: {}, saving: false, testResults: {},
    value: (name) => name === 'route' ? snapshot.route : snapshot.values[name],
    setField: noop, testKey: noop, reload: noop,
  };
  return compile(modelsPageFile, {
    react: {
      useId: () => `key-description-${++nextId}`,
      useState: (initial) => [typeof initial === 'function' ? initial() : initial, noop],
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Grid', 'Input', 'Stack', 'Text'].map((name) => [name, name])),
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    '@/context/settings-api-context': { useSettingsApi: () => api },
    '@/components/ui/switch': { Switch: 'Switch' },
    './settings-fields': Object.fromEntries(['SettingsCard', 'SettingsInput', 'SettingsNumber', 'SettingsRow', 'SettingsSelect'].map((name) => [name, name])),
    // MON-134: the memory models part is its own component, kept as a leaf here.
    './memory-models-section': { MemoryModelsSection: 'MemoryModelsSection' },
    './settings-window-state': { scrollSettingsToTop: () => {} },
  }, { URL }).ModelsSettingsPage;
}

// Execute the real internal KeyField/ModelSwitch/layout functions, while keeping
// Chakra controls as leaf elements so the test needs neither a DOM nor a server.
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
    keys: Object.fromEntries(['deepseek', 'relay', 'gemini'].map((name) => [name, { filled: true }])),
  });
}

for (const [name, page, descriptionKey] of [
  ['deepseek', 'models', 'settings.models.keyHelp'],
  ['relay', 'models-relay', 'settings.models.storedKeyHelp'],
  ['gemini', 'models-chat', 'settings.models.storedKeyHelp'],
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

test('part4 models: video watching shows off and locked until there is a Gemini key', () => {
  for (const [filled, checked, locked, help] of [
    [false, false, true, 'settings.models.mediaNeedsKey'],
    [true, true, false, 'settings.models.mediaHelp'],
  ]) {
    const snapshot = pageSnapshot(); // the settings file has video watching on
    snapshot.keys.gemini = { filled };
    const ModelsSettingsPage = compileModelsSettingsPage(snapshot);
    const nodes = renderNodes(ModelsSettingsPage({ page: 'models-chat', onNavigate() {} }));
    const row = nodes.find((node) => node.type === 'SettingsRow' && node.props.labelKey === 'settings.models.media');
    assert.equal(row.props.descriptionKey, help);
    const toggle = renderNodes(row.props.children).find((node) => node.type === 'Switch');
    assert.equal(toggle.props.checked, checked, `key filled: ${filled}`);
    assert.equal(toggle.props.disabled, locked, `key filled: ${filled}`);
  }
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

// MON-134 round 2 (2026-11-11): 高级 shows its two parts on the main page; each opens its own page.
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
  for (const [page, hasMemory, up] of [['models-chat', false, 'models'], ['models-memory', true, 'models'], ['models-relay', false, 'models-chat']]) {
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
