import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { compare } from '../skills/agent-roster/lib/compare.mjs';
import { resourceGroups } from '../skills/agent-roster/lib/comparison-details.mjs';
import { memoryScanner } from '../skills/agent-roster/lib/memory.mjs';
import { report, trend } from '../skills/agent-roster/lib/report.mjs';

/** 建立兩端共用的合成檔案與隔離根目錄。 */
function fixture(t) {
  // Windows CI 的 TEMP 可能含 8.3 短名，macOS 也可能經過連結。
  const home = realpathSync.native(mkdtempSync(join(tmpdir(),'compare-fixture-')));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  /** 寫入測試輸入並回傳完整路徑。 */
  function put(name,data) {
    const file = join(home,name);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,typeof data==='string'?data:JSON.stringify(data));
    return file;
  }
  return {home,put};
}

test('跨市場同名技能標記腳本、權限、規則與文件差異，不輸出內容',t=>{
  const {put} = fixture(t);
  const a = {name:'x:tool',source:'plugin:x@a',type:'skill',enabled:true,path:put('a/SKILL.md','PRIVATE')};
  const b = {...a,source:'plugin:x@b',path:put('b/SKILL.md','allowed-tools: Read\n1. 必須檢查')};
  put('b/run.ps1','PRIVATE');
  const [group] = resourceGroups([a],[b]);
  assert.deepEqual(group.impact,['documentation','permissions','scripts','workflow']);
  assert(!JSON.stringify(group).includes('PRIVATE'));
  put('b/notes.md','x'.repeat(4*1024*1024));
  assert.equal(resourceGroups([a],[b])[0].state,'unknown');
});

test('宿主、手動、腳本及 MCP 分開，拒絕重複觀測和命令',t=>{
  const {home,put} = fixture(t);
  const row = {agent:'codex',name:'push-review',mode:'manual',outcome:'passed'};
  const checks = [row,{...row,mode:'host',outcome:'unknown'},{...row,mode:'script'},
    {...row,mode:'mcp',name:'mcp__demo__read',outcome:'blocked'}];
  const cli = fileURLToPath(new URL('../skills/agent-roster/bin/agent-roster.mjs',import.meta.url));
  const data = JSON.parse(execFileSync(process.execPath,[cli,'compare','--home',home,'--project',home,
    '--execution-checks',put('checks.json',checks)]));
  assert.equal(data.execution[1].prerequisite,'unregistered');
  assert.equal(data.execution[3].outcome,'blocked');
  assert.equal(data.hookCoverage.purposes.find(r=>r.purpose===row.name).codex.observed,'unknown');
  for (const bad of [[row,row],[{...row,command:'PRIVATE'}],null]) {
    assert.throws(()=>compare({home,executionChecks:bad}));
  }
});

test('程式識別字與實際叫用同列，保留明示引用和已知停用技能',()=>{
  const inv = {plugins:[],items:[{name:'nb-known',enabled:false}]};
  const scan = memoryScanner(inv,inv,[],[],{},null,[]);
  const hits = scan('技能 `nb-select` `imports` `int` `false` `--arg` `$unknown`',1);
  assert.equal(hits.length,1);
  assert.equal(hits[0].agent,'codex');
  assert.equal(scan('叫用 `nb-select` 和 `nb-known`',2).length,4);
});

test('混合規則標出受管區及手寫行號，不輸出原文',t=>{
  const {home,put} = fixture(t);
  const line = 'PRIVATE repeated policy content';
  put('.codex/AGENTS.md','<!-- workflow-config:begin sha256='+'0'.repeat(64)+' -->\n'+line+'\n<!-- workflow-config:end -->');
  put('project/AGENTS.md',line);
  const {overlap} = compare({home,project:join(home,'project')});
  const pair = overlap.manualOrigins[0];
  assert(pair.some(x=>x.managed && x.scope==='codex' && x.line===2));
  assert(pair.some(x=>!x.managed && x.scope==='project' && x.line===1));
  assert(!JSON.stringify(overlap).includes('PRIVATE'));
});

test('案例預覽按身分處理改名、內容更新、漏列和失效，不帶出私人名稱',t=>{
  const {put} = fixture(t);
  const rows = ['old','edit','absent'].map((s,i)=>({project:'PRIVATE',file:s+'.md',identity:String(i).repeat(64),sha256:'e'.repeat(64),topic:'bdd'}));
  const cli = fileURLToPath(new URL('../skills/custom-skills/bin/custom-skills.mjs',import.meta.url));
  const current = [{...rows[0],file:'new.md'},{...rows[1],sha256:'a'.repeat(64)},rows[2]];
  const output = execFileSync(process.execPath,[cli,'case-preview',put('new.json',{records:current}),
    '--baseline',put('old.json',{records:rows}),'--topic','bdd','--catalog',
    put('catalog.md','- PRIVATE old.md\n- PRIVATE edit.md\n- PRIVATE gone.md')],{encoding:'utf8'});
  assert(!output.includes('PRIVATE'));
  assert.deepEqual(JSON.parse(output).edits.map(x=>x.action),['rename','review','add','review-stale']);
});

test('跨會話範圍、快取失配及分析器版本不可混算，結果變更仍能追蹤',t=>{
  const {home,put} = fixture(t);
  const a = compare({home,available:[]});
  const base = put('base.json',a);
  const md = put('report.md',report([base,'--format','markdown']));
  for (const b of [compare({home}),{...a,baseline:undefined},
    {...a,baseline:{...a.baseline,cacheAligned:false}}]) {
    const other = put('other.json',b);
    assert.throws(()=>report([other,'--before',md]));
    assert.throws(()=>trend([base,other]));
  }
  assert.equal(JSON.parse(trend([md,base])).rounds[1].added,0);
});

test('改名後原路徑被另一身分重用，待人工判別',async t=>{
  const {caseCheck} = await import('../skills/custom-skills/bin/case-index.mjs');
  const {put} = fixture(t);
  const old = {project:'p',file:'old.md',topic:'bdd',identity:'1'.repeat(64)};
  const next = [{...old,file:'new.md'},{...old,identity:'2'.repeat(64)}];
  const preview = caseCheck(put('next.json',{records:next}),{baseline:put('base.json',{records:[old]}),
    topic:'bdd',catalog:put('cat.md','- p old.md')},true);
  assert.deepEqual(preview.edits,[{action:'resolve',line:1}]);
  assert.equal(preview.matched,0);
});

test('跨輪保留實測項目與預期決策，允許實測結果改變',t=>{
  const {home,put} = fixture(t);
  /** 建立有指定技能模式與預期決策的快照。 */
  function snapshot(mode,expected,actual) {
    return compare({home,skillChecks:[{agent:'codex',name:'demo',[mode]:'unknown'}],
      hookChecks:[{agent:'codex',purpose:'push-review',cases:[{expected,actual,triggered:true}]}]});
  }
  const base = put('base.json',snapshot('manual','ask','ask'));
  for (const next of [snapshot('automatic','ask','ask'),snapshot('manual','deny','ask')]) {
    const file = put('next.json',next);
    assert.throws(()=>trend([base,file]));
    assert.throws(()=>report([file,'--before',base]));
  }
  assert.equal(JSON.parse(trend([base,put('changed.json',snapshot('manual','ask','deny'))])).rounds[1].added,1);
});
