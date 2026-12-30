import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../',import.meta.url));
const roster = [join(repo,'bin/agent-workflows.mjs'),'agent-roster'];

/** 測試只使用臨時家目錄、合成能力及記憶。 */
function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()),'workflow-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const path = name=>join(home,name);
  const put = (name,data)=>{
    const file = path(name);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,typeof data==='string'?data:JSON.stringify(data));
    return file;
  };
  const run = (file,...args)=>spawnSync(process.execPath,[...file,...args],{
    cwd:home,encoding:'utf8',env:{...process.env,HOME:home,USERPROFILE:home},
  });
  const ok = (...args)=>{
    const out = run(...args);
    assert.equal(out.status,0,out.stderr);
    return JSON.parse(out.stdout);
  };
  const compare = (...args)=>ok(roster,'compare','--home',home,'--project',home,...args);
  return {home,path,put,run,ok,compare};
}



test('B9 同事件可有不同用途，實測與設定分開，忽略未確認命令',t=>{
  const {put,compare,run,home}=fixture(t);
  const config=name=>({hooks:{PreToolUse:[{matcher:'Bash',hooks:[{command:'node',args:['/PRIVATE/'+name+'.mjs']},{command:'echo PRIVATE'}]}]}});
  put('.claude/settings.json',config('commit-review-gate'));
  put('.codex/hooks.json',config('push-review-guard'));
  const raw=compare();
  assert.deepEqual(raw.hookCoverage.unclassified,{claude:1,codex:1});
  const commit=raw.hookCoverage.purposes.find(r=>r.purpose==='commit-review');
  assert.equal(commit.claude.configured,1);
  assert.equal(commit.codex.configured,0);
  assert.equal(commit.claude.observed,'unknown');
  const check={agent:'codex',purpose:'commit-review',observed:'passed'};
  const result=compare('--hook-checks',put('checks',[check,{...check,agent:'claude',observed:'failed'}]));
  assert.equal(result.hookCoverage.purposes.find(r=>r.purpose==='commit-review').verifiedOnly,'codex');
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  for(const rows of [[check,check],[{...check,command:'PRIVATE'}]]) assert.equal(run(roster,'compare','--home',home,'--hook-checks',put('bad',rows)).status,2);
});

test('B10 歷次趨勢可辨識持續、改善及復發，拒絕範圍混用',t=>{
  const {put,ok,run,compare}=fixture(t);
  const file=put('one',compare());
  put('.claude/settings.json',{skillOverrides:{PRIVATE:'off'}});
  const now=put('two',compare());
  const md=run(roster,'report',now,'--format','markdown');
  const result=ok(roster,'trend',now,file,put('md',md.stdout),now);
  const issue=result.items.find(row=>row.id.includes('/disabledSkills/'));
  assert.deepEqual(issue.counts,[1,0,1,1]);
  assert.match(run(roster,'trend',now,file,now,'--format','markdown').stdout,/復發/);
  assert.equal(issue.recurrences,1);
  assert.equal(issue.streak,2);
  assert.ok(result.rounds[1].resolved>0);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  const other=put('other',compare('--memory',put('x.md','x')));
  assert.equal(run(roster,'trend',now,other).status,2);
  assert.equal(run(roster,'trend',now).status,2);
});

test('B11 生命週期依核准版本及雙端狀態提出建議，不可藉由報告寫入',t=>{
  const {home,put,ok,run,path}=fixture(t);
  const cli=[join(repo,'bin/agent-workflows.mjs'),'custom-skills'];
  const invoke=(...args)=>ok(cli,...args,'--home',home);
  put('private-demo/SKILL.md','---\nname: private-demo\ndescription: test\n---\nPRIVATE');
  const {digest}=invoke('import',path('private-demo'),'--apply');
  const report=policy=>invoke('lifecycle','--policy',put('policy',policy));
  const row={index:1,digest,expires:'2020-01-01'};
  assert.equal(report([row]).items[0].advice,'archive');
  invoke('enable','private-demo','--apply');
  assert.equal(report([row]).items[0].advice,'disable');
  assert.equal(report([{...row,expires:'2099-01-01'}]).items[0].advice,'keep');
  assert.equal(report([{...row,digest:'a'.repeat(64)}]).items[0].advice,'review');
  assert.equal(report([]).items[0].advice,'review');
  assert.doesNotMatch(JSON.stringify(report([row])),/PRIVATE|private-demo/);
  const expires=new Date(Date.now()+10*86400000).toISOString().slice(0,10);
  assert.equal(report([{...row,expires}]).items[0].state,'due-soon');
  invoke('disable','private-demo','--apply');
  assert.equal(report([{...row,expires:'2099-01-01',archived:true}]).items[0].advice,'restore');
  for(const invalid of [[row,row],[{...row,expires:'2025-02-29'}]]) assert.equal(run(cli,'lifecycle','--policy',put('bad',invalid),'--home',home).status,2);
  assert.equal(run(cli,'lifecycle','--policy',put('policy',[row]),'--home',home,'--apply').status,2);
});

test('B10 趨勢拒絕硬連結、遠端路徑及超限檔案，允許一次標準輸入',t=>{
  const {run,put,path,compare}=fixture(t);
  const data=compare();
  const file=put('first.json',data);
  const second=put('second.json',data);
  const piped=spawnSync(process.execPath,[...roster,'trend','-',second],{encoding:'utf8',input:JSON.stringify(data)});
  assert.equal(piped.status,0,piped.stderr);
  assert.equal(run(roster,'trend','//untrusted.invalid/share/report.json',second).status,2);
  linkSync(file,path('linked'));
  assert.equal(run(roster,'trend',file,second).status,2);
  const huge=put('large',' '.repeat(4*1024*1024)+JSON.stringify(data));
  assert.equal(run(roster,'trend',huge,second).status,2);
});
