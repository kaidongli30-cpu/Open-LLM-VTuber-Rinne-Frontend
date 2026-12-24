// MON-277: every redraw of the first-run window pulled the cursor out of the
// DeepSeek key field.  This renders the real window in a hidden Electron window,
// pushes download progress and types into the field.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import electron from 'electron';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const run = promisify(execFile);
const fixture = resolve('tests/fixtures/first-run-key-focus');
const typed = 'sk-test-abcdefgh';
const noDisplay = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;

test('first run: the key field keeps focus through progress pushes and typing', {
  timeout: 180_000, skip: noDisplay ? 'Electron needs a display; run the tests under xvfb-run' : false,
}, async (t) => {
  const output = await mkdtemp(join(tmpdir(), 'rinne-first-run-focus-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  await build({
    configFile: false, root: fixture, base: './', logLevel: 'error', plugins: [react()],
    // The renderer aliases from electron.vite.config.ts.
    resolve: {
      alias: {
        '@': resolve('src/renderer/src'),
        '@framework': resolve('src/renderer/WebSDK/Framework/src'),
        '@cubismsdksamples': resolve('src/renderer/WebSDK/src'),
        '@motionsyncframework': resolve('src/renderer/MotionSync/Framework/src'),
        '@motionsync': resolve('src/renderer/MotionSync/src'),
        '/src': resolve('src/renderer/src'),
      },
    },
    build: { outDir: join(output, 'page'), emptyOutDir: true },
  });
  const env = { ...process.env, FOCUS_TEST_TEXT: typed, FOCUS_TEST_USER_DATA: join(output, 'user-data') };
  delete env.ELECTRON_RUN_AS_NODE;
  // Chromium refuses to start its sandbox as root, which is how containers run.
  const flags = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
  const { stdout } = await run(electron, [...flags, join(fixture, 'main.cjs'), join(output, 'page', 'index.html')], { env, timeout: 90_000 });
  const line = stdout.split(/\r?\n/).find((item) => item.startsWith('FOCUS_RESULT '));
  assert.ok(line, `no result from the page: ${stdout.slice(-500)}`);
  const result = JSON.parse(line.slice('FOCUS_RESULT '.length));
  assert.deepEqual(result, {
    focusedAfterClick: true, focusedAfterPushes: true, focusedAfterTyping: true, value: typed,
  });
});
