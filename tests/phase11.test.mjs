import { compare } from '../skills/agent-roster/lib/compare.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync as run, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path, { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url)),skill=join(root,'skills');
test('Codex 插件四事件涵蓋八個用途，保護決策不得降級為 ask',async t=>{
  const manifest=JSON.parse(fs.readFileSync(join(root,'.codex-plugin/plugin.json')));
  const {hooks}=JSON.parse(fs.readFileSync(join(root,manifest.hooks)));
  const tmp=fs.mkdtempSync(join(fs.realpathSync(tmpdir()),'a11-')),cwd=join(tmp,'repo'),config=join(tmp,'home');
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SystemRoot|ComSpec|Path|PATHEXT|TEMP|TMP|ProgramFiles|ProgramFiles\(x86\)|WINDIR|SystemDrive|ProgramData|PROCESSOR_ARCHITECTURE)$/i.test(k)));
  Object.assign(env,{HOME:config,USERPROFILE:config,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(config,'gitconfig'),GIT_AUTHOR_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_NAME:'Test',GIT_COMMITTER_EMAIL:'test@example.invalid'});
  /** 在隔離環境建立測試檔。 */
  const put=(f,s)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,s)};
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  fs.mkdirSync(config);fs.mkdirSync(cwd);
  /** 僅在測試倉庫執行 Git。 */
  const git=(...a)=>run('git',a,{cwd,env,stdio:'pipe'});
  git('init','-q','-b','feature/123');
  put(join(cwd,'.gitignore'),'.bdd/\n.angular/\nnode_modules/\n');put(join(cwd,'docs/coding-style.md'),'---\nextends: true\n---\n');
  const lib=join(skill,'coding-style/lib'),{loadConfig}=await import(pathToFileURL(join(lib,'config-loader.mjs'))),{planSync}=await import(pathToFileURL(join(lib,'sync-config.mjs')));
  const rules=loadConfig({root:cwd,defaultFile:join(skill,'coding-style/references/default-coding-style.md'),userFile:null});
  for(const it of planSync({root:cwd,config:rules,files:{paths:[],read:()=>null}}))put(join(cwd,it.path),it.expected);
  for(const sub of ['one','two']){put(join(cwd,sub,'package.json'),'{}');put(join(cwd,sub,'package-lock.json'),'{}');put(join(cwd,sub,'node_modules/probe.txt'),'probe')}
  git('add','.');git('commit','-qm','#123 init');const clean=join(tmp,'clean'),guard=join(tmp,'guard'),deps=join(tmp,'deps');
  for(const dir of [clean,guard,deps])git('worktree','add','--detach','-q',dir);
  put(join(guard,'.bdd/probe.txt'),'synthetic evidence');put(join(deps,'two/package-lock.json'),'{"different":true}');
  const cache=join(cwd,'.angular/cache/17/angular-webpack');for(const n of ['old','new'])put(join(cache,n,'pack'),'ok');
  for(const f of ['old/pack','old'])fs.utimesSync(join(cache,f),100,100);
  put(join(cwd,'Good.cs'),'public class GoodName { }\n');git('add','Good.cs');
  /** 只在暫存倉庫建立合成審查紀錄。 */
  const candidate=(...args)=>JSON.parse(run(process.execPath,[join(root,'bin/agent-workflows.mjs'),'delivery-review','HEAD',...args],{cwd,env,stdio:'pipe'}));const check=candidate();candidate('--expect',check.fingerprint,'--record',...check.reviews.map(name=>name+'='+createHash('sha256').update('SYNTHETIC-ONLY-'+name).digest('hex')));
  /** 使用宿主傳入的欄位實際執行插件入口。 */
  function call(command,event='PreToolUse',work=cwd) {
    const tool_name=event==='PostToolUse'?'apply_patch':event==='PreToolUse'?'Bash':undefined;
    const rule=hooks[event][0];
    if (rule.matcher) assert.match(tool_name,new RegExp(rule.matcher));
    assert.equal(rule.hooks[0].command,'node "${PLUGIN_ROOT}/plugins/codex.mjs"');
    const input=JSON.stringify({cwd:work,session_id:'fixture',hook_event_name:event,tool_name,tool_input:{command}});
    const r=spawnSync(process.execPath,[join(root,'plugins/codex.mjs')],{env,cwd:work,input,encoding:'utf8'});
    if (r.status===2) return {block:r.stderr};
    assert.equal(r.status,0,r.stderr);
    return r.stdout?JSON.parse(r.stdout).hookSpecificOutput:{};
  }
  const commit='git commit -m "#123 good"',push='git push origin HEAD';
  assert.deepEqual(call(commit),{});
  assert.deepEqual(call(push),{});
  assert.equal(call('git commit -m "missing"').permissionDecision,'deny');
  put(join(cwd,'.editorconfig'),'drift');
  fs.unlinkSync(join(cwd,'.git/delivery-review.json'));
  assert.equal(call(commit).permissionDecision,'deny');
  assert.equal(call(push).permissionDecision,'deny');
  git('switch','-qc','fix/123');
  git('add','.editorconfig');
  assert.match(call(commit).permissionDecisionReason,/editorconfig/);
  put(join(cwd,'Bad.cs'),'public class bad_name { }\n');
  put(join(cwd,'Skip.md'),'public class bad_name { }\n');
  assert.ok(call('*** Add File: Bad.cs','PostToolUse').additionalContext);
  assert.deepEqual(call('*** Add File: Skip.md','PostToolUse'),{});
  assert.deepEqual(call('','SessionStart'),{});
  assert.equal(fs.existsSync(join(cache,'old/pack')),false);
  assert.ok(fs.existsSync(join(cache,'new/pack')));
  assert.deepEqual(call('','SessionStart',deps),{});
  assert.ok(fs.lstatSync(join(deps,'one/node_modules')).isSymbolicLink());
  assert.ok(!fs.existsSync(join(deps,'two/node_modules')));
  assert.match(call('git worktree remove "'+guard+'"').block,/probe.txt/);
  assert.deepEqual(call('git worktree remove "'+clean+'"'),{});
  assert.deepEqual(call('','UserPromptSubmit'),{});
});

test('Codex 只在執行版本吻合且入口存在時統計八個用途，登記不能代替實測',t=>{
  const home=fs.mkdtempSync(join(fs.realpathSync(tmpdir()),'hook11-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const plugin=JSON.parse(fs.readFileSync(join(root,'plugin.json')));
  const cache=join(home,'.codex/plugins/cache/zokmi-workflows/agent-workflows',plugin.version);
  for (const file of ['plugin.json','.codex-plugin','plugins/codex.mjs',
    ...['review-gate','coding-style','worktree-env'].map(group=>'plugins/'+group+'-hooks/hooks')]) {
    fs.cpSync(join(root,file),join(cache,file),{recursive:true});
  }
  const runtime=[{name:plugin.name,version:plugin.version,marketplaceName:'zokmi-workflows',enabled:true}];
  const rows=()=>compare({home,runtime}).hookCoverage.purposes.map(row=>row.codex);
  assert.equal(rows().length,8);
  assert.ok(rows().every(row=>row.installed && row.configured===1 && row.observed==='unknown'));
  runtime[0].version='0.0.0';
  assert.ok(rows().every(row=>!row.configured));
  runtime[0].version=plugin.version;
  fs.unlinkSync(join(cache,'plugins/codex.mjs'));
  assert.ok(rows().every(row=>!row.configured));
});
