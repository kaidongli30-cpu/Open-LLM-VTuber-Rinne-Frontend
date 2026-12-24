import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import ts from 'typescript';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const module = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/main/first-run/downloader.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { module, exports: module.exports, require, setInterval, clearInterval, setTimeout, clearTimeout, AbortController, AbortSignal, Date });
const { downloadFile } = module.exports;
const payload = Buffer.alloc(1024 * 128, 72);
const hash = crypto.createHash('sha256').update(payload).digest('hex');
const request = (url, headers, signal) => new Promise((resolve, reject) => { const req = http.get(url, { headers, signal }, resolve); req.on('error', reject); });
/** On a free port, so that two runs at the same time do not get in each other's way. */
const listen = (server) => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
});
test('resumes, replaces bad content, skips 404 and slow sources', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-download-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const ranges = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/404') { res.writeHead(404); res.end(); return; }
    if (req.url === '/slow') { res.writeHead(200); res.write(payload.subarray(0, 1)); return; }
    const offset = Number(req.headers.range?.match(/bytes=(\d+)-/)?.[1] ?? 0);
    ranges.push(offset);
    res.writeHead(offset ? 206 : 200, { 'Content-Length': payload.length - offset, ...(offset ? { 'Content-Range': `bytes ${offset}-${payload.length - 1}/${payload.length}` } : {}) });
    res.end(req.url === '/wrong' ? Buffer.alloc(payload.length - offset, 0) : payload.subarray(offset));
  });
  const origin = await listen(server);
  t.after(() => { server.closeAllConnections(); server.close(); });
  const destination = path.join(root, 'payload');
  const options = { destination, request, size: payload.length, sha256: hash, signal: new AbortController().signal };
  await fsp.writeFile(`${destination}.part`, payload.subarray(0, 8192));
  await downloadFile({ ...options, sources: [{ url: `${origin}/ok` }] });
  assert.ok(ranges.includes(8192));
  assert.deepEqual(await fsp.readFile(destination), payload);
  await fsp.rm(destination);
  await downloadFile({ ...options, sources: ['404', 'wrong', 'slow', 'ok'].map((p) => ({ url: `${origin}/${p}` })), idleMs: 150 });
  assert.deepEqual(await fsp.readFile(destination), payload);
  await fsp.rm(destination);
  await fsp.rmdir(root);
});

/** A fake download host: each path behaves in its own way; every request is recorded as [path, resume offset]. */
async function fakeHost(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-download-'));
  const asked = [];
  const times = (name) => asked.filter(([url]) => url === name).length;
  const timers = new Set();
  const server = http.createServer((req, res) => {
    const offset = Number(req.headers.range?.match(/bytes=(\d+)-/)?.[1] ?? 0);
    asked.push([req.url, offset]);
    const rest = payload.subarray(offset);
    const head = () => res.writeHead(offset ? 206 : 200, { 'Content-Length': rest.length,
      ...(offset ? { 'Content-Range': `bytes ${offset}-${payload.length - 1}/${payload.length}` } : {}) });
    if (req.url === '/404') { res.writeHead(404); res.end(); return; }
    if (req.url === '/wrong') { head(); res.end(Buffer.alloc(rest.length, 0)); return; }
    if (req.url === '/cut') { req.socket.destroy(); return; }
    if (req.url === '/no-range') { res.writeHead(200, { 'Content-Length': payload.length }); res.end(payload); return; }
    // Ignores Range and breaks off: after 16 KB every time, or 16 KB further on at each request.
    if (req.url === '/restarts-stuck' || req.url === '/restarts-further') {
      const sent = Math.min(payload.length, (req.url === '/restarts-stuck' ? 1 : times(req.url)) * 16384);
      res.writeHead(200, { 'Content-Length': payload.length });
      if (sent === payload.length) res.end(payload);
      else res.write(payload.subarray(0, sent), () => res.socket?.destroy());
      return;
    }
    if (req.url === '/restarts-wrong') { res.writeHead(200, { 'Content-Length': payload.length }); res.end(Buffer.alloc(payload.length, 0)); return; }
    // Sends 8 KB, then nothing more.
    if (req.url === '/stalls' || (req.url === '/recovers' && times('/recovers') === 1)) { head(); res.write(rest.subarray(0, 8192)); return; }
    // About 130 KB/s.
    if (req.url.startsWith('/trickle')) {
      head();
      let sent = 0;
      const timer = setInterval(() => {
        res.write(rest.subarray(sent, sent + 4096)); sent += 4096;
        if (sent >= rest.length) { clearInterval(timer); res.end(); }
      }, 30);
      timers.add(timer);
      res.on('close', () => clearInterval(timer));
      return;
    }
    // Ends tidily, half way, without saying how long the file is.
    if (req.url === '/ends-early' && times('/ends-early') === 1) { res.writeHead(200); res.end(payload.subarray(0, 40000)); return; }
    head(); res.end(rest);
  });
  const origin = await listen(server);
  t.after(async () => {
    timers.forEach(clearInterval); server.closeAllConnections(); server.close();
    await fsp.rm(root, { recursive: true, force: true });
  });
  const destination = path.join(root, 'payload');
  const run = (names, extra = {}) => downloadFile({ destination, request, size: payload.length, sha256: hash,
    signal: new AbortController().signal, idleMs: 150, retryWaitMs: 20,
    sources: names.map((name) => ({ url: `${origin}${name}` })), ...extra });
  const complete = async () => assert.deepEqual(await fsp.readFile(destination), payload);
  const part = () => fsp.stat(`${destination}.part`).then((s) => s.size, () => 0);
  return { destination, asked, times, run, complete, part };
}

test('two slow sources take turns, each resuming, until the file is whole', async (t) => {
  const host = await fakeHost(t);
  await host.run(['/trickle-a', '/trickle-b'], { slowWindowMs: 120, minimumSpeed: 10_000_000, idleMs: 2000 });
  await host.complete();
  assert.ok(host.times('/trickle-a') >= 2, 'it went round again');
  assert.ok(host.times('/trickle-b') >= 1);
  assert.deepEqual(host.asked.slice(1).filter(([, offset]) => offset === 0), [], 'nothing started over');
});

test('a preferred source that recovers is used again', async (t) => {
  const host = await fakeHost(t);
  await host.run(['/recovers', '/stalls']);
  await host.complete();
  assert.deepEqual(host.asked.map(([url]) => url), ['/recovers', '/stalls', '/recovers']);
  assert.deepEqual(host.asked.map(([, offset]) => offset), [0, 8192, 16384]);
});

test('with nothing arriving it waits, tries once more, and says the network is at fault', async (t) => {
  const host = await fakeHost(t);
  await assert.rejects(host.run(['/cut', '/cut']), (error) => error.from === 'network');
  assert.equal(host.asked.length, 12, 'two rounds of three tries each');
});

test('sources that answer with an error or wrong bytes are not asked round after round', async (t) => {
  const host = await fakeHost(t);
  await assert.rejects(host.run(['/404', '/wrong']), (error) => error.message === 'size or sha256 mismatch' && error.from !== 'network');
  assert.equal(host.asked.length, 4);
  await assert.rejects(host.run(['/404', '/404']), (error) => error.message === 'HTTP 404' && error.from === 'source');
  assert.equal(host.asked.length, 10);
  assert.equal(await host.part(), 0);
});

test('a source that cannot resume does not throw away what is already there while another can', async (t) => {
  const host = await fakeHost(t);
  await fsp.writeFile(`${host.destination}.part`, payload.subarray(0, 8192));
  await host.run(['/no-range', '/ok']);
  await host.complete();
  assert.deepEqual(host.asked, [['/no-range', 8192], ['/ok', 8192]]);
});

test('a source that cannot resume starts over when the others bring nothing, or when it is the only one', async (t) => {
  const host = await fakeHost(t);
  await fsp.writeFile(`${host.destination}.part`, payload.subarray(0, 8192));
  await host.run(['/no-range', '/cut']);
  await host.complete();
  await fsp.rm(host.destination);
  await fsp.writeFile(`${host.destination}.part`, payload.subarray(0, 8192));
  host.asked.length = 0;
  await host.run(['/no-range']);
  await host.complete();
  assert.equal(host.asked.length, 1);
});

test('a connection that ends early keeps what arrived and carries on from it', async (t) => {
  const host = await fakeHost(t);
  await host.run(['/ends-early']);
  await host.complete();
  assert.deepEqual(host.asked, [['/ends-early', 0], ['/ends-early', 40000]]);
});

test('a part that turns out wrong is thrown away and the file fetched again at once', { timeout: 20_000 }, async (t) => {
  const host = await fakeHost(t);
  // A minute's pause would run into the time limit: the whole file is asked for straight away.
  for (const left of [Buffer.alloc(8192, 0), Buffer.alloc(payload.length, 0)]) {
    await fsp.writeFile(`${host.destination}.part`, left);
    await host.run(['/ok'], { retryWaitMs: 60_000 });
    await host.complete();
    await fsp.rm(host.destination);
  }
  assert.deepEqual(host.asked, [['/ok', 8192], ['/ok', 0], ['/ok', 0]]);
  host.asked.length = 0;
  await fsp.writeFile(`${host.destination}.part`, Buffer.alloc(8192, 0));
  await host.run(['/404', '/ok'], { retryWaitMs: 60_000 });
  await host.complete();
  assert.deepEqual(host.asked.filter(([url]) => url === '/ok'), [['/ok', 8192], ['/ok', 0]]);
});

test('a source that has to start over is judged on what it brings from there', { timeout: 20_000 }, async (t) => {
  const host = await fakeHost(t);
  // More is there already than the first two rounds from nothing can bring.
  await fsp.writeFile(`${host.destination}.part`, payload.subarray(0, 100_000));
  await host.run(['/restarts-further']);
  await host.complete();
  assert.equal(host.times('/restarts-further'), 8);
});

test('a source that keeps starting over to the same place, or with wrong bytes, is given up on', { timeout: 20_000 }, async (t) => {
  const host = await fakeHost(t);
  await assert.rejects(host.run(['/restarts-stuck']), (error) => error.from === 'network');
  assert.equal(host.times('/restarts-stuck'), 9, 'three rounds of three tries each');
  await fsp.writeFile(`${host.destination}.part`, payload.subarray(0, 8192));
  await assert.rejects(host.run(['/restarts-wrong']), (error) => error.message === 'size or sha256 mismatch');
  assert.equal(host.times('/restarts-wrong'), 1);
});
