import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const module = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/renderer/src/utils/backend-urls.ts','utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module, exports: module.exports, URL });
const { readBackendUrls, resolveBackgroundUrl } = module.exports;
const storage = (values) => ({ getItem: (key) => key in values ? JSON.stringify(values[key]) : null });
test('launcher base address supplies background and websocket before a context provider', () => {
  const urls = readBackendUrls(storage({ baseUrl: 'http://127.0.0.1:23451' }));
  assert.equal(urls.wsUrl, 'ws://127.0.0.1:23451/client-ws');
  assert.equal(resolveBackgroundUrl('', urls.baseUrl), 'http://127.0.0.1:23451/bg/ceiling-window-room-night.jpeg');
});
for (const host of ['localhost','127.0.0.1','[::1]']) test(`stored loopback background follows changed backend: ${host}`, () => {
  assert.equal(resolveBackgroundUrl(`http://${host}:12393/bg/a.jpg?q=1#x`, 'http://127.0.0.1:23451'),
    'http://127.0.0.1:23451/bg/a.jpg?q=1#x');
});
test('remote and non-HTTP user backgrounds stay unchanged', () => {
  for(const value of ['https://example.com/bg/a.jpg','data:image/png;base64,eA==','blob:http://localhost:12393/id','/bg/a.jpg'])
    assert.equal(resolveBackgroundUrl(value,'http://127.0.0.1:23451'),value);
});
test('only websocket address derives matching base; no stored addresses keeps legacy defaults', () => {
  assert.equal(readBackendUrls(storage({ wsUrl:'wss://localhost:23451/client-ws' })).baseUrl,'https://localhost:23451');
  assert.equal(readBackendUrls().baseUrl,'http://127.0.0.1:12393');
  assert.equal(readBackendUrls().wsUrl,'ws://127.0.0.1:12393/client-ws');
});
test('providers use the shared resolver without a background/websocket provider cycle', () => {
  const bg = fs.readFileSync('src/renderer/src/context/bgurl-context.tsx','utf8');
  const ws = fs.readFileSync('src/renderer/src/context/websocket-context.tsx','utf8');
  assert.ok(bg.includes('rendererBackendUrls()') && bg.includes('resolveBackgroundUrl('));
  assert.ok(!bg.includes('useWebSocket'));
  assert.ok(ws.includes('rendererBackendUrls()'));
});
