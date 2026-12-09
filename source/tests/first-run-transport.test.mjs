import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { getEventListeners } from 'node:events';
import ts from 'typescript';

// Electron is replaced with event-emitter fakes. No HTTP module, sockets, child processes or real app.
function compile(file, modules = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, URL, process: { platform: 'win32', env: {} },
    require: (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
  }, { filename: file });
  return module.exports;
}

const testOptions = compile('src/main/first-run/test-options.ts', { 'node:path': path });
const tick = () => new Promise((resolve) => { setImmediate(resolve); });
const collect = async (stream) => {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness({ proxyGate = null } = {}) {
  const h = { requests: [], sessions: [], order: [] };
  class Request extends EventEmitter {
    headers = {};
    ended = false;
    aborted = 0;
    followed = [];
    inRedirect = false;
    constructor(options) { super(); this.options = options; }
    setHeader(name, value) { this.headers[name] = value; }
    end() { this.ended = true; h.order.push('request-end'); }
    abort() {
      this.aborted += 1;
      this.emit('abort');
      this.emit('close');
    }
    redirect(status, target) {
      this.target = target;
      this.inRedirect = true;
      this.emit('redirect', status, 'GET', target, {});
      this.inRedirect = false;
    }
    followRedirect() {
      assert.equal(this.inRedirect, true, 'followRedirect must happen synchronously in redirect');
      this.followed.push(this.target);
    }
    respond() {
      const incoming = new EventEmitter();
      Object.assign(incoming, {
        statusCode: 206, statusMessage: 'Partial Content', headers: { 'content-range': 'bytes 3-5/6' },
        rawHeaders: ['Content-Range', 'bytes 3-5/6'], httpVersion: '1.1',
        destroyed: 0, paused: 0, resumed: 0,
        destroy() { this.destroyed += 1; },
        pause() { this.paused += 1; },
        resume() { this.resumed += 1; },
      });
      this.emit('response', incoming);
      return incoming;
    }
  }
  const electron = {
    net: { request(options) {
      h.order.push('request');
      const request = new Request(options);
      h.requests.push(request);
      return request;
    } },
    session: {
      get defaultSession() { assert.fail('default session must never be touched'); },
      fromPartition(partition, options) {
        const isolated = {
          partition, options, proxies: [],
          async setProxy(config) {
            this.proxies.push(config);
            h.order.push('set-proxy');
            if (proxyGate) await proxyGate.promise;
            h.order.push('proxy-ready');
          },
        };
        h.sessions.push(isolated);
        return isolated;
      },
    },
  };
  Object.assign(h, compile('src/main/first-run/transport.ts', {
    electron, 'node:stream': { PassThrough }, './test-options': testOptions,
  }));
  h.start = async ({ testMode = true, url = 'http://127.0.0.1:23454/file', headers = {},
    controller = new AbortController(), transport = null } = {}) => {
    const send = transport ?? h.createRequestFile({ testMode });
    const promise = send(url, headers, controller.signal);
    promise.catch(() => {});
    await tick();
    const request = h.requests.at(-1);
    assert.ok(request, 'fake request was created');
    return { promise, request, controller };
  };
  return h;
}

test('factories are lazy and production preserves system proxy routing', async () => {
  const h = harness();
  h.createRequestFile({ testMode: true });
  assert.equal(h.sessions.length, 0);
  assert.equal(h.requests.length, 0);
  const { promise, request } = await h.start({ transport: h.requestFile, url: 'https://example.invalid/file' });
  assert.equal(h.sessions.length, 0);
  assert.equal(request.options.redirect, 'manual');
  assert.equal('session' in request.options, false);
  const raw = request.respond();
  const response = await promise;
  const body = collect(response);
  raw.emit('data', Buffer.from('ok'));
  raw.emit('end');
  assert.equal(await body, 'ok');
});

test('test session waits for direct proxy setup before net.request and is private/in-memory', async () => {
  const gate = deferred();
  const h = harness({ proxyGate: gate });
  const send = h.createRequestFile({ testMode: true });
  const controller = new AbortController();
  const promise = send('http://127.0.0.1:23454/file', {}, controller.signal);
  assert.equal(h.sessions.length, 1);
  assert.equal(h.requests.length, 0);
  assert.ok(!h.sessions[0].partition.startsWith('persist:'));
  assert.equal(h.sessions[0].options.cache, false);
  assert.equal(h.sessions[0].proxies[0].mode, 'direct');
  gate.resolve();
  await tick();
  assert.ok(h.order.indexOf('proxy-ready') < h.order.indexOf('request'));
  assert.equal(h.requests[0].options.session, h.sessions[0]);
  const raw = h.requests[0].respond();
  const stream = await promise;
  const body = collect(stream);
  raw.emit('end');
  await body;
  const second = await h.start({ transport: send });
  assert.equal(h.sessions.length, 1, 'one factory reuses its isolated session');
  const rawSecond = second.request.respond();
  const secondBody = collect(await second.promise);
  rawSecond.emit('end');
  await secondBody;
  const other = await h.start();
  assert.equal(h.sessions.length, 2);
  assert.notEqual(h.sessions[0].partition, h.sessions[1].partition);
  const rawOther = other.request.respond();
  const otherBody = collect(await other.promise);
  rawOther.emit('end');
  await otherBody;
});

test('HTTP 308 and other redirect statuses are followed synchronously; Range and response metadata survive', async () => {
  const h = harness();
  const { promise, request, controller } = await h.start({ headers: { Range: 'bytes=3-' } });
  const statuses = [301, 302, 303, 307, 308];
  statuses.forEach((status, index) => request.redirect(status, `http://127.0.0.1:23454/hop-${index}`));
  assert.equal(request.followed.length, statuses.length);
  assert.equal(request.headers.Range, 'bytes=3-');
  assert.equal(request.options.redirect, 'manual');
  const raw = request.respond();
  const response = await promise;
  assert.equal(response.statusCode, 206);
  assert.equal(response.headers['content-range'], 'bytes 3-5/6');
  assert.equal(typeof response[Symbol.asyncIterator], 'function');
  const body = collect(response);
  raw.emit('data', Buffer.from('def'));
  raw.emit('end');
  request.emit('close');
  assert.equal(await body, 'def');
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  controller.abort();
  assert.equal(request.aborted, 0);
});

const forbiddenPorts = [12393, 12394, 12395, 9880, 6099, 6185, 26199, 22394, 22395, 26099, 26185, 7897, 40000];
const blocked = [
  ...forbiddenPorts.map((port) => `http://127.0.0.1:${port}/file`),
  'https://outside.invalid/file', 'http://outside.invalid:23454/file', 'http://localhost:23454/file',
  'http://[::1]:23454/file', 'http://127.1:23454/file', 'http://2130706433:23454/file',
  'http://127.0.0.1:023454/file', 'http://127.0.0.1:0/file', 'http://127.0.0.1:65536/file',
  'http://127.0.0.1/file', 'https://127.0.0.1:23454/file',
  'http://127.0.0.1:23454@outside.invalid/file', 'http://127.0.0.1:23454\\@outside.invalid/file',
  'file:///G:/fixture', 'ftp://outside.invalid/file',
];

test('test mode rejects unsafe first URLs before session creation or net.request', async (t) => {
  for (const url of blocked) {
    await t.test(url, async () => {
      const h = harness();
      const controller = new AbortController();
      await assert.rejects(h.createRequestFile({ testMode: true })(url, {}, controller.signal));
      assert.equal(h.sessions.length, 0);
      assert.equal(h.requests.length, 0);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    });
  }
});

test('every redirect hop is rechecked and unsafe targets are never followed, including 308', async (t) => {
  for (const url of blocked) {
    await t.test(url, async () => {
      const h = harness();
      const { promise, request, controller } = await h.start();
      request.redirect(302, 'http://127.0.0.1:23454/safe-1');
      request.redirect(308, 'http://127.0.0.1:23456/safe-2');
      request.redirect(308, url);
      await assert.rejects(promise);
      assert.deepEqual(request.followed, ['http://127.0.0.1:23454/safe-1', 'http://127.0.0.1:23456/safe-2']);
      assert.equal(request.aborted, 1);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    });
  }
});

test('production can follow HTTPS CDN redirects but rejects non-HTTP redirects', async () => {
  const h = harness();
  const { promise, request } = await h.start({ testMode: false, url: 'https://example.invalid/file' });
  request.redirect(308, 'https://cdn.invalid/file');
  request.redirect(302, 'file:///G:/fixture');
  await assert.rejects(promise, /invalid download URL/);
  assert.deepEqual(request.followed, ['https://cdn.invalid/file']);
  assert.equal(h.sessions.length, 0);
  assert.equal(request.aborted, 1);
});

test('redirect loops stop after ten accepted hops', async () => {
  const h = harness();
  const { promise, request } = await h.start();
  for (let i = 0; i < 11; i += 1) request.redirect(308, `http://127.0.0.1:23454/hop-${i}`);
  await assert.rejects(promise, /too many redirects/);
  assert.equal(request.followed.length, 10);
  assert.equal(request.aborted, 1);
});

test('an already aborted signal creates neither session nor request', async () => {
  const h = harness();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(h.createRequestFile({ testMode: true })('http://127.0.0.1:23454/file', {}, controller.signal), /cancelled/);
  assert.equal(h.sessions.length, 0);
  assert.equal(h.requests.length, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('cancel while proxy setup is pending rejects promptly and never later creates a request', async () => {
  const gate = deferred();
  const h = harness({ proxyGate: gate });
  const controller = new AbortController();
  const promise = h.createRequestFile({ testMode: true })('http://127.0.0.1:23454/file', {}, controller.signal);
  controller.abort();
  await assert.rejects(promise, /cancelled/);
  gate.resolve();
  await tick();
  assert.equal(h.requests.length, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('failed proxy setup rejects before any request rather than using the system proxy', async () => {
  const gate = deferred();
  const h = harness({ proxyGate: gate });
  const controller = new AbortController();
  const promise = h.createRequestFile({ testMode: true })('http://127.0.0.1:23454/file', {}, controller.signal);
  gate.reject(new Error('proxy setup failed'));
  await assert.rejects(promise, /proxy setup failed/);
  assert.equal(h.requests.length, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('cancel before headers aborts request and destroys any late response', async () => {
  const h = harness();
  const { promise, request, controller } = await h.start();
  controller.abort();
  await assert.rejects(promise, /cancelled/);
  const late = request.respond();
  assert.equal(late.destroyed, 1);
  assert.equal(request.aborted, 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('cancel after response resolution destroys both the response stream and raw source', async () => {
  const h = harness();
  const { promise, request, controller } = await h.start();
  const raw = request.respond();
  const response = await promise;
  const body = collect(response);
  raw.emit('data', Buffer.from('partial'));
  controller.abort();
  await assert.rejects(body, /cancelled/);
  assert.equal(response.destroyed, true);
  assert.equal(raw.destroyed, 1);
  assert.equal(request.aborted, 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('consumer destroy aborts the underlying transaction', async () => {
  const h = harness();
  const { promise, request, controller } = await h.start();
  const raw = request.respond();
  const response = await promise;
  response.destroy();
  await tick();
  assert.equal(raw.destroyed, 1);
  assert.equal(request.aborted, 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('request and raw response failures settle and clean listeners', async (t) => {
  for (const event of ['error', 'abort']) {
    await t.test(`request ${event}`, async () => {
      const h = harness();
      const { promise, request, controller } = await h.start();
      request.emit(event, new Error('request failed'));
      await assert.rejects(promise);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    });
  }
  for (const event of ['error', 'aborted']) {
    await t.test(`response ${event}`, async () => {
      const h = harness();
      const { promise, request, controller } = await h.start();
      const raw = request.respond();
      const response = await promise;
      const body = collect(response);
      raw.emit(event, new Error('response failed'));
      await assert.rejects(body);
      assert.equal(response.destroyed, true);
      assert.equal(raw.destroyed, 1);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    });
  }
});

test('request close before response callback does not reject a later successful response', async () => {
  const h = harness();
  const { promise, request, controller } = await h.start();
  request.emit('close');
  await tick();
  assert.equal(request.aborted, 0);
  const raw = request.respond();
  const response = await promise;
  const body = collect(response);
  raw.emit('data', Buffer.from('later response'));
  raw.emit('end');
  assert.equal(await body, 'later response');
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('request close between response headers and body end does not interrupt data', async () => {
  const h = harness();
  const { promise, request, controller } = await h.start();
  const raw = request.respond();
  const response = await promise;
  const body = collect(response);
  raw.emit('data', Buffer.from('before '));
  request.emit('close');
  await tick();
  assert.equal(response.destroyed, false);
  assert.equal(raw.destroyed, 0);
  assert.equal(request.aborted, 0);
  raw.emit('data', Buffer.from('after'));
  raw.emit('end');
  assert.equal(await body, 'before after');
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('close without headers remains cancellable by the caller timeout signal', async () => {
  const h = harness();
  const { promise, request, controller } = await h.start();
  request.emit('close');
  await tick();
  assert.equal(request.aborted, 0);
  controller.abort();
  await assert.rejects(promise, /cancelled/);
  assert.equal(request.aborted, 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('incoming error or aborted still destroys the response after request close', async (t) => {
  for (const event of ['error', 'aborted']) {
    await t.test(event, async () => {
      const h = harness();
      const { promise, request, controller } = await h.start();
      const raw = request.respond();
      const response = await promise;
      const body = collect(response);
      request.emit('close');
      raw.emit(event, new Error('incoming failed after close'));
      await assert.rejects(body);
      assert.equal(response.destroyed, true);
      assert.equal(raw.destroyed, 1);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    });
  }
});

test('httpsOnly: the first address and every redirect hop must be https, and nothing else changes (MON-269)', { timeout: 5000 }, async () => {
  for (const url of ['http://example.invalid/file', 'ftp://example.invalid/file', 'file:///G:/fixture']) {
    const h = harness();
    await assert.rejects(h.createRequestFile({ httpsOnly: true })(url, {}, new AbortController().signal), undefined, url);
    assert.equal(h.requests.length, 0);
    assert.equal(h.sessions.length, 0);
  }
  await assert.rejects(harness().createRequestFile({ httpsOnly: true })('http://example.invalid/file', {}, new AbortController().signal),
    /must be https/);
  const h = harness();
  const { promise, request, controller } = await h.start({ transport: h.createRequestFile({ httpsOnly: true }), url: 'https://example.invalid/file' });
  request.redirect(308, 'https://cdn.invalid/file');
  request.redirect(302, 'http://cdn.invalid/plain');
  await assert.rejects(promise, /must be https/);
  assert.deepEqual(request.followed, ['https://cdn.invalid/file']);
  assert.equal(request.aborted, 1);
  assert.equal(h.sessions.length, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('without httpsOnly production still accepts http; test mode ignores httpsOnly and stays loopback-only', { timeout: 5000 }, async () => {
  const h = harness();
  const plain = await h.start({ testMode: false, url: 'http://example.invalid/file' });
  assert.equal(plain.request.options.url, 'http://example.invalid/file');
  const test = await h.start({ transport: h.createRequestFile({ testMode: true, httpsOnly: true }), url: 'http://127.0.0.1:23454/file' });
  assert.equal(test.request.options.url, 'http://127.0.0.1:23454/file');
  await assert.rejects(h.createRequestFile({ testMode: true, httpsOnly: true })('https://example.invalid/file', {}, new AbortController().signal),
    /must use http:\/\/127\.0\.0\.1/);
});
