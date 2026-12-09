import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import ts from 'typescript';
const code=await readFile(new URL('../src/main/rinne-custom-outfit-asset-source.ts',import.meta.url),'utf8');
const js=ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {RinneCustomOutfitAssetSource}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const hash=b=>createHash('sha256').update(b).digest('hex');
function png(height=2048){const b=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(b);b.write('IHDR',12);b.writeUInt32BE(2048,16);b.writeUInt32BE(height,20);b[24]=8;b[25]=6;return b;}
async function fixture(run){
 const root=await mkdtemp(join(process.env.RINNE_TEST_TMP||tmpdir(),'rinne-extension-'));
 try{
  await mkdir(join(root,'layers'));await mkdir(join(root,'evidence'));
  const files={body:'layers/body.png',native_head_mask:'layers/native-head-mask.png',neutral_proof:'evidence/neutral-composite-proof.png'};
  const assets=[];for(const [role,file]of Object.entries(files)){const b=png();await writeFile(join(root,file),b);assets.push({role,file,byte_length:b.length,sha256:hash(b),canvas:[2048,2048],mode:'RGBA'});}
  const manifest={format:'rinne-custom-outfit-layered-preview',version:1,stage:'offline-user-acceptance-before-desktop-integration',outfit_id:'test',display_name:'test',canvas:[2048,2048],asset_count:3,assets,
   donor_runtime:{outfit_number:1,portrait_id_range:[60101,60115],default_portrait_id:60102,expression_labels:['thinking','neutral','confused','gentle','awkward','happy','worried','surprised','dissatisfaction','flustered','sad','embarrassed','shy','uneasy','angry'],shy_base_portrait_id:60113,shy_mouth_portrait_id:60104},
   composition:{layer_order:['body','native_head','shy_mouth'],native_head_mask_role:'native_head_mask',body_breath:{horizontal_motion_pixels:0,vertical_motion_pixels:1.5,scale_y_peak:1.0015,transform_origin:[.5,.82]},mouth_gain_percent:{neutral:68,happy:68,default:100},desktop_stable_required:true},
   provenance:{native_face_and_hair_are_runtime_donor:true,generated_face_and_hair_are_not_delivered:true,source_reference_sha256:'0'.repeat(64)},source_policy:{original_game_files_remain_read_only:true,desktop_pet_remains_untouched:true,uses_prerendered_frame_sequence:false,uses_video_playback:false,requires_user_acceptance_before_integration:true}};
  const save=()=>writeFile(join(root,'custom-outfit-preview.json'),JSON.stringify(manifest));
  const extend=async()=>{const b=png(2190);await writeFile(join(root,'layers/body-extended.png'),b);manifest.preview_body_extension={file:'layers/body-extended.png',width:2048,height:2190,sha256:hash(b)};};
  await run({root,manifest,save,extend});
 }finally{await rm(root,{recursive:true,force:true});}
}
test('old outfits still load without extension',()=>fixture(async({root,save})=>{await save();assert.equal((await RinneCustomOutfitAssetSource.create(root)).runtimePayload().bodyExtensionPng,undefined);}));
test('legacy mask-only outfits remain compatible',()=>fixture(async({root,save})=>{await save();const p=(await RinneCustomOutfitAssetSource.create(root)).runtimePayload();assert.equal(p.manifest.composition.native_hidden_draw_types,undefined);}));
test('semantic native head draw types are carried unchanged',()=>fixture(async({root,manifest,save})=>{manifest.composition.native_hidden_draw_types=[3,4,8,11,15,16,22,24,25];await save();const p=(await RinneCustomOutfitAssetSource.create(root)).runtimePayload();assert.deepEqual(p.manifest.composition.native_hidden_draw_types,[3,4,8,11,15,16,22,24,25]);}));
test('changed semantic native head draw types are rejected',()=>fixture(async({root,manifest,save})=>{manifest.composition.native_hidden_draw_types=[3,4,8];await save();await assert.rejects(RinneCustomOutfitAssetSource.create(root));}));
test('native head translation is carried unchanged',()=>fixture(async({root,manifest,save})=>{manifest.composition.native_head_translation_pixels=[2,2];await save();const p=(await RinneCustomOutfitAssetSource.create(root)).runtimePayload();assert.deepEqual(p.manifest.composition.native_head_translation_pixels,[2,2]);}));
test('invalid native head translation is rejected',()=>fixture(async({root,manifest,save})=>{manifest.composition.native_head_translation_pixels=[17,0];await save();await assert.rejects(RinneCustomOutfitAssetSource.create(root));}));
test('body translation is carried unchanged',()=>fixture(async({root,manifest,save})=>{manifest.composition.body_translation_pixels=[-8,-8];await save();const p=(await RinneCustomOutfitAssetSource.create(root)).runtimePayload();assert.deepEqual(p.manifest.composition.body_translation_pixels,[-8,-8]);}));
test('invalid body translation is rejected',()=>fixture(async({root,manifest,save})=>{manifest.composition.body_translation_pixels=[-17,0];await save();await assert.rejects(RinneCustomOutfitAssetSource.create(root));}));
test('accepted extension is carried unchanged to renderer',()=>fixture(async({root,save,extend})=>{await extend();await save();const p=(await RinneCustomOutfitAssetSource.create(root)).runtimePayload();assert.deepEqual(Buffer.from(p.bodyExtensionPng),png(2190));assert.equal(p.manifest.preview_body_extension.height,2190);}));
for(const [name,mutate] of [['hash',e=>e.sha256='0'.repeat(64)],['path',e=>e.file='../body.png'],['height',e=>e.height=2500],['dimensions',e=>e.height=2200]]){
 test(`reject invalid extension ${name}`,()=>fixture(async({root,manifest,save,extend})=>{await extend();mutate(manifest.preview_body_extension);await save();await assert.rejects(RinneCustomOutfitAssetSource.create(root));}));
}

const hiddenDrawTypes=[3,4,8,11,15,16,22,24,25];
async function selectAssets(root,manifest,roles){
 for(const asset of manifest.assets){if(!roles.includes(asset.role))await rm(join(root,asset.file));}
 manifest.assets=manifest.assets.filter(asset=>roles.includes(asset.role));
 manifest.asset_count=manifest.assets.length;
}

for(const roles of [['body'],['body','native_head_mask'],['body','native_head_mask','neutral_proof']]){
 test(`${roles.length}-asset outfits load without reading omitted files`,()=>fixture(async({root,manifest,save})=>{
  await selectAssets(root,manifest,roles);
  if(roles.length===1)manifest.composition.native_hidden_draw_types=[...hiddenDrawTypes];
  await save();
  const source=await RinneCustomOutfitAssetSource.create(root);
  const payload=source.runtimePayload();
  assert.equal(payload.manifest.asset_count,roles.length);
  assert.deepEqual(Buffer.from(payload.bodyPng),png());
  assert.equal(Object.hasOwn(payload,'nativeHeadMaskPng'),roles.length!==1);
  if(roles.length!==1)assert.deepEqual(Buffer.from(payload.nativeHeadMaskPng),png());
  payload.bodyPng.fill(0);
  if(payload.nativeHeadMaskPng)payload.nativeHeadMaskPng.fill(0);
  assert.deepEqual(Buffer.from(source.runtimePayload().bodyPng),png());
  if(roles.length!==1)assert.deepEqual(Buffer.from(source.runtimePayload().nativeHeadMaskPng),png());
 }));
}

test('body-only outfits retain the accepted body extension without a head mask',()=>fixture(async({root,manifest,save,extend})=>{
 await selectAssets(root,manifest,['body']);
 manifest.composition.native_hidden_draw_types=[...hiddenDrawTypes];
 await extend();await save();
 const payload=(await RinneCustomOutfitAssetSource.create(root)).runtimePayload();
 assert.equal(Object.hasOwn(payload,'nativeHeadMaskPng'),false);
 assert.deepEqual(Buffer.from(payload.bodyExtensionPng),png(2190));
}));

for(const [name,drawTypes]of [['absent',undefined],['partial',[3,4]],['reordered',[...hiddenDrawTypes].reverse()]]){
 test(`body-only outfits reject ${name} semantic draw types`,()=>fixture(async({root,manifest,save})=>{
  await selectAssets(root,manifest,['body']);
  manifest.composition.native_hidden_draw_types=drawTypes;
  await save();await assert.rejects(RinneCustomOutfitAssetSource.create(root),/manifest contract is invalid/);
 }));
}

for(const roles of [['native_head_mask'],['body','neutral_proof'],['native_head_mask','neutral_proof']]){
 test(`reject missing render layers in ${roles.join('+')}`,()=>fixture(async({root,manifest,save})=>{
  await selectAssets(root,manifest,roles);
  manifest.composition.native_hidden_draw_types=[...hiddenDrawTypes];
  await save();await assert.rejects(RinneCustomOutfitAssetSource.create(root),/render layers are missing/);
 }));
}

for(const count of [0,4,1.5,'1',null]){
 test(`reject unsupported asset_count ${JSON.stringify(count)}`,()=>fixture(async({root,manifest,save})=>{
  manifest.asset_count=count;await save();
  await assert.rejects(RinneCustomOutfitAssetSource.create(root),/manifest contract is invalid/);
 }));
}

test('reject a mismatch between asset_count and the declared asset list',()=>fixture(async({root,manifest,save})=>{
 manifest.asset_count=2;await save();
 await assert.rejects(RinneCustomOutfitAssetSource.create(root),/asset list is invalid/);
}));

test('reject duplicate asset roles even when the count matches',()=>fixture(async({root,manifest,save})=>{
 manifest.assets=[manifest.assets[0],manifest.assets[0]];manifest.asset_count=2;await save();
 await assert.rejects(RinneCustomOutfitAssetSource.create(root),/asset entry is invalid/);
}));

for(const [name,mutate,message]of [
 ['hash',asset=>asset.sha256='0'.repeat(64),/hash changed/],
 ['path',asset=>asset.file='../body.png',/asset entry is invalid/],
 ['size',asset=>asset.byte_length+=1,/size contract/],
 ['oversize',asset=>asset.byte_length=32*1024*1024+1,/asset entry is invalid/],
 ['canvas',asset=>asset.canvas=[1024,2048],/asset entry is invalid/],
 ['mode',asset=>asset.mode='RGB',/asset entry is invalid/],
]){
 test(`body-only outfits still reject invalid body ${name}`,()=>fixture(async({root,manifest,save})=>{
  await selectAssets(root,manifest,['body']);manifest.composition.native_hidden_draw_types=[...hiddenDrawTypes];
  mutate(manifest.assets[0]);await save();
  await assert.rejects(RinneCustomOutfitAssetSource.create(root),message);
 }));
}

test('body-only outfits still validate PNG dimensions after the hash matches',()=>fixture(async({root,manifest,save})=>{
 await selectAssets(root,manifest,['body']);manifest.composition.native_hidden_draw_types=[...hiddenDrawTypes];
 const body=png(2049);await writeFile(join(root,'layers/body.png'),body);
 manifest.assets[0].sha256=hash(body);await save();
 await assert.rejects(RinneCustomOutfitAssetSource.create(root),/must be a 2048 x 2048 RGBA PNG/);
}));
