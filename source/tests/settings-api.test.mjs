import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function compile(file, modules={}, globals={}) {
 const module={exports:{}};
 const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 vm.runInNewContext(code,{module,exports:module.exports,require:n=>{if(!(n in modules))throw Error('Unexpected dependency '+n);return modules[n];},...globals});return module.exports;
}
function fixture() {
 let now=0,id=0,callback,connection;const timers=new Map(),messages=[];
 const setTimeout=(fn,ms)=>{timers.set(++id,{fn,due:now+ms});return id;};
 const clearTimeout=id=>timers.delete(id);
 const tick=ms=>{now+=ms;for(const [id,t] of [...timers])if(t.due<=now){timers.delete(id);t.fn();}};
 const api=compile('src/renderer/src/utils/settings-api-state.ts',{}, {setTimeout,clearTimeout});
 const transport={getCurrentState:()=> 'OPEN',sendMessage:m=>messages.push(m),onMessage:fn=>{callback=fn;return {unsubscribe(){callback=undefined;}};},onStateChange:fn=>{connection=fn;return {unsubscribe(){connection=undefined;}};}};
 const client=new api.SettingsClient(transport,()=>{});client.start();
 return {api,client,messages,tick,timers,receive:m=>callback?.(m),connected:()=>!!connection};
}
const snapshot={type:'settings-snapshot',revision:'a'.repeat(64),official_route_enabled:true,route:'anthropic',values:{cny_line:30},keys:{deepseek:{filled:true,last4:'fake'}},models:{}};

test('snapshot: absent fields normalize safely and stored keys never become a draft',()=>{
 const f=fixture();f.receive({type:'settings-snapshot'});assert.equal(f.client.phase,'ready');assert.equal(f.client.snapshot.keys.relay.filled,false);assert.equal(f.client.snapshot.models.anthropic.length,0);assert.equal(Object.keys(f.client.draft).length,0);
 const secret='sk-test-never-display-source';const n=f.api.normalizeSettingsSnapshot({...snapshot,values:{deepseek_key:secret},keys:{deepseek:{filled:true,key:secret,last4:secret}}});
 assert.equal(JSON.stringify(n).includes(secret),false);assert.equal(n.keys.deepseek.last4,undefined);f.client.dispose();
});
test('old backend: a three-second read timeout does not block ordinary settings',()=>{
 const f=fixture();assert.equal(f.messages[0].type,'settings-read');f.tick(2999);assert.equal(f.client.phase,'loading');f.tick(1);assert.equal(f.client.phase,'legacy');f.client.dispose();
});
test('secrets: only a new nonblank key is sent; empty means leave unchanged',async()=>{
 const f=fixture();f.receive(snapshot);f.client.setField('deepseek_key','');assert.equal(Object.keys(f.client.draft).length,0);f.client.setField('deepseek_key','sk-test-new-key-only');
 const p=f.client.save();const request=f.messages.at(-1);assert.equal(request.type,'settings-save');assert.equal(request.changes.deepseek_key==='sk-test-new-key-only',true);assert.equal(Object.hasOwn(request.changes,'relay_key'),false);
 f.receive({type:'settings-saved',revision:'b'.repeat(64),restart_needed:true});assert.equal((await p).ok,true);assert.equal(Object.keys(f.client.draft).length,0);f.client.dispose();
});
test('save failure: safe error keeps the session and does not resolve success',async()=>{
 const f=fixture();f.receive(snapshot);f.client.setField('cny_line','45');const p=f.client.save();assert.equal(f.client.saving,true);
 f.receive({type:'settings-error',code:'validation_failed',field:'cny_line',message:'sk-test-do-not-echo'});assert.equal((await p).ok,false);assert.equal(f.client.error.code,'validation_failed');assert.equal(JSON.stringify(f.client.error).includes('sk-test-'),false);assert.equal(f.client.snapshot.revision,snapshot.revision);f.client.dispose();
});
test('Gemini save exposes the new key requirement and keeps the unsaved address', async () => {
 const f = fixture();
 f.receive(snapshot);
 f.client.setField('gemini_base_url', 'https://new.invalid');
 const pending = f.client.save();
 f.receive({ type: 'settings-error', code: 'new_key_required', field: 'gemini_key' });
 assert.equal((await pending).ok, false);
 assert.equal(f.client.error.code, 'new_key_required');
 assert.equal(f.client.error.field, 'gemini_key');
 assert.equal(f.client.value('gemini_base_url'), 'https://new.invalid');
 f.client.dispose();
});

test('changed-on-disk: discards stale draft and reloads before another edit',async()=>{
 const f=fixture();f.receive(snapshot);f.client.setField('relay_model','new-model');const p=f.client.save();f.receive({type:'settings-error',code:'changed_on_disk'});assert.equal((await p).ok,false);assert.equal(f.messages.at(-1).type,'settings-read');assert.equal(Object.keys(f.client.draft).length,0);assert.equal(f.client.error.code,'changed_on_disk');f.client.dispose();
});
test('save timeout: stops waiting at ten seconds without signalling success',async()=>{
 const f=fixture();f.receive(snapshot);f.client.setField('usd_line','');const p=f.client.save();assert.equal(f.messages.at(-1).changes.usd_line,null);f.tick(10000);assert.equal((await p).ok,false);assert.equal(f.client.error.code,'save_timeout');f.client.dispose();
});

test('route failure: reloads possible partial results instead of repeating a mixed save',async()=>{
 const f=fixture();f.receive(snapshot);f.client.setField('cny_line','40');f.client.setField('route','openai');
 const p=f.client.save();f.receive({type:'settings-error',code:'write_failed',field:'route'});
 assert.equal((await p).ok,false);assert.equal(f.messages.at(-1).type,'settings-read');assert.equal(Object.keys(f.client.draft).length,0);
 f.receive({...snapshot,revision:'c'.repeat(64),pending_restart:true,route:'openai',values:{cny_line:40}});
 assert.equal(f.client.value('cny_line'),40);assert.equal(f.client.value('route'),'openai');assert.equal(f.client.snapshot.pending_restart,true);
 assert.equal(f.client.error.code,'write_failed');assert.equal(f.client.error.field,'route');f.client.dispose();
});
test('key testing: target result and timeout stay separate, with no chat payload',()=>{
 const f=fixture();f.receive(snapshot);f.client.testKey('deepseek');assert.equal(f.messages.at(-1).type,'settings-test-key');assert.equal(f.messages.at(-1).key,'');f.receive({type:'settings-test-result',target:'deepseek',status:'ok'});assert.equal(f.client.testResults.deepseek,'ok');
 f.client.testKey('relay');f.tick(16000);assert.equal(f.client.testResults.relay,'timeout');assert.equal(f.messages.some(m=>m.type==='text-input'),false);f.client.dispose();
});
test('Gemini checks the three draft fields and accepts a safe HTTP status', () => {
 const f = fixture(); f.receive(snapshot);
 f.client.setField('gemini_key', 'sk-test-draft-only');
 f.client.setField('gemini_base_url', 'https://media.invalid');
 f.client.setField('gemini_model', 'gemini-helium');
 f.client.testKey('gemini');
 f.client.testKey('gemini');
 assert.equal(f.messages.filter(m => m.type === 'settings-test-key').length, 1);
 const request = JSON.parse(JSON.stringify(f.messages.at(-1)));
 assert.deepEqual(request, {
   type: 'settings-test-key', target: 'gemini', key: 'sk-test-draft-only',
   base_url: 'https://media.invalid', model: 'gemini-helium',
 });
 f.receive({ type: 'settings-test-result', target: 'gemini', status: 'http_503' });
 assert.equal(f.client.testResults.gemini, 'http_503');
 assert.equal(f.api.geminiCheckCopy('http_503').code, '503');
 assert.equal(f.api.geminiCheckCopy('untrusted status').key, 'settings.models.geminiCheck.error');
 assert.equal(f.client.snapshot.revision, snapshot.revision);
 f.client.setField('gemini_model', 'gemini-4-neon');
 assert.equal(f.client.testResults.gemini, undefined);
 f.client.dispose();
});

test('Gemini sends key and model references as entered and reports a missing key', async () => {
 const f = fixture();
 f.receive(snapshot);
 const baseUrl = 'https://media.invalid';
 const model = '${WATCH_MODEL}';
 const key = '${WATCH_KEY}';
 f.client.setField('gemini_base_url', baseUrl);
 f.client.setField('gemini_model', model);
 f.client.setField('gemini_key', key);
 f.client.testKey('gemini');
 const probe = f.messages.at(-1);
 assert.equal(probe.base_url, baseUrl);
 assert.equal(probe.model, model);
 assert.equal(probe.key, key);
 f.receive({ type: 'settings-test-result', target: 'gemini', status: 'missing_key' });
 assert.equal(f.client.testResults.gemini, 'missing_key');
 assert.equal(f.api.geminiCheckCopy('missing_key').key, 'settings.models.geminiCheck.missing_key');
 const pending = f.client.save();
 const { changes } = f.messages.at(-1);
 assert.equal(changes.gemini_key, key);
 assert.equal(changes.gemini_base_url, baseUrl);
 f.receive({ type: 'settings-error', code: 'new_key_required', field: 'gemini_key' });
 assert.equal((await pending).ok, false);
 assert.equal(f.client.value('gemini_base_url'), baseUrl);
 assert.equal(f.client.value('gemini_key'), key);
 f.client.dispose();
});

test('Gemini address refusals keep the draft and show the complete address prompt', async () => {
 const f = fixture();
 f.receive(snapshot);
 const baseUrl = '${WATCH_ADDRESS}';
 f.client.setField('gemini_base_url', baseUrl);
 f.client.testKey('gemini');
 f.receive({ type: 'settings-test-result', target: 'gemini', status: 'https_address_required' });
 assert.equal(f.client.testResults.gemini, 'https_address_required');
 assert.equal(f.api.geminiCheckCopy(f.client.testResults.gemini).key, 'settings.models.errors.https_address_required');
 const pending = f.client.save();
 f.receive({ type: 'settings-error', code: 'https_address_required', field: 'gemini_base_url' });
 assert.equal((await pending).ok, false);
 assert.equal(f.client.error.code, 'https_address_required');
 assert.equal(f.client.error.field, 'gemini_base_url');
 assert.equal(f.client.value('gemini_base_url'), baseUrl);
 const zh = JSON.parse(fs.readFileSync('src/renderer/src/locales/zh/translation.json', 'utf8'));
 assert.match(zh.settings.models.errors.https_address_required, /请填写完整地址/);
 f.client.dispose();
});

test('dispose: cancels timers, listeners, pending save, and in-memory secret drafts',async()=>{
 const f=fixture();f.receive(snapshot);f.client.setField('relay_key','sk-test-dispose-key');const p=f.client.save();f.client.dispose();assert.equal((await p).ok,false);assert.equal(f.timers.size,0);assert.equal(f.connected(),false);assert.equal(Object.keys(f.client.draft).length,0);
});

test('window integration: backend save failure prevents all ordinary saves and keeps the window open',async()=>{
 const state=compile('src/renderer/src/components/settings-window/settings-window-state.ts');const jsx=(type,props)=>({type,props});let closes=0,calls=0;
 const module=compile('src/renderer/src/components/settings-window/settings-window.tsx',{
  '@chakra-ui/react':Object.fromEntries(['Box','Button','Flex','Text'].map(n=>[n,n])),react:{useCallback:fn=>fn,useEffect:()=>{},useRef:value=>({current:value}),useState:value=>[value,()=>{}]},'react/jsx-runtime':{jsx,jsxs:jsx},'react-i18next':{useTranslation:()=>({t:k=>k})},'react-icons/fi':{FiX:'FiX'},'lxgw-wenkai-screen-webfont/lxgwwenkaiscreen.css':{},'./settings-pages':{SettingsPages:'SettingsPages'},'./settings-window-state':state
 },{window:{}});
 const tree=module.SettingsWindow({onClose:()=>{closes++;},beforeSave:async()=>false});const nodes=[];const walk=n=>{if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;nodes.push(n);walk(n.props?.children);};walk(tree);
 nodes.find(n=>n.type==='SettingsPages').props.onSave(()=>{calls++;});nodes.find(n=>n.props?.['data-settings-save']).props.onClick();await Promise.resolve();await Promise.resolve();assert.equal(calls,0);assert.equal(closes,0);
});

test('font license: opens an internal page with the full text and returns to About',()=>{
 const noop=()=>{},jsx=(type,props)=>({type,props});
 const {SettingsPages}=compile('src/renderer/src/components/settings-window/settings-pages.tsx',{
  react:{useEffect:noop,useRef:v=>({current:v}),useState:v=>[v,noop]},'react/jsx-runtime':{jsx,jsxs:jsx},'@chakra-ui/react':Object.fromEntries(['Box','Button','Flex','Grid','Stack','Text'].map(n=>[n,n])),
  'next-themes':{useTheme:()=>({theme:'system',setTheme:noop})},
  'react-i18next':{useTranslation:()=>({t:k=>k,i18n:{language:'zh'}})},
  '@/context/bgurl-context':{useBgUrl:()=>({backgroundFiles:[]})},'@/context/character-config-context':{useConfig:()=>({configFiles:[],confName:'',setConfName:noop})},
  '@/context/websocket-context':{useWebSocket:()=>({wsUrl:'',baseUrl:'',setWsUrl:noop,setBaseUrl:noop})},'@/utils/outfit-label': compile('src/renderer/src/utils/outfit-label.ts'),
    '@/utils/outfit-ready': compile('src/renderer/src/utils/outfit-ready.ts'), '@/context/rinne-outfit-context':{useRinneOutfits:()=>({profiles:[]})},
  '@/hooks/sidebar/setting/use-general-settings':{useGeneralSettings:()=>({settings:{language:['zh'],selectedBgUrl:[],customBgUrl:'',imageCompressionQuality:.8,imageMaxWidth:0,selectedCharacterPreset:[]},handleSettingChange:noop})},
  '@/hooks/sidebar/setting/use-agent-settings':{useAgentSettings:()=>({settings:{}})},'@/hooks/sidebar/setting/use-live2d-settings':{useLive2dSettings:()=>({modelInfo:{}})},
  '@/hooks/sidebar/setting/use-asr-settings':{useASRSettings:()=>({localSettings:{positiveSpeechThreshold:50,negativeSpeechThreshold:35,redemptionFrames:35}})},
  './settings-fields':Object.fromEntries(['SettingsAdvancedLink','SettingsCard','SettingsInput','SettingsNumber','SettingsRow','SettingsSelect','SettingsSwitch'].map(n=>[n,n])),
  './developer-card':{DeveloperSettingsCard:'DeveloperSettingsCard'},'./support-developer-page': { SupportDeveloperPage: 'SupportDeveloperPage' }, './legacy-import-card':{LegacyImportCard:'LegacyImportCard'}, './move-location-card':{MoveLocationCard:'MoveLocationCard'},
  './settings-window-state':{scrollSettingsToTop:noop}
 });
 const license=fs.readFileSync('node_modules/lxgw-wenkai-screen-webfont/OFL.txt','utf8');let navigated;
 const props={activePage:'about',onNavigate:p=>{navigated=p;},onSave:()=>noop,onCancel:()=>noop,licenseText:license};
 const collect=(node,out=[])=>{if(Array.isArray(node)){node.forEach(n=>collect(n,out));return out;}if(!node||typeof node!=='object')return out;out.push(node);collect(node.props?.children,out);return out;};
 const about=SettingsPages(props);collect(about).find(n=>n.type==='Button'&&n.props?.children==='settings.about.fontLicense').props.onClick();assert.equal(navigated,'about-license');
 const page=SettingsPages({...props,activePage:navigated}).props.children.find(n=>n.props.page==='about');
 assert.equal(collect(page).find(n=>n.props?.['data-font-license']).props.children,license);
 page.props.onBack();assert.equal(navigated,'about');
 const connected=fs.readFileSync('src/renderer/src/components/settings-window/connected-settings-window.tsx','utf8');assert.equal(connected.includes('OFL.txt?raw'),true);
});

test('Google test sends only its key and model, and keeps the last four of a saved key', () => {
 const f = fixture(); f.receive({ ...snapshot, keys: { google: { filled: true, last4: '9876' } }, values: { google_model: 'gemini-saved' } });
 assert.equal(f.client.snapshot.keys.google.last4, '9876');
 assert.equal(f.client.value('google_model'), 'gemini-saved');
 f.client.setField('google_key', '  synthetic-google-key  ');
 f.client.setField('google_model', 'gemini-draft');
 f.client.testKey('google');
 assert.deepEqual(JSON.parse(JSON.stringify(f.messages.at(-1))), {
   type: 'settings-test-key', target: 'google', key: 'synthetic-google-key', model: 'gemini-draft',
 });
 f.receive({ type: 'settings-test-result', target: 'google', status: 'model_missing' });
 assert.equal(f.client.testResults.google, 'model_missing');
 f.client.setField('google_model', 'gemini-other');
 assert.equal(f.client.testResults.google, undefined);
 f.client.dispose();
});
