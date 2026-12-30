import { installedCli } from './helpers/installed-cli.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compare } from '../skills/agent-roster/lib/compare.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));

/** 每個測試只讀寫隔離家目錄。 */
function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()),'p10-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  /** 建立合成證據。 */
  function put(file,value) {
    const path = join(home,file);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,typeof value==='string' ? value : JSON.stringify(value));
    return path;
  }
  return {home,put};
}

test('B1 跨端路由分開呈現當輪證據、授權與缺少的資格', t=>{
  const {home}=fixture(t);
  const reviewer={agent:'codex',review:'code-review',provider:'team:reader',independent:true,qualified:true};
  const options={home,available:['team:reader'],reviewers:[reviewer]};
  const row=()=>compare(options).reviewCoverage[0];
  assert.equal(row().claude.status,'no-session');
  assert.deepEqual(row().codex.missing,['authorized','readOnly']);
  assert.equal(row().codex.status,'approval-required');
  Object.assign(reviewer,{authorized:true,readOnly:true});
  assert.equal(row().codex.status,'planned');
  options.sessionIds={codex:'PRIVATE'};
  options.reviewChecks=[{agent:'codex',review:reviewer.review,provider:reviewer.provider,effectiveTools:['read_file'],sessionId:'PRIVATE',
    outcome:'passed',checkedAt:new Date().toISOString()}];
  assert.equal(row().codex.status,'verified');
  assert.equal(row().codex.route,'equivalent');
  assert.equal(compare(options).reviewCoverage[1].codex.status,'unavailable');
  options.sessionIds.codex='new';
  assert.equal(row().codex.status,'session-mismatch');
  assert.doesNotMatch(JSON.stringify(row()),/PRIVATE/);
  const native=compare({home,available:['code-review'],claudeAvailable:['readonly-auditor']}).reviewCoverage[0];
  assert.equal(native.codex.route,'native');
  assert.equal(native.claude.status,'approval-required');
});

/** 產生當輪宿主的正反實測，不使用真實命令。 */
function probe(agent,purpose,expected=['allow','deny']) {
  return {agent,purpose,mode:'host',sessionId:'PRIVATE-'+agent,checkedAt:new Date().toISOString(),
    cases:expected.map(value=>({expected:value,actual:value,triggered:true}))};
}

test('B2 八項用途比對同輪宿主案例，腳本、過期與不同決策不得當成一致',t=>{
  const {home}=fixture(t);
  const sessionIds={claude:'PRIVATE-claude',codex:'PRIVATE-codex'};
  const options={home,sessionIds,hookChecks:[]};
  const purposes=compare({home}).hookCoverage.purposes;
  assert.equal(purposes.length,8);
  for (const {purpose} of purposes) {
    const expected=['edit-style','cache-cleanup','worktree-dependencies'].includes(purpose) ?
      ['applied','skipped'] : ['allow','deny'];
    for (const agent of ['claude','codex']) options.hookChecks.push(probe(agent,purpose,expected));
  }
  const rows=()=>compare(options).hookCoverage.purposes;
  assert.ok(rows().every(r=>r.parity==='matched'));
  const [left,right]=options.hookChecks;
  right.mode='script';
  assert.equal(rows()[0].parity,'unverified');
  right.mode='host';
  right.cases=probe('codex',right.purpose,['allow','ask']).cases;
  assert.equal(rows()[0].parity,'different-cases');
  right.cases[0].actual='deny';
  assert.equal(rows()[0].parity,'failed');
  right.sessionId='old';
  assert.equal(rows()[0].codex.evidence,'session-mismatch');
  left.checkedAt='2020-01-01T00:00:00.000Z';
  assert.equal(rows()[0].claude.evidence,'expired');
  assert.doesNotMatch(JSON.stringify(rows()),/PRIVATE/);
  assert.equal(compare({home,hookChecks:[{agent:'codex',purpose:left.purpose,observed:'passed'}]})
    .hookCoverage.purposes[0].parity,'unverified');
});

/** 建立兩版快取、安裝證據及空白的可信任工作與程序清單。 */
function cache(f,agent) {
  const {home,put}=f;
  const base='.'+agent+'/plugins/cache/m/tool/';
  for (const version of ['1.0.0','1.1.0']) {
    put(base+version+'/.'+agent+'-plugin/plugin.json',{name:'tool',version});
  }
  const source=base+'1.0.0/';
  if (agent==='claude') put(source+'.orphaned_at','1');
  put('.claude/plugins/installed_plugins.json',{plugins:{'tool@m':[{version:'1.1.0',installPath:join(home,base,'1.1.0')}]}});
  const list=put('plugins.json',{installed:[{installed:true,enabled:true,name:'tool',marketplaceName:'m',version:'1.1.0'}]});
  const tasks=put('tasks.json',{complete:true,actions:[]});
  const data={complete:true,checkedAt:new Date().toISOString(),commands:[]};
  const processes=put('processes.json',data);
  const args=['--agent',agent,'--home',home,'--plugin','tool@m','--from','1.0.0','--to','1.1.0',
    '--codex-plugins',list,'--tasks',tasks,'--processes',processes];
  return {args,source,data};
}

/** 啟動安裝副本，驗證錯誤也不輸出私人資料。 */
function run(home,path,args,code=0) {
  const result=spawnSync(process.execPath,[...path,...args],{cwd:home,encoding:'utf8',env:{...process.env,HOME:home,USERPROFILE:home}});
  assert.doesNotMatch(result.stdout+result.stderr,/PRIVATE/);
  assert.equal(result.status,code,result.stderr+result.stdout.slice(0,130));
  return JSON.parse(result.stdout || result.stderr);
}

test('B3 活躍與不明標記、程序參照及過期快照均阻擋，變更後舊摘要失效',t=>{
  const f=fixture(t), {args,source,data}=cache(f,'claude');
  const path=[join(root,'bin/agent-workflows.mjs'),'cleanup-check'];
  const check=(code,...more)=>run(f.home,path,[...args,...more],code);
  const preview=check(0);
  assert.match(preview.digest,/^[a-f0-9]{64}$/);
  const apply=['--quarantine','--expect',preview.digest];
  const alternate=f.put('alternate.json',data);
  assert.ok(run(f.home,path,[...args.slice(0,-1),alternate,...apply],1).blockers.includes('changed'));
  f.put('tasks.json',{complete:true,actions:['another clean task']});
  assert.ok(check(1,...apply).blockers.includes('changed'));
  f.put('tasks.json',{complete:true,actions:[]});
  f.put('processes.json',{...data,commands:['node '+source+'PRIVATE']});
  assert.ok(check(1,...apply).blockers.includes('processes'));
  f.put('processes.json',{...data,checkedAt:'2020-01-01T00:00:00.000Z'});
  assert.ok(check(1).blockers.includes('processes-unknown'));
  f.put('processes.json',data);
  f.put(source+'file','PRIVATE');
  assert.ok(check(1,...apply).blockers.includes('changed'));
  f.put(source+'.in_use/'+process.pid,'');
  assert.ok(check(1).blockers.includes('in-use'));
  f.put(source+'.in_use/PRIVATE','');
  assert.ok(check(1).blockers.includes('usage-unknown'));
  assert.ok(existsSync(join(f.home,source)));
});

test('兩端安裝副本可核對路由、宿主案例及隔離舊版，保留復原內容',t=>{
  const f=fixture(t), {home,put}=f;
  const install=spawnSync(process.execPath,[join(root,'scripts/install.mjs'),'--install-root',home],
    {cwd:home,encoding:'utf8',env:{...process.env,HOME:home,USERPROFILE:home}});
  assert.equal(install.status,0,install.stderr);
  const names=put('names','code-review');
  const checks=put('hooks.json',['claude','codex'].map(agent=>probe(agent,'push-review')));
  for (const [folder,agent] of [['.claude','claude'],['.agents','codex']]) {
    const skills=join(home,folder,'skills');
    const report=run(home,[installedCli(skills),'agent-roster'],['compare','--home',home,'--project',home,
      '--available',names,'--claude-available',names,'--hook-checks',checks,
      '--claude-session-id','PRIVATE-claude','--codex-session-id','PRIVATE-codex']);
    assert.equal(report.reviewCoverage[0][agent].route,'native');
    assert.equal(report.hookCoverage.purposes.find(p=>p.purpose==='push-review').parity,'matched');
    const {args,source}=cache(f,agent);
    const cli=[installedCli(skills),'cleanup-check'];
    const {digest}=run(home,cli,args);
    run(home,cli,[...args.slice(0,-2),'--quarantine','--expect',digest],2);
    assert.ok(existsSync(join(home,source)));
    if (agent==='codex') {
      const other=put('other.json',{installed:[{installed:true,enabled:true,name:'tool',marketplaceName:'m',version:'1.1.0'}]});
      const replaced=args.map(arg=>arg===join(home,'plugins.json') ? other : arg);
      assert.ok(run(home,cli,[...replaced,'--quarantine','--expect',digest],1).blockers.includes('changed'));
    }
    assert.equal(run(home,cli,[...args,'--quarantine','--expect',digest]).quarantined,true);
    assert.ok(!existsSync(join(home,source)));
    assert.ok(existsSync(join(home,'.'+agent,'plugins/quarantine',digest,'.'+agent+'-plugin/plugin.json')));
    assert.ok(existsSync(join(home,'.'+agent,'plugins/cache/m/tool/1.1.0')));
    assert.ok(run(home,cli,args,1).blockers.includes('source'));
  }
});
