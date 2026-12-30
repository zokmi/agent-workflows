import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const {scripts}=JSON.parse(read('package.json'));
const suite=()=>import('../scripts/run-suite.mjs');

test('D01 全量測試交由 Node 探索',()=>assert.equal(scripts.test,'node scripts/run-suite.mjs all'));
test('D02 CLI 仍可獨立測試',()=>assert.equal(scripts['test:cli'],'node --test tests/cli.test.mjs'));
for(const [id,name,required] of [
  ['D03','review',['delivery-review','delivery-reuse','delivery-equivalence','delivery-target-advance','delivery-verification','review-checks']],
  ['D04','hooks',['commit-gate','post-edit','review-gate','review-timeout','link-node-modules','prune-angular-cache','worktree-remove-guard']],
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
  assert.deepEqual(testArgs([], '20.9.0'),['--test']);
  assert.deepEqual(testArgs([], '20.10.0'),['--test','--test-concurrency=4']);
  assert.deepEqual(testArgs([], '21.0.0'),['--test','--test-concurrency=4']);
  assert.deepEqual(testArgs([], '21.1.0'),['--test','--test-concurrency=4']);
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
