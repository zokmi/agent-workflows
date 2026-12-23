import assert from 'node:assert/strict';
import { test } from 'node:test';
import { symlinkSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));

/** 建立不讀取真實個人設定的雙端安裝環境。 */
function fixture(t) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'p9-')));
  t.after(() => rmSync(home, {recursive:true,force:true}));
  /** 建立合成設定或快照。 */
  function put(name, data) {
    const path = join(home, name);
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
    return path;
  }
  /** 執行指定安裝副本並核對退出碼與遮蔽。 */
  function run(path, args, status=0) {
    const r = spawnSync(process.execPath, [path,...args], {cwd:home, encoding:'utf8',
      env:{...process.env, HOME:home, USERPROFILE:home}});
    assert.doesNotMatch(r.stdout+r.stderr, /PRIVATE/);
    assert.equal(r.status,status,r.stderr+r.stdout.slice(0,200));
    return JSON.parse(r.stdout || r.stderr);
  }
  const roster = join(root,'skills/agent-roster/bin/agent-roster.mjs');
  const compare = (...args) => run(roster,['compare','--home',home,'--project',home,...args]);
  return {home,put,run,compare,roster};
}

test('B1 受管舊版、同步及私人修改分別提示，健檢不寫入', t => {
  const {home,put,run,compare,roster} = fixture(t);
  const cfg = join(root,'skills/workflow-config/bin/workflow-config.mjs');
  const body = 'PRIVATE';
  const hash = createHash('sha256').update(body).digest('hex');
  const old = '<!-- workflow-config:begin sha256='+hash+' -->\n'+body+'\n<!-- workflow-config:end -->';
  const file = put('.codex/AGENTS.md',old);
  const before = compare();
  assert.equal(before.workflowConfig.codex.state,'outdated');
  assert.equal(before.workflowConfig.claude.state,'missing');
  assert.equal(before.workflowConfig.action,'preview-sync');
  assert.equal(readFileSync(file,'utf8'),old);
  const report = run(roster,['report',put('snapshot.json',before),'--format','json']);
  assert.ok(JSON.stringify(report).includes('policyDrift'));
  run(cfg,['sync','--home',home]);
  assert.equal(compare().workflowConfig.action,'none');
  put('.codex/AGENTS.md',old.replace(body,'PRIVATE edited'));
  assert.equal(compare().workflowConfig.action,'inspect');
});

test('B2 同來源逐技能區分版本、測試、腳本、權限和可用範圍，缺少快照不推測', t => {
  const {home,put,compare} = fixture(t);
  const left = 'demo/skills/tool/', right = '.codex/plugins/cache/m/demo/1.0.0/';
  put('.claude/settings.json',{enabledPlugins:{'demo@m':true}});
  put('.codex/config.toml','[plugins."demo@m"]\nenabled = true');
  put('demo/.claude-plugin/plugin.json',{name:'demo'});
  put('.claude/plugins/installed_plugins.json',{plugins:{'demo@m':[
    {installPath:join(home,'demo'),version:'1.0.0',scope:'user'}]}});
  put(right+'.codex-plugin/plugin.json',{name:'demo',version:'1.0.0'});
  for (const dir of [left,right+'skills/tool/']) put(dir+'SKILL.md','same');
  const runtime = put('runtime',{installed:[{name:'demo',marketplaceName:'m',version:'1.0.0',enabled:true}]});
  const check = () => compare('--codex-plugins',runtime).pluginReviews[0];
  assert.equal(compare().pluginReviews[0].action,'verify-installation');
  assert.equal(check().action,'none');
  put(left+'tests/demo.test.mjs','PRIVATE');
  assert.deepEqual(check().impact,['tests']);
  put(left+'scripts/run.ps1','PRIVATE');
  put(left+'SKILL.md','allowed-tools: Read');
  assert.equal(check().action,'review-and-test');
  assert.deepEqual(check().impact,['documentation','permissions','scripts','tests']);
  put(left+'SKILL.md','same');
  put(right+'skills/tool/tests/demo.test.mjs','PRIVATE');
  put(right+'skills/tool/scripts/run.ps1','PRIVATE');
  put('.claude/plugins/installed_plugins.json',{plugins:{'demo@m':[
    {installPath:join(home,'demo'),version:'2.0.0',scope:'user'}]}});
  assert.equal(check().action,'align-version');
  put(left+'SKILL.md','updated docs');
  assert.equal(check().action,'review-docs');
  put('demo/skills/extra/SKILL.md','extra');
  assert.deepEqual(check().claudeOnly,['demo:extra']);
  put('runtime',{installed:[{name:'demo',marketplaceName:'m',version:'1.0.0',enabled:false}]});
  assert.deepEqual(compare('--codex-plugins',runtime).pluginReviews,[]);
});

/** 建立新舊快取及真實 CLI 形狀的雙端安裝證據。 */
function caches(f,agent) {
  const {put,home} = f;
  const base = '.'+agent+'/plugins/cache/m/demo/';
  for (const version of ['1.0.0','1.0.1']) {
    put(base+version+'/.'+agent+'-plugin/plugin.json',{name:'demo',version});
  }
  const installPath = join(home,base,'1.0.1');
  const runtime = put('installed.json',{installed:[{name:'demo',marketplaceName:'m',version:'1.0.1',enabled:true,installed:true}]});
  put('.claude/plugins/installed_plugins.json',{plugins:{'demo@m':[{scope:'user',version:'1.0.1',installPath}]}});
  const tasks = put('tasks.json',{complete:true,actions:[]});
  const args = ['--home',home,'--project',home,'--agent',agent,'--plugin','demo@m','--from','1.0.0','--to','1.0.1',
    ...agent==='codex'?['--codex-plugins',runtime]:[],'--tasks',tasks];
  return {base,args};
}

test('B3 排程、設定、Hook 及額外工具可阻擋清理，排除相似版號與其他插件',t=>{
  const f=fixture(t), {base,args}=caches(f,'codex');
  const cli=join(root,'skills/development-workflow/bin/cleanup-check.mjs');
  const check=(status=1)=>f.run(cli,args,status);
  assert.equal(check(0).ready,true);
  const old = base+'1.0.0/bin/PRIVATE.mjs';
  f.put('tasks.json',{complete:true,actions:['node '+old.replaceAll('/','\\')]});
  assert.deepEqual(check().blockers,['tasks']);
  f.put('tasks.json',{complete:true,actions:[old.replace('1.0.0','1.0.01'),old.replace('demo','other')]});
  f.put('.claude/settings.local.json',{hooks:{Stop:[{command:old}]}});
  f.put('.codex/config.toml','path = "'+old+'"');
  const extra=f.put('tool.txt',old);
  assert.deepEqual(f.run(cli,[...args,'--extra',extra],1).blockers,['config','extra','hooks']);
  assert.ok(readFileSync(join(f.home,base,'1.0.0/.codex-plugin/plugin.json')));
  f.put('tasks.json',{complete:false,actions:[]});
  assert.ok(check().blockers.includes('tasks-unknown'));
  f.put('installed.json',{installed:[]});
  assert.ok(check().blockers.includes('installation'));
  f.run(cli,args.map(x=>x==='1.0.0'?'../PRIVATE':x),2);
});

test('B3 Claude 多作用域、缺少排程清單及目標版本不符均不可放行',t=>{
  const f=fixture(t), {base,args}=caches(f,'claude');
  const cli=join(root,'skills/development-workflow/bin/cleanup-check.mjs');
  assert.ok(f.run(cli,args.slice(0,-2),1).blockers.includes('tasks-unknown'));
  const rows=['1.0.1','1.0.0'].map(version=>({version,installPath:join(f.home,base,version)}));
  f.put('.claude/plugins/installed_plugins.json',{plugins:{'demo@m':rows}});
  assert.ok(f.run(cli,args,1).blockers.includes('installation'));
  f.put(base+'1.0.1/.claude-plugin/plugin.json',{version:'1.0.0',name:'demo'});
  assert.ok(f.run(cli,args,1).blockers.includes('target'));
});

test('兩端安裝副本都能檢查政策、插件差異與清理條件', t=>{
  const f=fixture(t), {home,run,put}=f;
  const install=spawnSync(process.execPath,[join(root,'scripts/install.mjs'),'--install-root',home],
    {cwd:home,encoding:'utf8',env:{...process.env,HOME:home,USERPROFILE:home}});
  assert.equal(install.status,0,install.stderr);
  const codex=caches(f,'codex'), claude=caches(f,'claude');
  put('.claude/settings.json',{enabledPlugins:{'demo@m':true}});
  put('.codex/config.toml','[plugins."demo@m"]\nenabled = true');
  for (const {base} of [codex,claude]) put(base+'1.0.1/skills/tool/SKILL.md','same');
  put('tasks.json','\uFEFF'+JSON.stringify({complete:true,actions:[]}));
  for (const [folder,{args}] of [['.claude',claude],['.agents',codex]]) {
    const skills=join(home,folder,'skills');
    run(join(skills,'workflow-config/bin/workflow-config.mjs'),['sync','--home',home]);
    const report=run(join(skills,'agent-roster/bin/agent-roster.mjs'),['compare','--home',home,'--project',home,
      '--codex-plugins',join(home,'installed.json')]);
    assert.equal(report.workflowConfig.action,'none');
    assert.equal(report.pluginReviews[0].action,'none');
    assert.equal(run(join(skills,'development-workflow/bin/cleanup-check.mjs'),args).ready,true);
  }
});

test('工作流程 CLI 經目錄連結啟動也會執行', t=>{
  const {home,run}=fixture(t);
  const alias=join(home,'alias');
  symlinkSync(join(root,'skills/workflow-config'),alias,process.platform==='win32'?'junction':'dir');
  const status=run(join(alias,'bin/workflow-config.mjs'),['status','--home',home]);
  assert.equal(status.claude.state,'missing');
});
