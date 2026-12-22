import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { hash } from '../skills/agent-roster/lib/memory-index.mjs';
import { checkup } from '../skills/custom-skills/bin/checkup.mjs';

const cli = fileURLToPath(new URL('../skills/custom-skills/bin/custom-skills.mjs',import.meta.url));

/** 以兩端共用的合成家目錄模擬排程及跨次更新。 */
function fixture(t) {
  const home=mkdtempSync(join(realpathSync.native(tmpdir()),'baseline-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const root=join(home,'memory-root');
  const put=(path,value)=>{
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,typeof value==='string'?value:JSON.stringify(value));
    return path;
  };
  const add=(name,text)=>put(join(root,'PRIVATE','memory',name+'.md'),text);
  add('one','one');
  const file=put(join(home,'original.json'),{records:[{project:'PRIVATE',file:'one.md',status:'有效',
    skillsMatching:[],sha256:hash('one')}]});
  add('two','two');
  const run=(action,...args)=>spawnSync(process.execPath,[cli,action,file,'--home',home,'--memory-root',root,...args],
    {cwd:home,encoding:'utf8',env:{...process.env,HOME:home,USERPROFILE:home}});
  const ok=(...args)=>{
    const r=run(...args);
    assert.equal(r.status,0,r.stderr);
    assert.doesNotMatch(r.stdout,/PRIVATE|one\.md|two\.md/);
    return JSON.parse(r.stdout);
  };
  const next=()=>join(home,ok('memory-update','--expect',ok('memory-update').digest,'--apply').output);
  return {home,root,file,put,add,ok,run,next};
}

test('B3 明示核准後原排程改用新版，第二輪接續新基準且不覆寫舊報告與清單',t=>{
  const {home,root,file,add,ok,next,run}=fixture(t);
  const original=readFileSync(file,'utf8');
  const first=ok('memory-check','--apply');
  assert.equal(first.drift.added,1);
  const other=join(home,'other');
  mkdirSync(other);
  const path=next();
  const updated=JSON.parse(readFileSync(path,'utf8'));
  updated.records[1].topic='branch';
  writeFileSync(path,JSON.stringify(updated));
  const args=['memory-baseline','--next',path];
  const preview=ok(...args);
  assert.equal(preview.written,false);
  assert.equal(preview.total,2);
  assert.equal(ok('memory-check').total,1);
  assert(!existsSync(join(home,'.agent-workflows','baselines')));
  const apply=[...args,'--apply','--expect',preview.digest];
  const result=ok(...apply);
  assert(result.written);
  assert.notEqual(run(...apply).status,0);
  const check=ok('memory-check','--apply');
  assert(check.written);
  assert.equal(check.total,2);
  assert.equal(check.inventory,hash(readFileSync(path,'utf8')));
  assert.equal(check.drift.added,0);
  assert.notEqual(check.report,first.report);
  assert.equal(ok('memory-check','--apply').written,false);
  assert.equal(checkup({home,file,root:other,days:7}).total,1);
  assert.equal(checkup({home,file,days:7}).total,1);
  add('three','three');
  const newPath=next();
  const newest=JSON.parse(readFileSync(newPath,'utf8'));
  assert.equal(newest.previous,check.inventory);
  assert.equal(newest.records[1].topic,'branch');
  const accept=['memory-baseline','--next',newPath];
  ok(...accept,'--apply','--expect',ok(...accept).digest);
  assert.equal(ok('memory-check').total,3);
  assert.equal(readFileSync(file,'utf8'),original);
  assert.equal(JSON.parse(readFileSync(join(home,'.agent-workflows/checkups',first.report))).total,1);
});

test('B3 來源、清單、核准摘要或記憶變動即停止，拒絕異常身份、連結及未授權範圍',t=>{
  const {home,add,put,ok,run,next}=fixture(t);
  const path=next();
  const args=['memory-baseline','--next',path];
  const raw=readFileSync(path,'utf8');
  const {digest}=ok(...args);
  const refuse=(...args)=>{
    const r=run(...args);
    assert.notEqual(r.status,0);
    assert.doesNotMatch(r.stdout+r.stderr,/PRIVATE|one\.md|two\.md/);
  };
  refuse(...args,'--apply');
  refuse(...args,'--expect',digest);
  refuse(...args,'--apply','--expect','0'.repeat(64));
  refuse('memory-check','--next',path);
  refuse('memory-update','--next',path);
  const copy=join(home,'link');
  linkSync(path,copy);
  refuse(...args);
  rmSync(copy);
  for(const bad of [{identity:'0'.repeat(64)},{project:'OTHER'},{file:'../x.md'},{missing:true}]) {
    const data=JSON.parse(raw);
    Object.assign(data.records[0],bad);
    put(path,data);
    refuse(...args);
  }
  put(path,raw+' ');
  refuse(...args,'--apply','--expect',digest);
  put(path,raw);
  add('two','modified');
  refuse(...args,'--apply','--expect',digest);
  assert.equal(ok('memory-check').total,1);
});

test('B3 核准指標遺失時停止，不能沿用原始清單或早期排程報告',t=>{
  const {home,ok,run,next}=fixture(t);
  ok('memory-check','--apply');
  const args=['memory-baseline','--next',next()];
  const active=ok(...args,'--apply','--expect',ok(...args).digest);
  rmSync(join(home,dirname(active.output),'active.json'));
  for (const action of [['memory-check','--apply'],['memory-update'],args]) {
    const result=run(...action);
    assert.notEqual(result.status,0);
    assert.doesNotMatch(result.stdout+result.stderr,/PRIVATE/);
  }
});

test('B3 已核准版本失效時拒絕回退及略過檢查，錯誤不含私人內容',t=>{
  const {file,home,ok,run,next,put}=fixture(t);
  const args=['memory-baseline','--next',next()];
  const active=ok(...args,'--apply','--expect',ok(...args).digest);
  ok('memory-check','--apply');
  const original=readFileSync(file,'utf8');
  put(file,original+' ');
  assert.notEqual(run('memory-check','--apply').status,0);
  put(file,original);
  put(join(home,active.output),'PRIVATE');
  for(const cmd of ['memory-check','memory-update']) {
    const r=run(cmd);
    assert.notEqual(r.status,0);
    assert.doesNotMatch(r.stdout+r.stderr,/PRIVATE/);
  }
});
