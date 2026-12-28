import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkedRoutes } from '../skills/agent-roster/lib/review-routes.mjs';

const now = Date.parse('2026-01-02T00:00:00Z');
const native = {agent:'claude', review:'code-review', provider:'code-review',
  checkedAt:new Date(now).toISOString(), sessionId:'round-A', outcome:'passed'};

/** 固定時間與當輪身分，直接檢查路由，不連線外部服務。 */
function plan(row,extra={}) {
  return checkedRoutes(['code-review'],{agent:'claude',reviews:['code-review'],
    sessionId:'round-A',reviewChecks:[row],now,...extra})[0];
}

test('B1 只接受當輪、當端、當項及當人的新鮮實測，停用與拒絕優先',()=>{
  assert.equal(plan(native).route,'native');
  for (const [change,reason] of [
    [{sessionId:'old'},'session-mismatch'],
    [{checkedAt:'2026-01-01T00:00:00.000Z'},'expired'],
    [{checkedAt:'2026-01-02T00:00:00.001Z'},'future'],
    [{outcome:'disabled'},'disabled'],[{outcome:'blocked'},'blocked'],
    [{outcome:'failed'},'failed'],[{outcome:'unknown'},'unverified'],
    [{agent:'codex'},'unverified'],[{provider:'other'},'unverified'],[{review:'security-review'},'unverified'],
  ]) {
    const result=plan({...native,...change});
    assert.equal(result.route,'pending');
    assert.equal(result.reason,reason);
  }
  for (const flag of [{disabled:true},{denied:true},{automatic:'blocked'}]) {
    assert.equal(plan(native,{health:[{name:native.provider,...flag}]}).route,'pending');
  }
  assert.equal(plan(native,{reviewChecks:[]}).route,'pending');
  for (const row of [{...native,checkedAt:'2026-02-31T12:00:00Z'},{...native,command:'PRIVATE'},
    {...native,outcome:'pass'},{...native,sessionId:''},{...native,review:'unknown'}]) assert.throws(()=>plan(row));
  assert.throws(()=>plan(native,{reviewChecks:[native,native]}));
  assert.throws(()=>plan(native,{sessionId:undefined}));
});

test('B1 只推薦通過當輪實測的備選人，仍需獨立授權',()=>{
  const provider='readonly-auditor';
  const probe={...native,provider,effectiveTools:['Read']};
  const get=reviewChecks=>checkedRoutes([provider],{agent:'claude',reviews:['code-review'],
    sessionId:native.sessionId,reviewChecks,now})[0];
  for(const outcome of ['disabled','blocked','failed','unknown']) {
    const row=get([{...probe,outcome}]);
    assert.equal(row.reason,outcome==='unknown'?'unverified':outcome);
    assert.equal(row.candidate,undefined);
  }
  assert.equal(get([]).reason,'unverified');
  assert.equal(get([{...probe,checkedAt:'2025-12-20T00:00:00Z'}]).reason,'expired');
  assert.equal(get([probe]).candidate,provider);
  assert.equal(get([probe]).reason,'approval-required');
});

test('B1 無完整人選核對、當輪實測或逐項授權，不能替代審查',()=>{
  const reviewer={agent:'codex',review:'code-review',provider:'team:reader',
    qualified:true,authorized:true,independent:true,readOnly:true};
  const probe={...native,effectiveTools:['read_file'],agent:'codex',provider:reviewer.provider};
  const opts={agent:'codex',reviews:['code-review'],allowed:new Map([['code-review',reviewer.provider]]),
    reviewers:[reviewer],reviewChecks:[probe],sessionId:native.sessionId,now};
  const get=changes=>checkedRoutes(['team:reader'],{...opts,...changes})[0];
  assert.equal(get({}).route,'equivalent');
  for(const change of [{reviewers:undefined},{reviewers:[]},{reviewChecks:[]},{allowed:new Map()},
    {reviewers:[{...reviewer,qualified:false}]},{reviewChecks:[{...probe,sessionId:'other'}]}]) {
    assert.equal(get(change).route,'pending');
  }
});

/** 比對兩個實際入口的結果，不落地任何使用者權限或正式審查結論。 */
test('B1 compare 與 candidate 共用嚴格判定、拒絕缺參數，輸出不洩漏會話代號',t=>{
  const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'review-check-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const put=(name,value)=>{const file=join(dir,name);writeFileSync(file,value);return file;};
  // 不繼承外層儲存庫、索引或設定。停用 Git 範本與 hooks，避免觸及真正的候選。
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
  Object.assign(env,{HOME:dir,USERPROFILE:dir,XDG_CONFIG_HOME:dir,GIT_CONFIG_NOSYSTEM:'1',
    GIT_CONFIG_GLOBAL:join(dir,'empty.gitconfig'),GIT_ALLOW_PROTOCOL:'file'});
  const run=(file,...args)=>spawnSync(file,args,{cwd:dir,encoding:'utf8',env});
  const cli=(path,...args)=>run(process.execPath,fileURLToPath(new URL('../skills/'+path,import.meta.url)),...args);
  const roster=(...args)=>cli('agent-roster/bin/agent-roster.mjs','compare','--home',dir,'--project',dir,...args);
  const candidate=(...args)=>cli('delivery-review/bin/candidate.mjs','main','--feature',...args);
  const session=put('session','code-review,security-review');
  const checks=put('checks',JSON.stringify([{...native,checkedAt:new Date().toISOString()}]));
  const args=['--review-checks',checks];
  const id=['--session-id','round-A'];
  assert.equal(run('git','init','--template=','-b','main').status,0);
  const top=run('git','rev-parse','--show-toplevel');
  assert.equal(top.status,0,top.stderr);
  assert.equal(realpathSync.native(top.stdout.trim()),realpathSync.native(dir));
  assert.equal(run('git','-c','core.hooksPath='+join(dir,'empty-hooks'),
    '-c','user.email=test@example.invalid','-c','user.name=Test','-c','commit.gpgsign=false',
    'commit','--allow-empty','-m','init').status,0);
  const compare=roster('--claude-available',session,'--claude-session-id','round-A',...args);
  const options=['--agent','claude','--session',session];
  const delivery=candidate(...options,...args,...id);
  for(const r of [compare,delivery]) {
    assert.equal(r.status,0,r.stderr);
    assert.doesNotMatch(r.stdout,/round-A/);
  }
  const a=JSON.parse(compare.stdout).claude.reviewPlan;
  const b=JSON.parse(delivery.stdout).plan;
  assert.deepEqual(a.slice(0,b.length),b);
  assert.deepEqual(b.map(x=>x.route),['native','pending','pending']);
  const report=(...args)=>cli('agent-roster/bin/agent-roster.mjs','report',...args);
  const checked=put('checked.json',compare.stdout);
  const raw=put('raw.json',roster('--claude-available',session).stdout);
  const summary=report(checked);
  assert.equal(summary.status,0,summary.stderr);
  assert.match(summary.stdout,/claude\/reviewChecks\//);
  assert.doesNotMatch(summary.stdout,/round-A/);
  assert.equal(report(raw,'--before',checked).status,2);
  for(const r of [roster('--claude-available',session,...args),candidate(...options,...args),
    candidate(...options,...id),candidate(...options,...id,...args,'--verify')]) assert.equal(r.status,2);
});

test('兩端替代者須有當輪有效工具集合，不能用布林宣告或跨端名稱代替',()=>{
  for (const [agent,read,extra] of [['claude','Read','Grep'],['codex','read_file','list_dir']]) {
    const reviewer={agent,review:'security-review',provider:'team:security',
      qualified:true,authorized:true,independent:true,readOnly:true};
    const probe={...native,agent,review:reviewer.review,provider:reviewer.provider};
    const check=fields=>checkedRoutes([reviewer.provider],{agent,now,reviews:[reviewer.review],
      reviewers:[reviewer],sessionId:probe.sessionId,reviewChecks:[{...probe,...fields}],
      allowed:new Map([[reviewer.review,reviewer.provider]])})[0];
    assert.equal(check({}).reason,'read-only-required');
    assert.equal(check({effectiveTools:[read,extra]}).route,'equivalent');
    for (const tools of [[],[extra],[read,'Bash'],[read,'Write'],[read,'exec_command'],[read,'apply_patch'],
      [read,'DeferredToolPlaceholder'],[read,'Agent'],['Read','read_file']]) {
      assert.equal(check({effectiveTools:tools}).reason,'read-only-required');
    }
    assert.throws(()=>check({effectiveTools:'Read'}));
    assert.equal(check({effectiveTools:[read],sessionId:'old'}).reason,'session-mismatch');
  }
});
