import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compare } from '../skills/agent-roster/lib/compare.mjs';
import { hookCoverage } from '../skills/agent-roster/lib/hook-coverage.mjs';

const roster = fileURLToPath(new URL('../skills/agent-roster/bin/agent-roster.mjs',import.meta.url));
const check = {agent:'claude',purpose:'commit-review'};
const allow = {expected:'allow',triggered:true,actual:'allow'};
const ask = {expected:'ask',triggered:true,actual:'ask'};
const deny = {expected:'deny',triggered:true,actual:'deny'};
const block = {expected:'block',triggered:true,actual:'block'};

/** 以單一用途比較兩端案例，不讀取任何家目錄。 */
function matrix(...checks) {
  return hookCoverage([],[],checks).purposes.find(row=>row.purpose===check.purpose);
}

test('B2 同端同用途必須實際放行及確認或阻擋，單向或跨端拼湊無法通過',()=>{
  for (const protection of [ask,deny,block]) {
    const row = matrix({...check,cases:[allow,protection]},{...check,agent:'codex',cases:[protection]});
    assert.equal(row.claude.observed,'passed');
    assert.equal(row.claude.triggered,true);
    assert.deepEqual(row.claude.cases,[allow,protection]);
    assert.equal(row.codex.observed,'unknown');
    assert.equal(row.verifiedOnly,'claude');
    assert.equal(row.configuredOnly,null);
  }
  const partial = matrix({...check,cases:[allow]},{...check,agent:'codex',cases:[ask,deny]});
  assert.equal(partial.claude.observed,'unknown');
  assert.equal(partial.verifiedOnly,null);
});

test('B2 漏攔、誤攔、確認與阻擋混用、未觸發都優先判失敗',()=>{
  for (const wrong of [{...deny,actual:'allow'},{...ask,actual:'deny'},{...deny,actual:'block'},
    {...ask,triggered:false,actual:null}]) {
    const {claude} = matrix({...check,cases:[allow,block,wrong]});
    assert.equal(claude.observed,'failed');
    assert.equal(claude.triggered,true);
  }
  assert.equal(matrix({...check,cases:[{...allow,actual:'ask'},block]}).claude.observed,'failed');
  const missed = matrix({...check,cases:[{...allow,triggered:false,actual:null}]}).claude;
  assert.equal(missed.triggered,false);
  assert.equal(missed.observed,'failed');
  const legacy = matrix({...check,observed:'passed'});
  assert.equal(legacy.verifiedOnly,'claude');
  assert.equal(legacy.claude.triggered,null);
  assert.deepEqual(legacy.claude.cases,[]);
});

test('B2 拒絕重複、矛盾、不明及多餘欄位，不回顯證據',()=>{
  const detailed = {...check,cases:[allow,deny]};
  const legacy = {...check,observed:'passed'};
  for (const cases of [[],null,'allow',[null],[allow,allow],[{...ask,actual:'PRIVATE'}],
    [{...ask,triggered:'true'}],[{...ask,triggered:false}],[{...ask,actual:null}],
    [{...ask,expected:'unknown'}],[{...allow,command:'PRIVATE'}],[{triggered:false,expected:'deny'}]]) {
    assert.throws(()=>matrix({...check,cases}),{message:'Hook 用途實測格式錯誤'});
  }
  for (const rows of [[legacy,detailed],[detailed,detailed],[{...detailed,observed:'passed'}],
    [{...detailed,agent:'other'}],[{...detailed,purpose:'PRIVATE'}],[{...detailed,notes:'PRIVATE'}]]) {
    assert.throws(()=>matrix(...rows),{message:'Hook 用途實測格式錯誤'});
  }
});

/** 用合成家目錄執行公開入口，避免接觸真實設定或插件。 */
function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()),'hook-matrix-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  /** 寫入指定內容，供實際盤點或 CLI 讀取。 */
  function put(path,value) {
    const file = join(home,path);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,typeof value==='string' ? value : JSON.stringify(value));
    return file;
  }
  /** 指定相同家目錄及專案，封閉 CLI 的掃描範圍。 */
  function run(...args) {
    return spawnSync(process.execPath,[roster,'compare','--home',home,'--project',home,...args],{
      cwd:home,encoding:'utf8',env:{...process.env,HOME:home,USERPROFILE:home},
    });
  }
  return {home,put,run};
}

test('B2 安裝和登記分開，停用或未知不算插件登記，支援內建 Node 參數',t=>{
  const {home,put} = fixture(t);
  const id = 'coding-style-hooks@zokmi-workflows';
  const installPath = join(home,'PRIVATE');
  put('.claude/plugins/installed_plugins.json',{plugins:{[id]:[{scope:'user',installPath}]}});
  put('PRIVATE/hooks/commit-gate.mjs','PRIVATE');
  put('PRIVATE/hooks/hooks.json',{hooks:{PreToolUse:[{hooks:[
    {command:'node',args:['${CLAUDE_PLUGIN_ROOT}/hooks/commit-gate.mjs','${CLAUDE_PROJECT_DIR}']},
  ]}]}});
  for (const [enabled,state,count] of [[undefined,'unknown',0],[false,'disabled',0],[true,'enabled',1]]) {
    put('.claude/settings.json',{enabledPlugins:{[id]:enabled}});
    const report = compare({home});
    const row = report.hookCoverage.purposes.find(r=>r.purpose==='commit-style');
    assert.equal(row.claude.installed,true);
    assert.equal(row.claude.state,state);
    assert.equal(row.claude.configured,count);
    assert.equal(row.claude.triggered,null);
    assert.equal(row.claude.observed,'unknown');
    assert.equal(row.configuredOnly,enabled ? 'claude' : null);
    assert.doesNotMatch(JSON.stringify(report),/PRIVATE/);
  }
});

test('B2 Codex 安裝需清單與相同版本的腳本，命令路徑、快取或清單自帶路徑均不採信',t=>{
  const {home,put,run} = fixture(t);
  const root = '.codex/plugins/cache/m/demo/one';
  put('.codex/config.toml','[plugins."demo@m"]\nenabled = true');
  put(root+'/.codex-plugin/plugin.json',{name:'demo',version:'1'});
  const file = put(root+'/hooks/commit-review-gate.mjs',"import { writeFileSync } from 'node:fs'; writeFileSync('ran','PRIVATE');");
  put('.codex/hooks.json',{hooks:{PreToolUse:[{command:'node',args:[file]}]}});
  const plugin = {name:'demo',marketplaceName:'m',version:'1',enabled:true,installPath:join(home,'PRIVATE')};
  const get = runtime=>compare({home,runtime}).hookCoverage.purposes.find(r=>r.purpose==='commit-review').codex;
  for (const runtime of [undefined,[],[{...plugin,installed:false}],[{...plugin,version:'2'}]]) {
    const side = get(runtime);
    assert.equal(side.configured,1);
    assert.equal(side.installed,null);
    assert.equal(side.state,'unknown');
  }
  const off = get([{...plugin,enabled:false}]);
  assert.equal(off.installed,true);
  assert.equal(off.state,'disabled');
  const args = ['--codex-plugins',put('plugins.json',{installed:[plugin]}),'--hook-checks'];
  const evidence = {...check,agent:'codex',cases:[allow,ask,block]};
  const result = run(...args,put('checks.json',[evidence]));
  assert.equal(result.status,0,result.stderr);
  assert.doesNotMatch(result.stdout,/PRIVATE|commit-review-gate\.mjs|hook-matrix-/);
  const row = JSON.parse(result.stdout).hookCoverage.purposes.find(r=>r.purpose===check.purpose);
  assert.equal(row.codex.installed,true);
  assert.equal(row.codex.state,'enabled');
  assert.equal(row.codex.configured,1);
  assert.equal(row.codex.triggered,true);
  assert.equal(row.verifiedOnly,'codex');
  const invalid = run(...args,put('bad.json',[{...evidence,cases:[{...allow,command:'PRIVATE'}]}]));
  assert.equal(invalid.status,2);
  assert.doesNotMatch(invalid.stderr+invalid.stdout,/PRIVATE/);
  assert.equal(existsSync(join(home,'ran')),false);
});

test('B2 插件內連結不可將外部腳本當成本機安裝',t=>{
  const {home,put} = fixture(t);
  const installPath = join(home,'plugin');
  put('.claude/plugins/installed_plugins.json',{plugins:{'demo@m':[{scope:'user',installPath}]}});
  put('outside/commit-review-gate.mjs','PRIVATE');
  mkdirSync(installPath);
  symlinkSync(join(home,'outside'),join(installPath,'hooks'),process.platform==='win32'?'junction':'dir');
  const row = compare({home}).hookCoverage.purposes.find(r=>r.purpose===check.purpose);
  assert.equal(row.claude.installed,null);
});
