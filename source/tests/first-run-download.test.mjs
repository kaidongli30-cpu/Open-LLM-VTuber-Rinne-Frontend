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
  await new Promise((resolve) => server.listen(23456, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const destination = path.join(root, 'payload');
  const options = { destination, request, size: payload.length, sha256: hash, signal: new AbortController().signal };
  await fsp.writeFile(`${destination}.part`, payload.subarray(0, 8192));
  await downloadFile({ ...options, sources: [{ url: 'http://127.0.0.1:23456/ok' }] });
  assert.ok(ranges.includes(8192));
  assert.deepEqual(await fsp.readFile(destination), payload);
  await fsp.rm(destination);
  await downloadFile({ ...options, sources: ['404', 'wrong', 'slow', 'ok'].map((p) => ({ url: `http://127.0.0.1:23456/${p}` })), idleMs: 150 });
  assert.deepEqual(await fsp.readFile(destination), payload);
  await fsp.rm(destination);
  await fsp.rmdir(root);
});
