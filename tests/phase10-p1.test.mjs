import { installedCli } from './helpers/installed-cli.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compare } from '../skills/agent-roster/lib/compare.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));

/** 使用獨立家目錄與合成插件，不讀使用者資料。 */
function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()),'p1-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  /** 建立測試檔。 */
  function put(file,value) {
    const path = join(home,file);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,typeof value==='string' ? value : JSON.stringify(value));
    return path;
  }
  const left='demo/skills/', right='.codex/plugins/cache/m/demo/1.0.0/';
  const settings={enabledPlugins:{'demo@m':true},skillOverrides:{'demo:off':'off'},
    permissions:{deny:['Skill(demo:off)','Skill(demo:shared)']}};
  put('.claude/settings.json',settings);
  put('.codex/config.toml','[plugins."demo@m"]\nenabled = true');
  put('demo/.claude-plugin/plugin.json',{name:'demo'});
  put('.claude/plugins/installed_plugins.json',{plugins:{'demo@m':[
    {installPath:join(home,'demo'),version:'1.0.0',scope:'user'}]}});
  put(right+'.codex-plugin/plugin.json',{name:'demo',version:'1.0.0'});
  const runtime=[{name:'demo',marketplaceName:'m',version:'1.0.0',enabled:true}];
  for (const dir of [left,right+'skills/']) {
    for (const name of ['off','shared','flow']) put(dir+name+'/SKILL.md','same');
  }
  const check=(options={})=>compare({home,runtime,...options});
  return {home,put,left,right,settings,runtime,check};
}

test('B4 停用、拒絕、單端缺漏與證據不足有不同建議',t=>{
  const {check,put,right}=fixture(t);
  put(right+'skills/new/SKILL.md','PRIVATE');
  const rows=check().skillDifferences;
  assert.deepEqual(rows.find(r=>r.name==='demo:off').reasons,['disabled','denied']);
  assert.equal(rows.find(r=>r.name==='demo:shared').action,'respect-policy');
  assert.equal(rows.find(r=>r.name==='demo:new').action,'verify-installation');
  assert.ok(!check({runtime:undefined}).skillDifferences.some(r=>r.reasons.includes('not-found')));
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE/);
});

test('B5 行為線索區分派工、分支、指令和權限，純文件變更不誤判',t=>{
  const {check,put,left}=fixture(t);
  put(left+'flow/SKILL.md','PRIVATE documentation');
  const flow=()=>check().pluginReviews[0].skills.find(r=>r.name==='demo:flow');
  assert.deepEqual(flow().behavior,[]);
  put(left+'flow/SKILL.md','allowed-tools: Bash\nDispatch a subagent\ngit worktree add PRIVATE');
  assert.deepEqual(flow().behavior,['branch','command','delegation','permissions']);
  assert.equal(check().pluginReviews[0].action,'review-and-test');
  assert.doesNotMatch(JSON.stringify(flow()),/PRIVATE/);
});

/** 以已驗證的內容摘要建立記憶清單。 */
function indexed(f,items) {
  const records=items.map(([status,text],i)=>{
    const file='PRIVATE-'+i+'.md';
    f.put('memories/demo/memory/'+file,text);
    return {project:'demo',file,status,sha256:createHash('sha256').update(text).digest('hex')};
  });
  return {memoryIndex:f.put('index.json',{records}),memoryRoot:join(f.home,'memories')};
}

test('B6 現行、歷史與過期引用分流，保留舊提示及編號，不顯示內容',t=>{
  const f=fixture(t);
  const opts=indexed(f,[['有效','曾經使用技能 `$PRIVATE-old`\n目前使用技能 `$PRIVATE-new`'],
    ['已封存','技能 `$PRIVATE-ref`'],['過期','技能 `$PRIVATE-expired`'],['待確認','技能 `$PRIVATE-next`']]);
  const result=f.check({...opts,available:['tool']});
  assert.equal(result.memoryFindings.length,4);
  assert.deepEqual(result.memoryReviews.map(r=>r.context),['historical','current','archived','expired','pending']);
  assert.equal(result.memoryReviews[1].action,'check-reference');
  assert.equal(result.memoryReviews[0].line,1);
  assert.ok(result.memoryReviews.every(r=>r.memoryId && r.agent==='codex'));
  assert.doesNotMatch(JSON.stringify(result.memoryReviews),/PRIVATE/);
});

test('B7 重複段落唯讀預覽，略過程式碼、標題與單一檔案內重複',t=>{
  const f=fixture(t);
  const body='PRIVATE same paragraph first line\nsecond line with useful guidance';
  const code='\n\n~~~\nPRIVATE same code block should be ignored\n~~~';
  const first='# Heading\n'+body+'\n\n'+body+code;
  const opts=indexed(f,[['有效',first],['待確認',body.replace('same','  same')+code],['已封存',body]]);
  const rows=f.check(opts).memoryMerges;
  assert.equal(rows.length,1);
  assert.equal(rows[0].action,'retain-history');
  assert.deepEqual(rows[0].locations.map(r=>[r.memory,r.start,r.end]),[[1,2,3],[1,5,6],[2,1,2],[3,1,2]]);
  assert.ok(rows[0].locations.every(r=>r.memoryId));
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE/);
  assert.equal(readFileSync(join(f.home,'memories/demo/memory/PRIVATE-0.md'),'utf8'),first);
  assert.deepEqual(f.check({memory:[f.put('single.md',first)]}).memoryMerges,[]);
});

test('B8 僅分類明確入口，包裝腳本與八項實測分離，複合命令不可推定',t=>{
  const {put,check}=fixture(t);
  const commands=['rtk hook claude','cmd.exe /d /s /c "C:\\PRIVATE\\orca-agent-hook.exe" start',
    'powershell -NoProfile -File "C:\\PRIVATE\\herdr-agent-state.ps1" event',
    'codex-hook.cmd','echo rtk hook','rtk hook && echo PRIVATE','node unknown.js'];
  put('.codex/hooks.json',{hooks:{PreToolUse:[{hooks:commands.map(command=>({command}))}]}});
  const {hookCoverage}=check();
  assert.equal(hookCoverage.purposes.length,8);
  assert.equal(hookCoverage.unclassified.codex,3);
  assert.deepEqual(hookCoverage.auxiliary.codex,{'rtk-hook':1,'orca-agent':1,'herdr-state':1,'codex-wrapper':1});
  assert.ok(hookCoverage.purposes.every(r=>r.codex.configured===0 && r.parity==='unverified'));
  assert.doesNotMatch(JSON.stringify(hookCoverage),/PRIVATE/);
});

test('雙端安裝後 compare CLI 可直接讀取五項分析',t=>{
  const f=fixture(t);
  const {home,put}=f;
  const run=(...args)=>spawnSync(process.execPath,args,{cwd:home,encoding:'utf8',env:{...process.env,HOME:home,USERPROFILE:home}});
  const install=run(join(root,'scripts/install.mjs'),'--install-root',home);
  assert.equal(install.status,0,install.stderr);
  const runtime=put('runtime.json',{installed:f.runtime});
  put(f.left+'flow/SKILL.md','git switch PRIVATE');
  const args=['/d','/v:off','/c','2>nul','orca-agent-hook.exe','start','||','(echo','{}&','exit','0)'];
  put('.codex/hooks.json',{hooks:{PreToolUse:[{command:'cmd.exe',args},{command:'cmd.exe',args:[...args,'evil']}]}});
  const body='技能 `$PRIVATE-not-found` same long paragraph';
  const opts=indexed(f,[['有效',body],['待確認',body]]);
  for (const folder of ['.claude','.agents']) {
    const result=run(installedCli(join(home,folder,'skills')),'agent-roster','compare','--home',home,'--project',home,
      '--memory-root',opts.memoryRoot,'--memory-index',opts.memoryIndex,'--codex-plugins',runtime);
    assert.equal(result.status,0,result.stderr);
    const data=JSON.parse(result.stdout);
    assert.ok(data.skillDifferences.some(r=>r.reasons.includes('denied')));
    assert.ok(data.pluginReviews.some(r=>r.skills.some(s=>s.behavior.includes('branch'))));
    assert.equal(data.memoryReviews.length,2);
    assert.equal(data.memoryMerges[0].action,'review-merge');
    assert.equal(data.hookCoverage.auxiliary.codex['orca-wrapper'],1);
    assert.equal(data.hookCoverage.unclassified.codex,1);
  }
});

test('B4 未探測的雙市集同名技能仍須核對來源，政策與實測矛盾時複驗',t=>{
  const {check,put,home,settings}=fixture(t);
  settings.enabledPlugins['demo@other']=true;
  put('.claude/settings.json',settings);
  put('other/.claude-plugin/plugin.json',{name:'demo'});
  put('other/skills/flow/SKILL.md','different');
  put('.claude/plugins/installed_plugins.json',{plugins:Object.fromEntries(['m','other'].map(m=>
    ['demo@'+m,[{installPath:join(home,m==='m'?'demo':m),version:'1.0.0',scope:'user'}]]))});
  const {skillDifferences:rows}=check({skillChecks:[
    {agent:'claude',name:'demo:off',manual:'allowed'},
    {agent:'codex',name:'demo:flow',automatic:'blocked'}]});
  assert.equal(rows.find(r=>r.name==='demo:off').action,'verify-enforcement');
  assert.equal(rows.find(r=>r.name==='demo:flow' && r.agent==='codex').action,'verify-access');
  assert.equal(rows.find(r=>r.name==='demo:flow' && r.agent==='claude')?.action,'verify-source');
});
