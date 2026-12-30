import test from 'node:test';
import assert from 'node:assert/strict';
import { createTempDirectory } from './helpers/temp-directory.mjs';
import { dirname, join } from 'node:path';
import {readFileSync,existsSync,mkdirSync,writeFileSync,symlinkSync,copyFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const {scripts}=JSON.parse(read('package.json'));
const suite=()=>import('../scripts/run-suite.mjs');

test('D01 全量測試交由 Node 探索',()=>assert.equal(scripts.test,'node scripts/run-suite.mjs all'));
test('D02 CLI 仍可獨立測試',()=>assert.equal(scripts['test:cli'],'node --test tests/cli.test.mjs'));
for(const [id,name,required] of [
  ['D03','review',['delivery-review','delivery-options','delivery-context','delivery-reuse','delivery-equivalence','delivery-target-advance','delivery-verification','review-checks']],
  ['D04','hooks',['commit-gate','post-edit','review-gate','review-fast-path','review-timeout','link-node-modules','prune-angular-cache','worktree-remove-guard']],
  ['D05','release',['release','plugin-layout','ci-watch','lifecycle','vendor-core']],
  ['D06','core',['markdown','git-mode','config-loader','writers','checkers','cli','post-edit','commit-gate','link-node-modules','prune-angular-cache','worktree-remove-guard','review-gate','install','marker','paths','templates','update-refs','workflow-audit','vendor-core','plugin-layout']]
]){
  test(id+' '+name+' 群組完整',async()=>{
    assert.equal(scripts['test:'+name],'node scripts/run-suite.mjs '+name);
    const {groups}=await suite();
    const files=groups[name];
    if(name==='core')assert.ok(files.includes('skills/coding-style/test/cli.test.mjs'));
    for(const base of required)assert.ok(files.some(path=>path.endsWith('/'+base+'.test.mjs')),base);
    assert.equal(files.length,new Set(files).size);
    for(const f of files)assert.ok(existsSync(new URL('../'+f,import.meta.url)),f);
  });
}
test('D07 無效群組拒絕',()=>{
  for(const key of ['unknown','constructor','__proto__']){
    assert.equal(spawnSync(process.execPath,['scripts/run-suite.mjs',key],{cwd:root}).status,2);
  }
});
test('Windows 大小寫別名仍須執行群組檢查',{skip:process.platform!=='win32'},()=>{
  const alias=fileURLToPath(new URL('../scripts/RUN-SUITE.mjs',import.meta.url));
  if(!existsSync(alias))return;
  assert.equal(spawnSync(process.execPath,[alias,'unknown']).status,2);
});
test('全量探索與早期 Node 20 相容',async()=>{
  const {testArgs}=await suite();
  assert.deepEqual(testArgs([], '20.9.0', 'linux'),['--test']);
  assert.deepEqual(testArgs([], '20.10.0', 'linux'),['--test','--test-concurrency=4']);
  assert.deepEqual(testArgs([], '21.0.0', 'linux'),['--test','--test-concurrency=4']);
  assert.deepEqual(testArgs([], '21.1.0', 'linux'),['--test','--test-concurrency=4']);
});
test('Windows 限制同時啟動的 Git 密集測試，早期 Node 20 仍不傳併發參數', async () => {
  const { testArgs } = await suite();
  assert.deepEqual(testArgs([], '20.9.0', 'win32'), ['--test']);
  for (const version of ['20.10.0', '24.0.0']) {
    assert.deepEqual(testArgs([], version, 'win32'), ['--test', '--test-concurrency=2']);
    assert.deepEqual(testArgs(['one'], version, 'win32'), ['--test', '--test-concurrency=2', 'one']);
    assert.deepEqual(testArgs([], version, 'darwin'), ['--test', '--test-concurrency=4']);
  }
});

test('測試檔保留型別檢查標記',()=>{
  for(const name of ['third-party-package-report','vendor-core']){
    assert.ok(read('tests/'+name+'.test.mjs').startsWith('// @ts-check'));
  }
});
test('D08 空清單拒絕',async()=>assert.equal((await suite()).runSuite([]),2));
test('D09 不存在的測試拒絕',async()=>assert.equal((await suite()).runSuite(['tests/nonexistent.test.mjs']),2));
test('D10 保留失敗狀態',async()=>{
  const {runSuite}=await suite();
  for(const status of [1,7,null])assert.equal(runSuite(['tests/cli.test.mjs'],(exe,args)=>{
    assert.equal(args.at(-1),'tests/cli.test.mjs');
    assert.equal(args[0],'--test');
    return {status};
  }),status??1);
});
test('D11 verify 必須執行 vendor 檢查',()=>{
  assert.equal(scripts.verify,'npm test && npm run check:vendor');
  assert.equal(scripts['check:vendor'],'node scripts/vendor-core.mjs --check');
});
test('D12 Windows 與 Ubuntu 都走相同的 CI 入口',()=>{
  const yaml=read('.github/workflows/release.yml');
  for(const cmd of ['npm test','npm run test:core','npm run check:vendor'])assert.ok(yaml.includes('run: '+cmd));
  for(const os of ['windows-latest','ubuntu-latest'])assert.ok(yaml.includes(os));
});

test('Node 20 群組涵蓋統一 CLI、技能 CLI 和全部 Hook', async () => {
  const { groups } = await suite();
  for (const path of ['tests/cli.test.mjs', 'skills/coding-style/test/cli.test.mjs',
    'tests/delivery-context.test.mjs', ...groups.hooks]) {
    assert.ok(groups.core.includes(path), path);
  }
});

test('新插件和巢狀 Hook 測試自動入組，排除相依套件、範例與非測試檔', async t => {
  const dir = createTempDirectory(t, 'suite ');
  const hooks = ['plugins/a-hooks/test/new.test.mjs', 'plugins/z-hooks/test/中文 子目錄/extra.test.mjs'];
  const review = 'tests/delivery-new.test.mjs';
  for (const path of [...hooks,review,'plugins/a-hooks/test/helpers.mjs','plugins/a-hooks/fixtures/skip.test.mjs',
    'plugins/a-hooks/test/node_modules/lib/skip.test.mjs','tests/unrelated.test.mjs']) {
    mkdirSync(dirname(join(dir,path)),{recursive:true});
    writeFileSync(join(dir,path),'');
  }
  const { discoverGroups } = await suite();
  assert.equal(typeof discoverGroups, 'function');
  const groups = discoverGroups(dir);
  assert.deepEqual(groups.hooks, hooks);
  assert.ok(groups.review.includes(review));
  assert.ok(!groups.review.includes('tests/unrelated.test.mjs'));
  for (const file of hooks) assert.ok(groups.core.includes(file));
});

test('群組不得把目錄當成測試檔啟動', async () => {
  const { runSuite } = await suite();
  assert.equal(runSuite(['tests'], () => ({status: 0})), 2);
});

test('探索拒絕連結根目錄，手列檔案也不得經由祖先連結執行', async t => {
  const dir = createTempDirectory(t, 'suite link ');
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'outside.test.mjs'),'');
  const { discoverGroups } = await suite();
  for (const name of ['plugins', 'tests']) {
    const base = join(dir, name + '-root');
    mkdirSync(join(base, name === 'plugins' ? 'tests' : 'plugins'), { recursive:true });
    symlinkSync(outside, join(base,name), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => discoverGroups(base), /測試目錄/);
  }
  const app = join(dir, 'app');
  for (const sub of ['scripts','plugins','tests']) mkdirSync(join(app,sub), { recursive:true });
  symlinkSync(outside, join(app,'tests','link'), process.platform === 'win32' ? 'junction' : 'dir');
  const script = join(app, 'scripts/run-suite.mjs');
  copyFileSync(join(root,'scripts/run-suite.mjs'),script);
  const { runSuite } = await import(pathToFileURL(script).href);
  assert.equal(runSuite(['tests/link/outside.test.mjs'], () => ({status:0})), 2);
  assert.equal(runSuite(['../outside/outside.test.mjs'], () => ({status:0})), 2);
});
