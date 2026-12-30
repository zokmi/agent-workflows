import { installedCli } from './helpers/installed-cli.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, symlinkSync, renameSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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

test('B1 分離設定、會話與實測，雙端均不因列名推定可呼叫',t=>{
  const {put,compare,ok}=fixture(t);
  put('.claude/settings.json',{skillOverrides:{'p:old':'off','p:check':'off'},
    permissions:{deny:['Skill(p:check)','Bash(PRIVATE)']}});
  put('.agents/skills/demo/SKILL.md','---\nname: demo\n---\nPRIVATE');
  const ca=put('ca.txt','/p:check\np:old');
  const cx=put('cx.txt','$demo');
  const data=put('checks.json',[
    {agent:'claude',name:'p:check',automatic:'blocked',manual:'allowed'},
    {agent:'codex',name:'demo',automatic:'allowed'},
  ]);
  const report=compare('--claude-available',ca,'--available',cx,'--skill-checks',data);
  const [checked,old]=report.claude.skillHealth;
  assert.equal(checked.listed,true);
  assert.equal(checked.denied,true);
  assert.equal(checked.disabled,true);
  assert.equal(checked.automatic,'blocked');
  assert.equal(checked.manual,'allowed');
  assert.ok(checked.issues.includes('manual-allowed'));
  assert.equal(old.automatic,'unknown');
  assert.ok(old.issues.includes('off-listed'));
  const [demo]=report.codex.skillHealth;
  assert.equal(demo.installed,true);
  assert.equal(demo.automatic,'allowed');
  assert.equal(demo.manual,'unknown');
  assert.equal(compare().claude.skillHealth[0].listed,null);
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE/);
  const short=ok(roster,'report',put('snapshot.json',report));
  assert.ok(short.delta.some(row=>row.id.includes('/skillHealth/')));
  assert.doesNotMatch(JSON.stringify(short),/p:check/);
});

test('B1 不接受未驗證的欄位、重複或不明狀態，不回顯探測資料',t=>{
  const {home,put,run,compare}=fixture(t);
  const row={agent:'claude',name:'p:item',automatic:'allowed'};
  for (const bad of [[row,row],[{...row,automatic:'PRIVATE'}],[{...row,command:'PRIVATE'}],'{PRIVATE']) {
    const result=run(roster,'compare','--home',home,'--project',home,'--skill-checks',put('checks.json',bad));
    assert.equal(result.status,2);
    assert.doesNotMatch(result.stdout+result.stderr,/PRIVATE/);
  }
  put('.claude/settings.json',{permissions:{deny:['Skill(p:item)']}});
  const report=compare('--skill-checks',put('checks.json',[row]));
  assert.ok(report.claude.skillHealth[0].issues.includes('automatic-allowed'));
});

test('B2 依端別與審查項目核對明示授權、獨立性、唯讀和能力',t=>{
  const {home,put,compare,run}=fixture(t);
  const file=put('list','quality\nreader\nsecurity-review');
  const args=['--available',file,'--claude-available',file,'--reviewers'];
  const entry={agent:'codex',review:'code-review',provider:'quality',authorized:true,qualified:true,independent:true,readOnly:true};
  const plan=rows=>compare(...args,put('data',rows));
  const report=plan([entry]);
  assert.equal(report.codex.reviewPlan[0].route,'equivalent');
  assert.equal(report.claude.reviewPlan[0].route,'pending');
  assert.equal(report.codex.reviewPlan[1].route,'native');
  for (const key of ['authorized','qualified','independent','readOnly']) {
    assert.equal(plan([{...entry,[key]:false}]).codex.reviewPlan[0].route,'pending');
    assert.equal(plan([{...entry,[key]:undefined}]).codex.reviewPlan[0].route,'pending');
  }
  for (const rows of [[entry,entry],[{...entry,provider:'security-review'}],[{...entry,extra:'PRIVATE'}]]) {
    assert.equal(run(roster,'compare','--home',home,'--project',home,...args,put('invalid',rows)).status,2);
  }
  put('.claude/settings.json',{permissions:{deny:['Skill(quality)','Skill(security-review)']}});
  const checks=put('check',[{agent:'codex',name:'quality',automatic:'blocked'}]);
  const blocked=compare('--skill-checks',checks,...args,put('blocked',[entry,{...entry,agent:'claude'}]));
  assert.equal(blocked.codex.reviewPlan[0].route,'pending');
  assert.ok(blocked.claude.reviewPlan.slice(0,2).every(row=>row.route==='pending'));
  assert.equal(compare('--reviewers',put('empty',[entry])).codex.reviewPlan[0].route,'pending');
});

const custom = [join(repo,'bin/agent-workflows.mjs'),'custom-skills'];

/** 產生不含真實記憶的測試清單。 */
function entry(file,text,extra={}) {
  return {project:'demo',file,status:'已封存',skillsMatching:[],sha256:createHash('sha256').update(text).digest('hex'),...extra};
}

test('B3 預覽、過期保護、新建版本、保留身份、封存重開及缺檔回復',t=>{
  const {home,put,path,ok,run}=fixture(t);
  const records=[entry('old.md','A',{identity:'a'.repeat(64)}),entry('gone.md','B'),
    entry('edit.md','C',{archivedCopy:'PRIVATE'}),entry('same.md','D',{reason:'keep'})];
  const before=put('before.json',{records,branchRows:['PRIVATE']});
  const base='projects/demo/memory/';
  put(base+'new.md','A');
  put(base+'edit.md','changed');
  put(base+'same.md','D');
  put(base+'added.md','E');
  put('projects/not-listed/memory/secret.md','A');
  const args=file=>[custom,'memory-update',file,'--home',home,'--memory-root',path('projects')];
  const preview=ok(...args(before));
  for (const key of ['changed','missing','renamed','added','reopened']) assert.equal(preview[key].length,1,key);
  assert.deepEqual(preview.renamed,['a'.repeat(64)]);
  assert.doesNotMatch(JSON.stringify(preview),/PRIVATE|demo|\.md/);
  assert.equal(existsSync(path(preview.output)),false);
  assert.notEqual(run(...args(before),'--apply').status,0);
  put(base+'added.md','F');
  assert.notEqual(run(...args(before),'--apply','--expect',preview.digest).status,0);
  assert.equal(existsSync(path(preview.output)),false);
  const apply=file=>ok(...args(file),'--apply','--expect',ok(...args(file)).digest);
  const first=path(apply(before).output);
  assert.equal(readFileSync(before,'utf8'),JSON.stringify({records,branchRows:['PRIVATE']}));
  const updated=JSON.parse(readFileSync(first,'utf8'));
  assert.equal(updated.records.length,5);
  assert.ok(updated.records[1].missing);
  assert.equal(updated.records[0].file,'new.md');
  assert.equal(updated.records[0].identity,'a'.repeat(64));
  assert.equal(updated.records[2].status,'待確認');
  assert.equal(updated.records[3].reason,'keep');
  assert.doesNotMatch(JSON.stringify(updated),/PRIVATE/);
  assert.equal(ok(custom,'suggest',first).pending,3);
  assert.notEqual(run(...args(before),'--apply','--expect',ok(...args(before)).digest).status,0);
  const same=ok(...args(first));
  for (const key of ['changed','missing','renamed','added','reopened']) assert.deepEqual(same[key],[]);
  put(base+'gone.md','B');
  assert.deepEqual(ok(...args(first)).reopened,[updated.records[1].identity]);
});

test('B3 不推測重複內容的改名，拒絕越界、重複身份和硬連結',t=>{
  const {home,put,path,ok,run}=fixture(t);
  const source=put('projects/demo/memory/new.md','A');
  const args=records=>[custom,'memory-update',put('index.json',{records}),'--home',home,'--memory-root',path('projects')];
  const row=entry('a.md','A');
  const preview=ok(...args([row,entry('b.md','A')]));
  assert.deepEqual(preview.renamed,[]);
  assert.equal(preview.missing.length,2);
  for (const rows of [[row,row],[{...row,project:'..'}],[{...row,file:'../unsafe.md'}],
    ['a.md','b.md'].map(name=>entry(name,'A',{identity:'b'.repeat(64)}))]) {
    assert.equal(run(...args(rows)).status,2);
  }
  linkSync(source,path('other.md'));
  assert.equal(run(...args([row])).status,2);
});

test('B3 雙端健檢差異依穩定身份比對，順序、改名、新增無關檔不產生假差異',t=>{
  const {home,path,put,compare,ok,run}=fixture(t);
  const content='技能 `PRIVATE`';
  put('projects/demo/memory/a.md',content);
  put('projects/demo/memory/b.md','B');
  const first=put('index.json',{records:[entry('a.md',content),entry('b.md','B')]});
  const root=path('projects');
  const flags=['--memory-root',root,'--available',put('session','valid'),'--memory-index'];
  const report=compare(...flags,first);
  assert.match(report.memoryFindings[0].memoryId,/^[a-f0-9]{64}$/);
  const before=put('before',report);
  renameSync(path('projects/demo/memory/a.md'),path('projects/demo/memory/c.md'));
  put('projects/demo/memory/z.md','Z');
  const args=[custom,'memory-update',first,'--memory-root',root,'--home',home];
  const next=path(ok(...args,'--apply','--expect',ok(...args).digest).output);
  const {records}=JSON.parse(readFileSync(next,'utf8'));
  const reordered=put('other.json',{records:records.reverse()});
  const after=compare(...flags,reordered);
  assert.equal(after.overlap.memoryFiles,3);
  assert.equal(after.memoryFindings[0].memoryId,report.memoryFindings[0].memoryId);
  assert.doesNotMatch(JSON.stringify(after),/PRIVATE|demo|c\.md/);
  const summary=ok(roster,'report',put('after',after),'--before',before);
  assert.ok(summary.delta.length>0 && summary.delta.every(row=>row.state==='unchanged'));
  put('projects/demo/memory/c.md','stale');
  assert.equal(run(roster,'compare','--home',home,...flags,next).status,2);
});

test('B1 安裝快照已停用的 Codex 技能即使會話可見也不選用',t=>{
  const {put,compare}=fixture(t);
  const runtime=put('installed',{installed:[{installed:true,name:'p',marketplaceName:'m',version:'1',enabled:false}]});
  put('.codex/plugins/cache/m/p/1/.codex-plugin/plugin.json',{name:'p',version:'1'});
  put('.codex/plugins/cache/m/p/1/skills/reader/SKILL.md','demo');
  const row={agent:'codex',review:'code-review',provider:'p:reader',authorized:true,qualified:true,readOnly:true,independent:true};
  const {codex}=compare('--available',put('list','p:reader'),'--codex-plugins',runtime,'--reviewers',put('people',[row]));
  assert.equal(codex.skillHealth[0].installed,true);
  assert.ok(codex.skillHealth[0].issues.includes('off-listed'));
  assert.equal(codex.reviewPlan[0].route,'pending');
});

test('B1 至 B3 安裝到兩端的副本均能核對能力、規劃審查及預覽記憶',t=>{
  const {home,path,put,run,ok}=fixture(t);
  const result=run([join(repo,'scripts/install.mjs')],'--install-root',home);
  assert.equal(result.status,0,result.stderr);
  const records=[entry('a.md','A')];
  put('projects/demo/memory/a.md','A');
  const index=put('index.json',{records});
  const flags=['--memory-root',path('projects'),'--home',home];
  const list=put('list','quality');
  const rows=['claude','codex'].map(agent=>({agent,review:'code-review',provider:'quality',
    authorized:true,qualified:true,readOnly:true,independent:true}));
  const people=put('reviewers.json',rows);
  const checks=put('checks.json',rows.map(({agent})=>({agent,name:'quality',automatic:'allowed'})));
  for (const [agent,folder] of [['claude','.claude'],['codex','.agents']]) {
    const dir=path(folder+'/skills');
    const preview=ok([installedCli(dir),'custom-skills'],'memory-update',index,...flags);
    assert.equal(preview.total,1);
    const report=ok([installedCli(dir),'agent-roster'],'compare',...flags,'--memory-index',index,
      '--available',list,'--claude-available',list,'--skill-checks',checks,'--reviewers',people);
    assert.equal(report[agent].skillHealth[0].automatic,'allowed');
    assert.equal(report[agent].reviewPlan[0].route,'equivalent');
    assert.equal(report.overlap.memoryFiles,1);
  }
});

test('B2 受阻完整名稱仍參與短名歧義判斷',t=>{
  const {put,compare}=fixture(t);
  const list=put('session','quality\np:quality');
  const checks=put('probes',[{agent:'codex',name:'p:quality',automatic:'blocked'}]);
  const people=put('people',[{agent:'codex',review:'code-review',provider:'quality',
    authorized:true,qualified:true,independent:true,readOnly:true}]);
  const {codex}=compare('--available',list,'--skill-checks',checks,'--reviewers',people);
  assert.equal(codex.reviewPlan[0].route,'pending');
  assert.equal(codex.reviewPlan[0].reason,'ambiguous');
});

test('B3 週期檢查識別持續缺檔與相同內容復現',t=>{
  const {put,path,home,ok}=fixture(t);
  const index=put('index.json',{records:[entry('a.md','A',{missing:true})]});
  mkdirSync(path('projects'));
  const check=()=>ok(custom,'memory-check',index,'--home',home,'--memory-root',path('projects')).drift;
  assert.deepEqual(check().missing,[]);
  put('projects/demo/memory/a.md','A');
  assert.deepEqual(check().reopened,[1]);
});

test('B1 與 B3 以相同正規路徑檢查及讀取本機證據',t=>{
  const {put,path,compare}=fixture(t);
  mkdirSync(path('outside/dir'),{recursive:true});
  symlinkSync(path('outside/dir'),path('link'),process.platform==='win32'?'junction':'dir');
  put('checks.json',[{agent:'codex',name:'valid'}]);
  put('outside/checks.json',[{agent:'codex',name:'other'}]);
  const {codex}=compare('--skill-checks',path('link')+'/../checks.json');
  assert.equal(codex.skillHealth[0].name,'valid');
});
