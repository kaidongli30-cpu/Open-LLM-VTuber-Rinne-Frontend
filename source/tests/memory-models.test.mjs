import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import ts from 'typescript';

// MON-134: memory models in the settings, and the diary reminder.
// Everything here uses invented data and test doubles; no backend, no model.
function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, URL,
    require: (name) => { if (!(name in modules)) throw new Error('Unexpected dependency ' + name); return modules[name]; },
    ...globals,
  }, { filename: file });
  return module.exports;
}
const plain = (value) => JSON.parse(JSON.stringify(value));

function fixture() {
  let now = 0; let id = 0; let callback;
  const timers = new Map(); const messages = [];
  const setTimeout = (fn, ms) => { timers.set(++id, { fn, due: now + ms }); return id; };
  const clearTimeout = (key) => timers.delete(key);
  const tick = (ms) => { now += ms; for (const [key, timer] of [...timers]) if (timer.due <= now) { timers.delete(key); timer.fn(); } };
  const api = compile('src/renderer/src/utils/settings-api-state.ts', {}, { setTimeout, clearTimeout });
  const transport = {
    getCurrentState: () => 'OPEN', sendMessage: (message) => messages.push(message),
    onMessage: (fn) => { callback = fn; return { unsubscribe() { callback = undefined; } }; },
    onStateChange: () => ({ unsubscribe() {} }),
  };
  const client = new api.SettingsClient(transport, () => {});
  client.start();
  return { api, client, messages, tick, receive: (message) => callback?.(message) };
}

const memorySnapshot = {
  type: 'settings-snapshot', revision: 'a'.repeat(64), official_route_enabled: false, route: '',
  values: {
    memory_diary_base_url: 'https://relay.example/v1', memory_diary_model: 'invented-model',
    memory_compaction_base_url: 'https://invented.example/v1', memory_compaction_model: 'retired-model',
  },
  keys: {
    deepseek: { filled: true, last4: 'fake' },
    memory_diary: { filled: true, last4: 'abcd' },
    memory_layer2: { filled: true, last4: 'much-too-long' },
    memory_compaction: { filled: true, last4: 'test' },
  },
  models: {},
  memory_models: {
    diary: { source: 'custom', model: 'invented-model', official: false },
    compaction: { source: 'something-new' },
    layer2: { source: 'off', model: '' },
    events: { source: 'deepseek', model: 'deepseek-chat', official: false },
  },
};

test('memory snapshot: states, empty fields and key tails are read safely', () => {
  const f = fixture();
  f.receive(memorySnapshot);
  const snapshot = f.client.snapshot;
  assert.equal(snapshot.values.memory_diary_base_url, 'https://relay.example/v1');
  assert.equal(snapshot.values.memory_events_model, '', 'an absent field reads as empty');
  assert.equal('memory_compaction_model' in snapshot.values, false);
  assert.equal('memory_compaction' in snapshot.keys, false);
  assert.deepEqual(plain(snapshot.keys.memory_diary), { filled: true, last4: 'abcd' });
  assert.deepEqual(plain(snapshot.keys.memory_layer2), { filled: true }, 'an odd tail is not shown');
  assert.deepEqual(plain(snapshot.keys.memory_events), { filled: false });
  assert.deepEqual(plain(snapshot.memory_models), {
    diary: { source: 'custom', model: 'invented-model', official: false },
    layer2: { source: 'off', model: null, official: false },
    events: { source: 'deepseek', model: 'deepseek-chat', official: false },
  });
  assert.equal(f.api.normalizeSettingsSnapshot({ type: 'settings-snapshot' }).memory_models, null, 'an older backend has none');
  f.client.dispose();
});

test('memory fields: address and model save or clear, a stored key clears with null, an empty key changes nothing', async () => {
  const f = fixture();
  f.receive(memorySnapshot);
  f.client.setField('memory_diary_key', '');
  f.client.setField('memory_events_key', null);
  assert.deepEqual(plain(f.client.draft), {}, 'no key typed, and no stored key to clear');
  f.client.setField('memory_diary_key', null);
  f.client.setField('memory_diary_base_url', '   ');
  f.client.setField('memory_diary_model', '');
  f.client.setField('memory_compaction_base_url', ' https://models.example/v1 ');
  f.client.setField('memory_compaction_model', 'invented-2');
  f.client.setField('memory_compaction_key', ' sk-test-invented ');
  assert.equal(f.client.draft.memory_compaction_model, undefined);
  assert.equal(f.client.draft.memory_compaction_base_url, undefined);
  assert.equal(f.client.draft.memory_compaction_key, undefined);
  const saved = f.client.save();
  const request = f.messages.at(-1);
  assert.equal(request.type, 'settings-save');
  assert.deepEqual(plain(request.changes), {
    memory_diary_key: null, memory_diary_base_url: '', memory_diary_model: '',
  });
  f.receive({ type: 'settings-error', code: 'memory_incomplete', field: 'memory_diary_model' });
  assert.equal((await saved).ok, false);
  assert.deepEqual(plain(f.client.error), { code: 'memory_incomplete', field: 'memory_diary_model' });
  f.client.dispose();
});

test('official warning: an official address or an Anthropic key; the saved flag only while the address stays', () => {
  const { api } = fixture();
  const snapshot = api.normalizeSettingsSnapshot({
    ...memorySnapshot,
    memory_models: { ...memorySnapshot.memory_models, diary: { source: 'custom', model: 'invented-model', official: true } },
  });
  const check = (job, draft) => api.memoryOfficial(snapshot, job, (name) => (name in draft ? draft[name] : snapshot.values[name]), draft);
  assert.equal(check('diary', {}), true, 'the saved key is an Anthropic key');
  assert.equal(check('diary', { memory_diary_key: null }), false, 'that key is being cleared');
  assert.equal(check('diary', { memory_diary_key: 'sk-test-other' }), false, 'a new key that is not Anthropic');
  assert.equal(check('diary', { memory_diary_key: 'sk-ant-invented' }), true);
  assert.equal(check('events', {}), false);
  assert.equal(check('events', { memory_events_base_url: 'https://API.openai.com/v1' }), true);
  assert.equal(check('layer2', { memory_layer2_base_url: 'https://api.anthropic.com' }), true);
  assert.equal(api.memoryOfficialHost('https://api.anthropic.com.example.org/v1'), false);
  assert.equal(api.memoryOfficialHost('not an address'), false);
});

test('memory key test: sends the address and model in the form, and only memory jobs know model_missing', () => {
  const f = fixture();
  f.receive(memorySnapshot);
  f.client.testKey('memory_diary');
  assert.deepEqual(plain(f.messages.at(-1)), {
    type: 'settings-test-key', target: 'memory_diary', key: '', base_url: 'https://relay.example/v1', model: 'invented-model',
  });
  f.receive({ type: 'settings-test-result', target: 'memory_diary', status: 'model_missing' });
  assert.equal(f.client.testResults.memory_diary, 'model_missing');
  f.client.setField('memory_layer2_base_url', 'https://models.example/v1');
  f.client.setField('memory_layer2_model', 'invented-3');
  f.client.setField('memory_layer2_key', 'sk-test-typed');
  f.client.testKey('memory_layer2');
  assert.deepEqual(plain(f.messages.at(-1)), {
    type: 'settings-test-key', target: 'memory_layer2', key: 'sk-test-typed', base_url: 'https://models.example/v1', model: 'invented-3',
  });
  f.receive({ type: 'settings-test-result', target: 'memory_layer2', status: 'invalid_key' });
  assert.equal(f.client.testResults.memory_layer2, 'invalid_key');
  f.client.testKey('deepseek');
  f.receive({ type: 'settings-test-result', target: 'deepseek', status: 'model_missing' });
  assert.equal(f.client.testResults.deepseek, 'error');
  f.client.testKey('memory_events');
  f.receive({ type: 'settings-error', code: 'memory_incomplete', field: 'memory_events_model' });
  assert.equal(f.client.testResults.memory_events, 'error', 'a refused test does not stay "testing"');
  const sent = f.messages.length;
  f.client.testKey('memory_unknown');
  assert.equal(f.messages.length, sent, 'an unknown target sends nothing');
  f.client.dispose();
});

// ------------------------------------------------------------ status lines

function translator(language) {
  const strings = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'));
  return (key, options = {}) => {
    const text = key.split('.').reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), strings);
    assert.equal(typeof text, 'string', `missing ${language} text: ${key}`);
    return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, name) => String(options[name]));
  };
}

test('status lines: the sentences decided with the user, from what is saved now', () => {
  const jsx = (type, props) => ({ type, props });
  const api = fixture().api;
  const section = compile('src/renderer/src/components/settings-window/memory-models-section.tsx', {
    react: { useId: () => 'id', useState: (value) => [value, () => {}] },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Flex', 'Input', 'Text'].map((name) => [name, name])),
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    '@/context/settings-api-context': { useSettingsApi: () => ({}) },
    '@/utils/settings-api-state': api,
    './settings-fields': { SettingsCard: 'SettingsCard' },
    './settings-window-state': { scrollToWhenShown: () => {} },
  });
  const t = translator('zh');
  const status = (job, state) => section.memoryStatusText(t, job, state);
  assert.equal(status('diary', { source: 'deepseek', model: 'deepseek-chat' }), '尚未填入更多模型选项，默认使用已填入的Deepseek的API-Key');
  assert.equal(status('diary', { source: 'default', model: 'invented-relay-model' }), '当前日记使用invented-relay-model');
  assert.equal(status('layer2', { source: 'off', model: null }), '个人背景目前没有开启');
  assert.equal(status('events', { source: 'default', model: null }), '当前每日事件使用原来的设置');
  // The same lines exist in English.
  assert.match(section.memoryStatusText(translator('en'), 'events', { source: 'custom', model: 'm' }), /Daily events currently uses m/);
  // No key to use at all.
  assert.equal(status('diary', { source: 'nokey', model: null }), '日记目前用不了，需要先填入Deepseek的API-Key');
  assert.equal(section.memoryStatusText(translator('en'), 'layer2', { source: 'nokey', model: null }),
    "Personal background can't run yet: add a DeepSeek API key first.");
  // The page keeps that state, and shows no key tail under it.
  const snapshot = api.normalizeSettingsSnapshot({
    type: 'settings-snapshot', keys: { memory_diary: { filled: true, last4: 'abcd' } },
    memory_models: { diary: { source: 'nokey', model: null } },
  });
  assert.equal(snapshot.memory_models.diary.source, 'nokey');
  assert.equal(api.memoryModelSummary(snapshot, 'diary'), null);
});

// --------------------------------------------------------- diary reminder

test('diary reminder: "11月10日" from the memory day, and only diary_missing stays on screen', () => {
  const notice = compile('src/renderer/src/utils/memory-notice.ts');
  assert.deepEqual(plain(notice.memoryNoticeDate('2026-11-10')), { month: 11, day: 10 });
  assert.deepEqual(plain(notice.memoryNoticeDate('2027-01-02')), { month: 1, day: 2 });
  for (const bad of [undefined, null, 20261110, '2026-13-01', '2026-11-00', '11月10日', '2026-11-10T00:00']) {
    assert.equal(notice.memoryNoticeDate(bad), null, String(bad));
  }
  assert.equal(notice.isDiaryMissingNotice({ code: 'diary_missing' }), true);
  assert.equal(notice.isDiaryMissingNotice({ code: 'daily_child_events_done' }), false);
  assert.equal(notice.isDiaryMissingNotice({}), false);
  const t = translator('zh');
  const date = notice.memoryNoticeDate('2026-11-10');
  assert.equal(t('notification.diaryMissing', { date: t('notification.diaryMissingDate', date) }), '昨日日记尚未产生，凛祢此时无11月10日的记忆');
});

test('memory models: only diary, personal background and daily events are model rows', () => {
  const f = fixture();
  f.receive(memorySnapshot);
  const jsx = (type, props) => ({ type, props });
  const section = compile('src/renderer/src/components/settings-window/memory-models-section.tsx', {
    react: { useId: () => 'id', useState: (value) => [value, () => {}] },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Flex', 'Input', 'Text'].map((name) => [name, name])),
    'react-i18next': { useTranslation: () => ({ t: translator('zh') }) },
    '@/context/settings-api-context': { useSettingsApi: () => f.client },
    '@/utils/settings-api-state': f.api,
    './settings-fields': { SettingsCard: 'SettingsCard' },
    './settings-window-state': { scrollToWhenShown: () => {} },
  });
  const card = section.MemoryModelsSection({ disabled: false }).props.children[2];
  // The card holds the restart reminder, the local-model reminder (MON-269), the model rows and the custom-rules row.
  const rows = card.props.children[2];
  assert.deepEqual(plain(rows.map((row) => row.props.job)), ['diary', 'layer2', 'events']);
  assert.deepEqual(plain(rows.map((row) => row.props.first)), [true, false, false]);
  assert.equal(card.props.children[3].props['data-memory-model'], 'custom_rules');
  f.client.dispose();
});

// ------------------------------------------------- local-model reminder (MON-269)

test('local-model reminder: always shown in the memory model settings, in the words the user wrote', () => {
  const original = '暂时没有找到合适的本地模型，作者正在持续关注并测试本地模型，自行测试结果欢迎在B站向作者反馈。';
  const entry = (language) => JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'))
    .settings.models.memoryModels.localModelHint;
  // The Chinese entry is the user's own wording: compare UTF-8 bytes, never what a console prints.
  assert.ok(Buffer.from(entry('zh'), 'utf8').equals(Buffer.from(original, 'utf8')));
  assert.equal(createHash('sha256').update(Buffer.from(entry('zh'), 'utf8')).digest('hex'),
    '87abba0d991b0a4a9a1e1eb166d18c17128e470523573f1e26ba8b16e55aea88');
  assert.equal(entry('en'), 'No suitable local model has been found yet. The author keeps following and testing local models; feedback on your own tests is welcome on Bilibili.');
  for (const withModelRows of [true, false]) {
    const f = fixture();
    const opened = [];
    if (withModelRows) f.receive(memorySnapshot);
    const jsx = (type, props) => ({ type, props });
    const section = compile('src/renderer/src/components/settings-window/memory-models-section.tsx', {
      react: { useId: () => 'id', useState: (value) => [value, () => {}] },
      'react/jsx-runtime': { jsx, jsxs: jsx },
      '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Flex', 'Input', 'Text'].map((name) => [name, name])),
      'react-i18next': { useTranslation: () => ({ t: translator('zh') }) },
      '@/context/settings-api-context': { useSettingsApi: () => f.client },
      '@/utils/settings-api-state': f.api,
      './settings-fields': { SettingsCard: 'SettingsCard' },
      './settings-window-state': { scrollToWhenShown: () => {} },
    }, { window: { open: (...args) => opened.push(args) } });
    const card = section.MemoryModelsSection({ disabled: false }).props.children[2];
    const hints = card.props.children.filter((child) => child?.props?.['data-memory-local-model-hint'] === 'true');
    assert.equal(hints.length, 1, withModelRows ? 'with model rows' : 'without model rows');
    assert.equal(hints[0].type, 'Text');
    // The words are as written; only the site's name is a link, which opens the author's page.
    const [before, link, after] = hints[0].props.children;
    assert.equal(before + link.props.children + after, original);
    assert.equal(link.props.children, 'B站');
    assert.equal(link.props['data-memory-local-model-link'], 'true');
    assert.deepEqual(opened, []);
    link.props.onClick();
    assert.deepEqual(plain(opened), [['https://space.bilibili.com/3493121836976869', '_blank']]);
    for (const language of ['zh', 'en']) {
      const words = translator(language);
      assert.equal(words('settings.models.memoryModels.localModelHint')
        .split(words('settings.models.memoryModels.localModelHintLink')).length, 2, `${language} names the site once`);
    }
    // Same look as the restart reminder, placed right after it.
    assert.equal(card.props.children[1], hints[0]);
    for (const key of ['fontSize', 'lineHeight', 'color']) assert.equal(hints[0].props[key], card.props.children[0].props[key]);
    f.client.dispose();
  }
});
