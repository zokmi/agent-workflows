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


test('B4 同名跨來源比較兩端啟用狀態，停用不混入有效版本',t=>{
  const {put,path,compare}=fixture(t);
  put('.claude/settings.json',{enabledPlugins:{'demo@m':true}});
  put('.claude/plugins/installed_plugins.json',{plugins:{'demo@m':[{installPath:path('demo'),version:'1',scope:'user'}]}});
  put('demo/.claude-plugin/plugin.json',{name:'demo'});
  const installed=['x','y'].map((marketplaceName,i)=>({name:'demo',version:'2',marketplaceName,enabled:i===0}));
  const [group]=compare('--codex-plugins',put('runtime',{installed})).marketplaceGroups;
  assert.equal(group.sources.length,3);
  assert.equal(group.versionMismatch,true);
  assert.deepEqual(group.duplicateAgents,[]);
  assert.equal(compare().marketplaceGroups.length,0);
});

test('B5 說明相同仍比對腳本、二進位與額外資源，連結視為未知',t=>{
  const {put,compare,path}=fixture(t);
  const dirs=['.agents/skills/a/','.claude/skills/b/'];
  for (const dir of dirs) put(dir+'SKILL.md','shared');
  const result=()=>compare().resourceGroups[0];
  assert.equal(result().state,'identical');
  put(dirs[0]+'scripts/test.js','PRIVATE');
  put(dirs[1]+'scripts/test.js','OTHER');
  put(dirs[0]+'assets/data','bin');
  assert.deepEqual(result().differences,['assets','scripts']);
  assert.doesNotMatch(JSON.stringify(result()),/PRIVATE|test.js/);
  linkSync(path(dirs[0]+'assets/data'),path('link'));
  assert.equal(result().state,'unknown');
});

test('B6 忽略歷史、程式、CLI 與原生工具，保留當前技能引用',t=>{
  const {put,compare}=fixture(t);
  const file=put('demo.md',['曾使用技能 `old-name`','工具 `Read` `--foo` `myFunction`',
    '歷史路徑 ~/.codex/plugins/cache/m/name/1/skills','```','技能 `demo`','```','改用技能 `new-name`'].join('\n'));
  const report=compare('--memory',file);
  assert.deepEqual(report.memoryFindings.map(r=>r.line),[7,7]);
});

test('B7 重複規則分開計算管理區塊、技能文件及手動維護',t=>{
  const {put,compare}=fixture(t);
  const line='same long rule repeated in both sources';
  for(const file of ['AGENTS.md','CLAUDE.md']) put(file,'<!-- workflow-config:begin sha256='+'a'.repeat(64)+' -->\n'+line+'\n<!-- workflow-config:end -->\n'+line+' manual\n'+line+' external');
  put('.agents/skills/demo/SKILL.md',line+' external');
  put('.codex/plugins/cache/m/demo/1/.codex-plugin/plugin.json',{name:'demo',version:'1'});
  put('.codex/plugins/cache/m/demo/1/skills/s/SKILL.md',line+' external');
  const runtime=put('runtime',{installed:[{name:'demo',version:'1',marketplaceName:'m',enabled:true}]});
  assert.equal(compare('--codex-plugins',runtime).overlap.ruleSources.pluginDocs,1);
  const overlap=compare().overlap;
  assert.equal(overlap.duplicateRuleLines,3);
  assert.deepEqual(overlap.ruleSources,{managed:1,pluginDocs:0,skillDocs:1,manual:1});
});

test('B8 追查索引漏列、孤立、封存變更、缺檔與歧義，不輸出檔名',t=>{
  const {put,ok,run}=fixture(t);
  const file=[join(repo,'bin/agent-workflows.mjs'),'custom-skills'];
  const rows=['old.md','new.md','gone.md','same.md'].map((file,i)=>({file,project:'p',topic:'bdd',status:'已封存',sha256:'a'.repeat(64),identity:String(i).repeat(64)}));
  const before=put('before',{records:rows});
  const current=put('current',{records:[{...rows[0],sha256:'b'.repeat(64)},rows[1],{...rows[2],missing:true},rows[3],
    {...rows[3],identity:'f'.repeat(64),project:'q'}]});
  const catalog=put('catalog.md','- PRIVATE　old.md\n- p　other.md\n- p　gone.md\n- alias　same.md');
  const args=[file,'case-check',current,'--catalog',catalog,'--baseline',before,'--topic','bdd'];
  const report=ok(...args);
  assert.deepEqual(report.unindexed,[2]);
  assert.deepEqual(report.archivedChanged,[1]);
  assert.deepEqual(report.staleLines,[2,3]);
  assert.deepEqual(report.ambiguousLines,[4]);
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE|\.md/);
  put('catalog.md','- p　same.md\n- p　same.md');
  const exact=ok(...args);
  assert.deepEqual(exact.ambiguousLines,[]);
  assert.deepEqual(exact.duplicateLines,[2]);
  assert.ok(exact.unindexed.includes(5));
  put('catalog.md','- p'+' '.repeat(80000)+'invalid');
  assert.deepEqual(ok(...args).staleLines,[1]);
  assert.equal(run(...args,'--apply').status,2);
});

test('B7 同檔混合受管理和手動行不受先後影響',t=>{
  const {put,compare}=fixture(t);
  const line='manual copy also inside a managed block';
  const block='<!-- workflow-config:begin sha256='+'b'.repeat(64)+' -->\n'+line+'\n<!-- workflow-config:end -->';
  put('CLAUDE.md',block);
  for (const content of [block+'\n'+line,line+'\n'+block]) {
    put('AGENTS.md',content);
    const {overlap}=compare();
    assert.equal(overlap.duplicateRuleLines,1);
    assert.equal(overlap.ruleSources.manual,1);
  }
});
