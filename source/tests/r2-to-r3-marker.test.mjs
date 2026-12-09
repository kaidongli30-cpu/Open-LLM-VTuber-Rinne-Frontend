import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const project=path.resolve(import.meta.dirname, '..');
const require=createRequire(project+'/package.json');
const ts=require('typescript');
const cache=new Map();
function load(name) {
 if(cache.has(name)) return cache.get(name);
 const m={exports:{}};
 const source=readFileSync(path.join(project,'src/main/first-run',name+'.ts'),'utf8');
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:m,exports:m.exports,process,Buffer,require:(id)=>id==='./location'?load('location'):require(id)});
 cache.set(name,m.exports); return m.exports;
}
const installer=load('installer');
const r2=JSON.parse(readFileSync(path.join(project,'resources/rinne-runtime-manifest.json'),'utf8')); r2.runtime_release='3.0.0-r2'; r2.pieces.find(p=>p.id==='python').version='r1';
const r3=structuredClone(r2); r3.runtime_release='3.0.0-r3'; r3.pieces.find(p=>p.id==='python').version='r2';
const root=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'r2-r3-marker-'));
test('r2 installed pieces: r3 only updates python', async (t) => {
 t.after(() => fs.rm(root, {recursive:true}));
 for(const p of r2.pieces) {
  const target=path.join(root,'runtime',p.target); await fs.mkdir(target,{recursive:true});
  await fs.writeFile(path.join(target,installer.PIECE_MARKER),JSON.stringify({id:p.id,version:p.version,runtime_release:r2.runtime_release}));
 }
 const rows=[];
 for(const p of r3.pieces) rows.push({id:p.id,ready_r2:await installer.markerMatches(root,r2.pieces.find(x=>x.id===p.id),r2.runtime_release),ready_r3:await installer.markerMatches(root,p,r3.runtime_release)});
 const sample=r3.pieces[1]; const marker=path.join(root,'runtime',sample.target,installer.PIECE_MARKER);
 assert.equal(await installer.markerMatches(root,{...sample,version:'different'},r3.runtime_release),false);
 await fs.writeFile(marker,'invalid'); assert.equal(await installer.markerMatches(root,sample,r3.runtime_release),false);
 await fs.unlink(marker); assert.equal(await installer.markerMatches(root,sample,r3.runtime_release),false);
 assert.equal(rows.filter(x=>x.ready_r2).length,11,'r2 markers accepted');
 assert.deepEqual(rows.filter(x=>!x.ready_r3).map(x=>x.id),['python'],'only python should need update');
});