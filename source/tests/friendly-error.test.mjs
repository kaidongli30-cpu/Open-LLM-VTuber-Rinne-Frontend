import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name) => {
      if (name in modules) return modules[name];
      throw new Error(`Missing mock module: ${name}`);
    },
    ...globals,
  }, { filename: file });
  return module.exports;
}

const friendly = compile('src/renderer/src/utils/friendly-error.ts');
const plain = (value) => JSON.parse(JSON.stringify(value));
const locales = Object.fromEntries(
  ['zh', 'en', 'ja'].map((lang) => [lang, JSON.parse(fs.readFileSync(`src/renderer/src/locales/${lang}/translation.json`, 'utf8'))]),
);

function makeT(lang) {
  const dict = locales[lang];
  return (key, options = {}) => {
    const value = key.split('.').reduce((acc, part) => acc?.[part], dict);
    assert.equal(typeof value, 'string', `Missing translation ${lang}.${key}`);
    return value.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options[name] ?? ''));
  };
}

test('sanitizeErrorForLog redacts JSON keys with spaces/escapes, single quotes, query params, short tokens, paths with spaces, and truncates', () => {
  const cases = [
    ['{"api_key": "first second", "x-api-key": "abc"}', /first|second|:"abc"|: "abc"/],
    ['{"api_key": "part1 \\"quoted\\" part2"}', /part1|quoted|part2/],
    ["{'api_key': 'single quote secret', 'token': 'x \\'y\\' z'}", /single|quote|secret|\bx\b|\by\b|\bz\b/],
    ['Error: Authorization: Bearer eyJhbGci.secret123456 failed with sk-proj-abcd1234efgh5678 and AIzaSyD1234567890abcdef', /eyJhbGci|sk-proj-|AIzaSyD/],
    ['GET https://user:pass123@api.example.com/v1?key=s1&token=t2&api_key=mysecret99', /pass123|=s1|=t2|mysecret99/],
    ['Bearer abc', /\babc\b/],
    ['secret=short1 password=pw2 token=tk3', /short1|pw2|tk3/],
    ['ENOENT C:\\Users\\John Doe\\AppData\\secret.json /Users/Jane Smith/.config /home/carol lee/key', /John|Doe|Jane|Smith|carol|lee/],
  ];
  for (const [raw, forbidden] of cases) {
    const cleaned = friendly.sanitizeErrorForLog(raw);
    assert.doesNotMatch(cleaned, forbidden, `Leaked in: ${cleaned}`);
  }
  assert.equal(friendly.sanitizeErrorForLog('Bearer tok_123456'), 'Bearer [REDACTED]');

  // Cross-realm Error created in another VM context must still serialize and truncate safely.
  const crossRealmErr = vm.runInNewContext('new Error("api_key=crossRealmSecret " + "x".repeat(400))');
  const truncated = friendly.sanitizeErrorForLog(crossRealmErr);
  assert.doesNotMatch(truncated, /crossRealmSecret/);
  assert.ok(truncated.length <= 301);
  assert.ok(truncated.endsWith('…'));
});

test('formatBackendError classifies real backend errors, default-denies unknown raw strings, and allows known localized ui_messages', () => {
  for (const lang of ['zh', 'en', 'ja']) {
    const t = makeT(lang);
    assert.equal(
      friendly.formatBackendError("Conversation error: Error code: 401 - {'type': 'error', 'error': {'type': 'authentication_error', 'message': 'invalid x-api-key'}}", t),
      t('error.backendAuth'),
      `${lang} anthropic 401`,
    );
    assert.equal(
      friendly.formatBackendError('Conversation error: Error code: 403 - PermissionDeniedError', t),
      t('error.backendAuth'),
      `${lang} 403`,
    );
    // OpenAI returns HTTP 429 with insufficient_quota: balance must take precedence over generic 429 busy.
    assert.equal(
      friendly.formatBackendError("Conversation error: Error code: 429 - {'error': {'message': 'You exceeded your current quota', 'code': 'insufficient_quota'}}", t),
      t('error.backendBalance'),
      `${lang} 429 insufficient_quota`,
    );
    assert.equal(
      friendly.formatBackendError('Conversation error: Error code: 402 - credit balance is too low', t),
      t('error.backendBalance'),
      `${lang} 402`,
    );
    assert.equal(
      friendly.formatBackendError('Conversation error: Error code: 429 - rate_limit_exceeded', t),
      t('error.backendBusy'),
      `${lang} 429 rate_limit`,
    );
    assert.equal(
      friendly.formatBackendError('Error processing agent response: HTTP 503 Service Unavailable', t),
      t('error.backendBusy'),
      `${lang} 503`,
    );
    assert.equal(
      friendly.formatBackendError('Conversation error: httpx.ConnectTimeout: Connection timed out', t),
      t('error.backendNetwork'),
      `${lang} network`,
    );
    assert.equal(
      friendly.formatBackendError('Error switching configuration: missing yaml', t, 'switch-config'),
      t('error.switchConfigFailed'),
      `${lang} switch-config`,
    );
    // Default-deny: unknown raw messages and JSON secret payloads must NEVER echo to UI.
    for (const raw of [
      "Conversation error: KeyError: 'unexpected_internal_field'",
      '{"api_key": "custom-secret-key", "detail": "failed"}',
      "{'token': 'short123'}",
      'unclassified internal failure text',
    ]) {
      assert.equal(friendly.formatBackendError(raw, t), t('error.backendGeneric'), `${lang} default-deny: ${raw}`);
    }
    // Known localized ui_messages.py outputs pass through untouched.
    assert.equal(
      friendly.formatBackendError('The conversation could not continue. Please try again.', t),
      'The conversation could not continue. Please try again.',
    );
    assert.equal(
      friendly.formatBackendError('会話を続けられませんでした。もう一度お試しください。', t),
      '会話を続けられませんでした。もう一度お試しください。',
    );
  }
});

test('formatGroupError and formatOutfitError strictly use closed sets and never echo arbitrary tails or dynamic IDs', () => {
  for (const lang of ['zh', 'en', 'ja']) {
    const t = makeT(lang);
    assert.equal(friendly.formatGroupError('陪看还没开始。服务返回 HTTP 503。', t), '陪看还没开始。服务返回 HTTP 503。');
    assert.equal(friendly.formatGroupError('Watch together did not start. Rate limited. Try again shortly.', t), 'Watch together did not start. Rate limited. Try again shortly.');
    // Dynamic member IDs (even if disguised as keys/tokens) are mapped to fixed localized messages without echoing the ID.
    assert.equal(friendly.formatGroupError('Invitee sk-1234567890abcdef does not exist', t), t('error.groupInviteeNotFound'));
    assert.equal(friendly.formatGroupError('Invitee custom-secret-key is already in a group', t), t('error.groupInviteeAlreadyInGroup'));
    assert.equal(friendly.formatGroupError('Target Bearer-secret is not in any group', t), t('error.groupTargetNotInGroup'));
    assert.equal(friendly.formatGroupError('Only group owner or self can remove members', t), t('error.groupOwnerOnly'));
    for (const blocked of [
      '陪看还没开始。Bearer abcdefgh',
      'Watch together did not start. custom arbitrary suffix',
      '{"api_key": "first second"}',
      "{'token': 'abc'}",
      '陪看还没开始。https://u:p@example.com?key=123',
      'Traceback (most recent call last): boom',
      'arbitrary unknown backend message with custom_secret_xyz',
    ]) {
      assert.equal(friendly.formatGroupError(blocked, t), t('error.backendGeneric'), `${lang} must reject: ${blocked}`);
    }
  }

  assert.equal(
    friendly.formatOutfitError('凛祢还在说话，请等本轮播放结束后再换装', 'fallback'),
    '凛祢还在说话，请等本轮播放结束后再换装',
  );
  assert.equal(friendly.formatOutfitError('FileNotFoundError: C:\\Users\\Alice\\x', 'fallback'), 'fallback');
  assert.equal(friendly.formatOutfitError('arbitrary secret payload', 'fallback'), 'fallback');
});

test('formatDeviceError handles permissions, busy devices, missing devices, cross-realm errors, and silent screen cancel', () => {
  const t = makeT('zh');
  const named = (name, message = '') => Object.assign(new Error(message), { name });
  const crossRealmNotAllowed = vm.runInNewContext('Object.assign(new Error("Permission denied"), { name: "NotAllowedError" })');

  assert.deepEqual(plain(friendly.formatDeviceError('screen', named('AbortError', 'cancelled'), t)), { message: '', silent: true });
  assert.equal(friendly.formatDeviceError('screen', crossRealmNotAllowed, t).message, t('error.screenPermissionOrCancel'));
  assert.equal(friendly.formatDeviceError('screen', new Error('boom'), t).message, t('error.failedStartScreenCapture'));

  assert.equal(friendly.formatDeviceError('camera', crossRealmNotAllowed, t).message, t('error.cameraPermissionDenied'));
  assert.equal(friendly.formatDeviceError('camera', named('NotFoundError'), t).message, t('error.noCameraFound'));
  assert.equal(friendly.formatDeviceError('camera', named('NotReadableError'), t).message, t('error.cameraInUse'));
  assert.equal(friendly.formatDeviceError('camera', new Error(t('error.noCameraFound')), t).message, t('error.noCameraFound'));
  assert.equal(friendly.formatDeviceError('backgroundCamera', new Error('raw internal error'), t).message, t('error.failedStartBackgroundCamera'));

  assert.equal(friendly.formatDeviceError('mic', crossRealmNotAllowed, t).message, t('error.micPermissionDenied'));
  assert.equal(friendly.formatDeviceError('mic', named('NotFoundError'), t).message, t('error.noMicFound'));
  assert.equal(friendly.formatDeviceError('mic', named('NotReadableError'), t).message, t('error.micInUse'));
  assert.equal(friendly.formatDeviceError('mic', new Error('onnx failure'), t).message, t('error.failedStartVAD'));
  assert.doesNotMatch(friendly.formatDeviceError('mic', new Error('onnx failure'), t).message, /onnx|VAD/i);
});

test('formatUploadError maps server/clipboard/network/video causes, cross-realm errors, and partial multi-file uploads', () => {
  const { UploadError, formatUploadError } = friendly;
  for (const lang of ['zh', 'en', 'ja']) {
    const t = makeT(lang);
    assert.equal(
      formatUploadError(new UploadError('Unsupported clipboard image format: image/bmp', { kind: 'clipboard_format' }), t, { clipboard: true }),
      t('error.uploadClipboardFormat'),
    );
    assert.equal(
      formatUploadError(new UploadError('Failed to read a.png from the clipboard', { kind: 'clipboard_read' }), t, { clipboard: true }),
      t('error.uploadClipboardRead'),
    );
    assert.equal(
      formatUploadError(vm.runInNewContext('new TypeError("Failed to fetch")'), t),
      t('error.uploadNetwork'),
    );
    assert.equal(
      formatUploadError(new UploadError('video exceeds the 2048 MB local library limit', { kind: 'server', status: 400, serverMessage: 'video exceeds the 2048 MB local library limit' }), t),
      t('error.uploadTooLargeLimit', { limit: '2048' }),
    );
    assert.equal(
      formatUploadError(new UploadError('too big', { kind: 'server', status: 413 }), t),
      t('error.uploadTooLarge'),
    );
    assert.equal(
      formatUploadError(new UploadError('lossless video segments still exceed the 70 MiB limit', { kind: 'server', status: 400, serverMessage: 'lossless video segments still exceed the 70 MiB limit' }), t),
      t('error.uploadVideoSegmentsTooLarge'),
    );
    assert.equal(
      formatUploadError(new UploadError('video filename extension is unsupported', { kind: 'server', status: 400, serverMessage: 'video filename extension is unsupported' }), t),
      t('error.uploadUnsupportedType'),
    );
    assert.equal(
      formatUploadError(new UploadError('ffmpeg is required for video processing', { kind: 'server', status: 400, serverMessage: 'ffmpeg is required for video processing' }), t),
      t('error.uploadVideoToolMissing'),
    );
    assert.equal(
      formatUploadError(new UploadError('video processing timed out', { kind: 'server', status: 400, serverMessage: 'video processing timed out' }), t),
      t('error.uploadVideoTimeout'),
    );
    assert.equal(
      formatUploadError(new UploadError('file does not contain a readable video stream', { kind: 'server', status: 400, serverMessage: 'file does not contain a readable video stream' }), t),
      t('error.uploadVideoInvalid'),
    );
    assert.equal(
      formatUploadError(new UploadError('internal', { kind: 'server', status: 500 }), t),
      t('error.uploadServerError'),
    );
    assert.equal(
      formatUploadError(
        new UploadError('video exceeds the 2048 MB local library limit', {
          kind: 'server', status: 400, serverMessage: 'video exceeds the 2048 MB local library limit',
          uploadedCount: 2, failedCount: 1,
        }),
        t,
      ),
      t('error.uploadPartial', {
        succeeded: 2,
        failed: 1,
        reason: t('error.uploadTooLargeLimit', { limit: '2048' }),
      }),
    );
  }
});

function mountAttachmentContext({ fetchImpl, fileReaderImpl }) {
  const toasts = [];
  const errors = [];
  let stateAttachments = [];
  let stateClipboard = [];
  let capturedValue = null;
  const t = makeT('zh');

  const React = {
    createContext: () => ({ Provider: ({ value, children }) => { capturedValue = value; return children; } }),
    useCallback: (fn) => fn,
    useContext: () => capturedValue,
    useEffect: () => {},
    useMemo: (fn) => fn(),
    useRef: (initial) => ({ current: initial }),
    useState: (initial) => {
      let current = initial;
      return [current, (updater) => {
        current = typeof updater === 'function' ? updater(current) : updater;
        if (Array.isArray(current) && current[0]?.data) stateClipboard = current;
        else if (Array.isArray(current) && current[0]?.file_id) stateAttachments = current;
      }];
    },
  };
  const jsx = (type, props) => (typeof type === 'function' ? type(props) : { type, props });

  const mod = compile('src/renderer/src/context/attachment-context.tsx', {
    react: React,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    i18next: { default: { t: Object.assign((k, o) => t(k, o), { bind: () => (k, o) => t(k, o) }) } },
    './websocket-context': { defaultBaseUrl: 'http://127.0.0.1:12393' },
    '@/components/ui/toaster': { toaster: { create: (toast) => toasts.push(toast) } },
    '@/utils/friendly-error': friendly,
  }, {
    console: { warn() {}, error: (...args) => errors.push(args.join(' ')) },
    window: { localStorage: { getItem: () => null } },
    FormData: class { append() {} },
    File: class { constructor(_parts, name, opts) { this.name = name; this.type = opts?.type || ''; this.lastModified = opts?.lastModified || 0; } },
    FileReader: fileReaderImpl,
    fetch: fetchImpl,
  });

  mod.AttachmentProvider({ children: null });
  return { mod, value: capturedValue, toasts, errors, t, getAttachments: () => stateAttachments, getClipboard: () => stateClipboard };
}

test('uploadWithNotice commits and returns succeeded files when a batch partially fails', async () => {
  let callCount = 0;
  const ctx = mountAttachmentContext({
    fetchImpl: async () => {
      callCount += 1;
      if (callCount === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ file: { file_id: 'f1', name: 'ok.png', relative_path: 'images/ok.png', kind: 'image', mime_type: 'image/png', size: 10 } }),
        };
      }
      return {
        ok: false,
        status: 400,
        json: async () => ({ error: 'video filename extension is unsupported' }),
      };
    },
  });

  const returned = await ctx.mod.uploadWithNotice(ctx.value.uploadFiles, [
    { name: 'ok.png', type: 'image/png' },
    { name: 'bad.mkv', type: 'video/x-matroska' },
  ]);

  assert.equal(returned.length, 1);
  assert.equal(returned[0].file_id, 'f1');
  assert.equal(ctx.getAttachments().length, 1);
  assert.equal(ctx.toasts.length, 1);
  assert.equal(ctx.toasts[0].duration, friendly.ERROR_TOAST_DURATION);
  assert.deepEqual(plain(ctx.toasts[0].meta), plain(friendly.ERROR_TOAST_META));
  assert.equal(
    ctx.toasts[0].title,
    ctx.t('error.uploadPartial', { succeeded: 1, failed: 1, reason: ctx.t('error.uploadUnsupportedType') }),
  );
  assert.equal(ctx.errors.length, 1);
});

test('addClipboardImages keeps partial-success count even when first failure is a plain non-UploadError', async () => {
  let readIndex = 0;
  class MixedFileReader {
    listeners = {};
    addEventListener(name, fn) { this.listeners[name] = fn; }
    readAsDataURL() {
      readIndex += 1;
      if (readIndex === 1) {
        throw new Error('plain DOMException while reading');
      }
      this.result = 'data:image/png;base64,AAAA';
      this.listeners.load?.();
    }
  }
  const ctx = mountAttachmentContext({
    fileReaderImpl: MixedFileReader,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ file: { file_id: 'c2', name: 'ok.png', relative_path: 'images/ok.png', kind: 'image', mime_type: 'image/png', size: 10 } }),
    }),
  });

  const added = await ctx.value.addClipboardImages([
    { name: 'broken.png', type: 'image/png', lastModified: 1 },
    { name: 'ok.png', type: 'image/png', lastModified: 2 },
  ]);

  assert.equal(added.length, 1);
  assert.equal(added[0].file_id, 'c2');
  assert.equal(ctx.getClipboard().length, 1);
  assert.equal(ctx.toasts.length, 1);
  assert.equal(
    ctx.toasts[0].title,
    ctx.t('error.uploadPartial', { succeeded: 1, failed: 1, reason: ctx.t('error.uploadClipboardFailed') }),
  );
});
