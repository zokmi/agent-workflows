// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { realpathSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../hooks/commit-gate.mjs', import.meta.url));
const fixtures = new URL('./fixtures/', import.meta.url);

/** 建立獨立工作目錄，以暫存設定驅動原始 hook 入口。 @param {import('node:test').TestContext} t */
function setup(t) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'commit-gate-test-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const env = {...process.env, HOME:root, USERPROFILE:root, CODING_STYLE_USER_FILE:join(root,'user.md'), CLAUDE_PLUGIN_DATA:join(root,'plugin'), GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:join(root,'gitconfig')};
  /** 呼叫測試用 Git。 @param {string[]} args */
  function git(...args) {
    const p = spawnSync('git', args, {cwd:root, env, encoding:'utf8'});
    assert.equal(p.status,0,p.stderr);
  }
  /** 送出一次 Shell 事件。 @param {string} command @param {object} [fields] */
  function gate(command,fields={}) {
    const input=JSON.stringify({hook_event_name:'PreToolUse',tool_name:'Bash',cwd:root,tool_input:{command},...fields});
    const p=spawnSync(process.execPath,[entry,root],{cwd:root,env,input,encoding:'utf8'});
    assert.equal(p.status,0,p.stderr);
    return p.stdout ? JSON.parse(p.stdout).hookSpecificOutput : {};
  }
  git('init','-q');
  return {root,git,gate};
}

test('PowerShell 與 Bash 入口都阻擋漂移，忽略文字範例並提示複合提交',t=>{
  const {root,git,gate}=setup(t);
  /** 執行 PowerShell 事件。 */
  const ps=command=>gate(command,{tool_name:'PowerShell'});
  for (const command of ['git -C $repo commit','git -C ${env:REPO} commit','git -C . -C "$repo" commit','git --git-dir=other/.git commit']) {
    assert.equal(ps(command).permissionDecision,'ask',command);
  }
  mkdirSync(join(root,'docs'));
  writeFileSync(join(root,'docs/coding-style.md'),'---\nextends: false\n---\n');
  assert.deepEqual(ps('git commit'),gate('git commit'));
  git('add','docs/coding-style.md');
  assert.equal(gate('git commit').permissionDecision,'deny');
  for(const command of ['git commit','git.exe commit','& git commit','& "C:\\Program Files\\Git\\cmd\\git.exe" commit',
    'git -C "'+root+'" commit','git --% commit -m "ok"','if ($ok) { git commit }','git `\ncommit',
    'if($true){git commit}', '$null = & git.exe commit',
    "git commit -m @'\n#123\n'@",'git commit -m @"\n#123\n"@',"git commit -m 'a''b'",'git commit -m "a""b`""']) {
    assert.equal(ps(command).permissionDecision,'deny',command);
  }
  for(const sep of [';','&&','||','|','\n']) assert.match(ps('git add . '+sep+' git commit').additionalContext,/索引/);
  for(const command of ['Write-Output git commit',"'git commit'",'# git commit','<# git commit #>',"Write-Output @'\ngit commit\n'@"]) {
    assert.deepEqual(ps(command),{},command);
  }
});

test('直接入口依索引判定產物漂移，工作檔中的規範不會啟用專案模式', async t=>{
  assert.ok(existsSync(entry),'應提供 commit-gate.mjs');
  const {root,git,gate}=setup(t);
  mkdirSync(join(root,'docs'));
  writeFileSync(join(root,'docs/coding-style.md'),'---\nextends: false\n---\n');
  assert.equal(gate('git commit -m ok').permissionDecision,undefined);
  git('add','docs/coding-style.md');
  const {loadConfig}=await import('../../../skills/coding-style/lib/config-loader.mjs');
  const {planSync}=await import('../../../skills/coding-style/lib/sync-config.mjs');
  const config=loadConfig({root,defaultFile:'unused',userFile:null});
  const [plan]=planSync({root,config,files:{paths:[],read:()=>null}});
  writeFileSync(join(root,'.editorconfig'),plan.expected);
  assert.equal(gate('git commit -m ok').permissionDecision,'deny');
  assert.equal(gate('SKIP_LINT_GATE=1 git commit -m ok').permissionDecision,undefined);
  assert.equal(gate('git commit -m "SKIP_LINT_GATE=1"').permissionDecision,'deny');
  git('add','.editorconfig');
  writeFileSync(join(root,'.editorconfig'),'stale\n');
  assert.equal(gate('git commit -m ok').permissionDecision,undefined);
});

/** 依測試規範建立且暫存所有同步產物。 @param {string} root @param {(...args:string[])=>void} git @param {string[]} [paths] */
async function project(root,git,paths=[]) {
  mkdirSync(join(root,'docs'),{recursive:true});
  writeFileSync(join(root,'docs/coding-style.md'),'---\nextends: true\n---\n');
  const {loadConfig}=await import('../../../skills/coding-style/lib/config-loader.mjs');
  const {planSync}=await import('../../../skills/coding-style/lib/sync-config.mjs');
  const defaultFile=fileURLToPath(new URL('../vendor/references/default-coding-style.md',import.meta.url));
  const config=loadConfig({root,defaultFile,userFile:null});
  const items=planSync({root,config,files:{paths,read:path=>existsSync(join(root,path))?readFileSync(join(root,path)):null}});
  for (const item of items) writeFileSync(join(root,item.path),item.expected);
  git('add','docs/coding-style.md',...items.map(p=>p.path),...paths);
}

test('主對話檢查暫存 C# 命名，子代理略過 C#，錯誤與警告分流',async t=>{
  const {root,git,gate}=setup(t);
  await project(root,git);
  const file=join(root,'Sample.cs');
  const bad=readFileSync(new URL('index/sample.cs.txt',fixtures));
  const good=readFileSync(new URL('worktree/sample.cs.txt',fixtures));
  writeFileSync(file,bad);
  git('add','Sample.cs');
  writeFileSync(file,good);
  assert.match(gate('git commit',{agent_type:'worker'}).additionalContext,/Sample\.cs/);
  assert.equal(gate('git commit',{agent_id:'worker'}).additionalContext,undefined);
  git('add','Sample.cs');
  writeFileSync(file,bad);
  assert.doesNotMatch(gate('git commit').additionalContext??'',/命名規則|命名應/);
});

test('Bash 指令位置、環境前綴與暫存集合判定',async()=>{
  const {parseCommit}=await import('../../../skills/coding-style/lib/commit-command.mjs');
  assert.deepEqual(parseCommit('env LANG=C SKIP_LINT_GATE=1 git.exe -C "a b" commit -m "a && b"'),{cwdParts:['a b'],skip:true,kind:'staged'});
  for(const command of ['echo "git commit"','git commit-tree HEAD','git commit-graph write','echo test']) assert.equal(parseCommit(command),null);
  for(const command of ['git commit -am test','git commit -- a.ts','git commit --include a.ts','git commit --interactive','git add . && git commit','GIT_INDEX_FILE=other git commit','git --git-dir=other commit','git -C "$dir" commit','git commit -m "$(echo hi)"']) assert.equal(parseCommit(command)?.kind,'unsupported',command);
  assert.equal(parseCommit('SKIP_LINT_GATE=1 echo hi && git commit')?.skip,false);
});

test('ESLint 讀取同一索引內相依型別，保留正式索引、快取與工作檔',async t=>{
  const {root,git,gate}=setup(t);
  const pkg=join(root,'node_modules/eslint');
  mkdirSync(pkg,{recursive:true});
  writeFileSync(join(pkg,'package.json'),'{"bin":"bin.cjs"}');
  writeFileSync(join(pkg,'bin.cjs'),readFileSync(new URL('index/typed-eslint-bin.txt',fixtures)));
  writeFileSync(join(root,'eslint.config.cjs'),'module.exports=[];\n');
  writeFileSync(join(root,'app.ts'),"import type { Flag } from './types';\nconst ready: Flag = true;\n");
  writeFileSync(join(root,'types.ts'),'export type Flag = boolean;\n');
  await project(root,git,['eslint.config.cjs','app.ts','types.ts']);
  const index=join(root,'.git/index'),before=readFileSync(index);
  writeFileSync(join(root,'types.ts'),'export type Flag = string;\n');
  writeFileSync(join(root,'.eslintcache'),'preserve');
  const result=gate('git commit');
  assert.equal(result.permissionDecision,'deny');
  assert.match(result.permissionDecisionReason,/fixture\/typed-naming/);
  assert.deepEqual(readFileSync(index),before);
  assert.equal(readFileSync(join(root,'.eslintcache'),'utf8'),'preserve');
  git('add','types.ts');
  writeFileSync(join(root,'types.ts'),'export type Flag = boolean;\n');
  assert.equal(gate('git commit').permissionDecision,undefined);
  assert.match(gate('git add . && git commit').additionalContext,/分開暫存/);
});

test('隔離工作區防止路徑越界，例外後回收快照',async()=>{
  const {withStagedWorkspace}=await import('../../../skills/coding-style/lib/staged-workspace.mjs');
  const options={neededTools:{eslint:[],dotnet:[]},root:tmpdir()};
  for (const path of ['../outside','/outside','.git/config']) {
    const staged={entries:new Map([[path,{mode:'100644',oid:'1'}]]),paths:[],read:()=>null,*readMany(){throw Error('不應讀取 blob');}};
    assert.throws(()=>withStagedWorkspace({...options,staged},()=>{}),/路徑/);
  }
  const staged={entries:new Map(),paths:[],read:()=>null,*readMany(){}};
  let temporary='';
  assert.throws(()=>withStagedWorkspace({...options,staged},root=>{temporary=root;throw Error('測試');}),/測試/);
  assert.ok(temporary);
  assert.equal(existsSync(temporary),false);
});

test('實際 SDK 在快照還原並辨識 IDE0007 診斷',async t=>{
  const {root,git}=setup(t);
  const env={...process.env,HOME:root,USERPROFILE:root,DOTNET_CLI_HOME:root,DOTNET_NOLOGO:'1',DOTNET_CLI_TELEMETRY_OPTOUT:'1',NUGET_PACKAGES:join(root,'packages'),CODING_STYLE_USER_FILE:join(root,'user.md'),CLAUDE_PLUGIN_DATA:join(root,'plugin')};
  const sdk=spawnSync('dotnet',['--list-sdks'],{env,encoding:'utf8'}).stdout?.match(/^(8\.0\.\d+) /m)?.[1];
  if(!sdk){t.skip('缺少 .NET 8 SDK');return;}
  writeFileSync(join(root,'global.json'),JSON.stringify({sdk:{version:sdk,rollForward:'latestPatch'}}));
  writeFileSync(join(root,'Sample.csproj'),'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(join(root,'NuGet.Config'),'<configuration><packageSources><clear /></packageSources></configuration>');
  writeFileSync(join(root,'.editorconfig'),'root = true\n\n[*.cs]\ncsharp_style_var_for_built_in_types = true:warning\ndotnet_diagnostic.IDE0007.severity = warning\n');
  writeFileSync(join(root,'Sample.cs'),'public class Sample { public int Count() { int total = 1; return total; } }\n');
  await project(root,git,['global.json','Sample.csproj','NuGet.Config','Sample.cs']);
  const {runCommitGate}=await import('../hooks/commit-gate.mjs');
  const {runTool}=await import('../vendor/core/runner.mjs');
  const result=await runCommitGate({hook_event_name:'PreToolUse',tool_name:'Bash',cwd:root,tool_input:{command:'git commit'}},{userFile:null,run:(exe,args,opts)=>runTool(exe,args,{...opts,env:{...env,...opts?.env}})});
  assert.match(result.stdout?.hookSpecificOutput.additionalContext??'',/IDE0007/,result.stderr.join('\n'));
  assert.equal(existsSync(join(root,'obj')),false);
});

test('缺 Git 放行，工具逾時詢問，已知漂移仍可拒絕',async t=>{
  const {root,git}=setup(t);
  const {runCommitGate}=await import('../hooks/commit-gate.mjs');
  const {runTool}=await import('../vendor/core/runner.mjs');
  const event={hook_event_name:'PreToolUse',tool_name:'Bash',cwd:root,tool_input:{command:'git commit'}};
  const missing={exitCode:null,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0),outcome:/** @type {const} */('missing')};
  const noGit=await runCommitGate(event,{run:()=>missing,userFile:null});
  assert.equal(noGit.stdout,undefined);
  assert.match(noGit.stderr.join('\n'),/缺少 Git/);
  writeFileSync(join(root,'Demo.csproj'),'<Project />');
  writeFileSync(join(root,'Sample.cs'),'public class Sample {}');
  await project(root,git,['Demo.csproj','Sample.cs']);
  let calls=0;
  /** 以逾時測試程序取代 SDK，其餘命令仍使用 Git。 @type {typeof runTool} */
  const run=(exe,args,opts)=>{
    if(exe!=='dotnet')return runTool(exe,args,opts);
    calls++;
    assert.equal(opts?.timeoutMs,120000);
    assert.equal(args.includes('--no-restore'),false);
    assert.notEqual(opts?.cwd,root);
    return {...missing,outcome:'timeout'};
  };
  const main=await runCommitGate({...event,agent_type:'worker'},{run,userFile:null});
  assert.equal(main.stdout?.hookSpecificOutput.permissionDecision,'ask');
  assert.match(main.stderr.join('\n'),/逾時/);
  assert.equal(calls,1);
  const oid=spawnSync('git',['rev-parse',':Sample.cs'],{cwd:root,encoding:'utf8'}).stdout.trim();
  /** 只有輕量檢查的單檔讀取逾時，快照批次讀取與 format 仍成功。 @type {typeof runTool} */
  const readTimeout=(exe,args,opts)=>{
    if(exe==='dotnet') return {...missing,outcome:'exited',exitCode:0};
    if(args.includes('--batch') && opts?.input?.toString().trim()===oid) return {...missing,outcome:'timeout'};
    return runTool(exe,args,opts);
  };
  const partial=await runCommitGate(event,{run:readTimeout,userFile:null});
  assert.equal(partial.stdout?.hookSpecificOutput.permissionDecision,'ask');
  assert.match(partial.stdout?.hookSpecificOutput.permissionDecisionReason??'',/未驗：Sample.cs/);
  const child=await runCommitGate({...event,agent_id:'worker'},{run,userFile:null});
  assert.equal(child.stdout,undefined);
  assert.equal(calls,1);
  writeFileSync(join(root,'.editorconfig'),'stale\n');
  git('add','.editorconfig');
  assert.equal((await runCommitGate(event,{run,userFile:null})).stdout?.hookSpecificOutput.permissionDecision,'deny');
});

test('已安裝型別感知 ESLint 時，用真實規則驗證相依檔的暫存版本',async t=>{
  const {root,git,gate}=setup(t);
  const installed=fileURLToPath(new URL('../../../node_modules/',import.meta.url));
  if(!['eslint','typescript','typescript-eslint'].every(name=>existsSync(join(installed,name,'package.json')))){
    t.skip('專案尚未安裝 ESLint、typescript 與 typescript-eslint');return;
  }
  const {symlinkSync}=await import('node:fs');
  symlinkSync(installed,join(root,'node_modules'),process.platform==='win32'?'junction':'dir');
  writeFileSync(join(root,'eslint.config.cjs'),"const ts=require('typescript-eslint'); module.exports=[{files:['**/*.ts'],languageOptions:{parser:ts.parser,parserOptions:{project:'./tsconfig.json',tsconfigRootDir:__dirname}},plugins:{'@typescript-eslint':ts.plugin},rules:{'@typescript-eslint/naming-convention':['error',{selector:'variable',types:['boolean'],format:['PascalCase'],prefix:['is']}]}}];");
  writeFileSync(join(root,'tsconfig.json'),'{"compilerOptions":{"strict":true},"include":["*.ts"]}');
  writeFileSync(join(root,'app.ts'),"import type { Flag } from './types';\nexport declare const ready: Flag;\n");
  writeFileSync(join(root,'types.ts'),'export type Flag = boolean;\n');
  await project(root,git,['tsconfig.json','eslint.config.cjs','app.ts','types.ts']);
  writeFileSync(join(root,'types.ts'),'export type Flag = string;\n');
  assert.match(gate('git commit').permissionDecisionReason,/@typescript-eslint\/naming-convention/);
  git('add','types.ts');
  assert.equal(gate('git commit').permissionDecision,undefined);
});


test('heredoc 內的 git commit 保持為文字',async()=>{
  const {parseCommit}=await import('../../../skills/coding-style/lib/commit-command.mjs');
  for(const cmd of ["cat <<'END'\ngit commit\nEND","cat <<-\"EOF\"\n\tgit commit\n\tEOF","cat <<A <<B\ngit commit\nA\ngit commit\nB"]){
    assert.equal(parseCommit(cmd),null);
    assert.ok(parseCommit(cmd+'\ngit commit -m real'));
  }
});

test('共享套件中的工作區連結與無關 gitlink 不妨礙獨立 .NET 檢查',async t=>{
  const {root,git}=setup(t);
  const {symlinkSync}=await import('node:fs');
  const pkg=join(root,'packages','rules');
  const mods=join(root,'node_modules');
  mkdirSync(pkg,{recursive:true});
  mkdirSync(join(mods,'@example'),{recursive:true});
  mkdirSync(join(mods,'eslint'),{recursive:true});
  writeFileSync(join(pkg,'index.js'),'module.exports="staged";');
  writeFileSync(join(mods,'eslint','package.json'),'{"bin":"bin.cjs"}');
  writeFileSync(join(mods,'eslint','bin.cjs'),'');
  symlinkSync(pkg,join(mods,'@example','rules'),process.platform==='win32'?'junction':'dir');
  writeFileSync(join(root,'eslint.config.cjs'),"module.exports=require('@example/rules');");
  writeFileSync(join(root,'Demo.csproj'),'<Project />');
  writeFileSync(join(root,'Demo.cs'),'public class Demo {}');
  await project(root,git,['Demo.csproj','Demo.cs','packages/rules/index.js','eslint.config.cjs']);
  writeFileSync(join(pkg,'index.js'),'module.exports="worktree";');
  const {runTool}=await import('../vendor/core/runner.mjs');
  const {runCommitGate}=await import('../hooks/commit-gate.mjs');
  const event={hook_event_name:'PreToolUse',tool_name:'Bash',cwd:root,tool_input:{command:'git commit'}};
  let dotnet=0,eslint=0;
  /** 觀察隔離快照中確實執行的工具。 @type {typeof runTool} */
  const run=(exe,args,opts)=>{
    if(exe==='git')return runTool(exe,args,opts);
    if(exe==='dotnet')dotnet++;
    else eslint++;
    return {outcome:'timeout',exitCode:null,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0)};
  };
  const first=await runCommitGate(event,{run,userFile:null});
  assert.equal(eslint,0,'工作區套件來源未投影，ESLint 應略過');
  assert.equal(dotnet,1);
  assert.match(first.stderr.join('\n'),/工作區套件/);
  git('update-index','--add','--cacheinfo','160000,'+'1'.repeat(40)+',unrelated/vendor');
  const second=await runCommitGate(event,{run,userFile:null});
  assert.equal(dotnet,2,'無關的子模組不會取消 .NET');
  assert.match(second.stderr.join('\n'),/子模組/);
  rmSync(join(mods,'@example','rules'));
  await runCommitGate(event,{run,userFile:null});
  assert.equal(eslint,1,'一般安裝的套件可供索引使用');
  assert.equal(dotnet,3);
});

test('索引省略項目只略過相依工具群組，保留獨立專案的結果',async t=>{
  const {root,git}=setup(t);
  const {readStaged}=await import('../../../skills/coding-style/lib/git.mjs');
  const {withStagedWorkspace}=await import('../../../skills/coding-style/lib/staged-workspace.mjs');
  const {lintEslint,lintDotnet}=await import('../../../skills/coding-style/lib/lint-tools.mjs');
  const installed=join(root,'node_modules/eslint');
  mkdirSync(installed,{recursive:true});
  writeFileSync(join(installed,'package.json'),'{"bin":"bin.cjs"}');
  writeFileSync(join(installed,'bin.cjs'),'');
  for(const name of ['a','b','c']) {
    mkdirSync(join(root,name));
    writeFileSync(join(root,name,'eslint.config.cjs'),name==='c'?"require('../a/lib/rules.js');":"module.exports=[];");
    writeFileSync(join(root,name,'app.ts'),"export const value=1;");
    writeFileSync(join(root,name,'Demo.csproj'),name==='c'?'<Import Project="../a/lib/rules.props"/>':'<Project />');
    writeFileSync(join(root,name,'Demo.cs'),'public class Demo {}');
    git('add',name);
  }
  git('update-index','--add','--cacheinfo','160000,'+'1'.repeat(40)+',a/lib');
  const eslint=['a/app.ts','b/app.ts','c/app.ts'],dotnet=['a/Demo.cs','b/Demo.cs','c/Demo.cs'];
  const staged=readStaged(root);
  withStagedWorkspace({root,staged,neededTools:{eslint,dotnet}},(workspace,availability)=>{
    const calls=[];
    /** 以已知診斷觀察仍可執行的工具群組。 @type {typeof import('../../../skills/coding-style/lib/runner.mjs').runTool} */
    const run=(exe,args,opts)=>{
      calls.push([exe==='dotnet'?'dotnet':'eslint',opts?.cwd?.split(/[\\/]/).pop()]);
      const report=exe==='dotnet'?'':JSON.stringify([{filePath:args.at(-1),messages:[{severity:2,ruleId:'fixture/independent'}]}]);
      return {outcome:'exited',exitCode:exe==='dotnet'?0:1,stdout:Buffer.from(report),stderr:Buffer.alloc(0)};
    };
    const options={root:workspace,run,omissions:availability.omissions};
    const lint=lintEslint({...options,files:eslint});
    lintDotnet({...options,files:dotnet});
    assert.deepEqual(calls,[['eslint','b'],['dotnet','b']]);
    assert.deepEqual(lint.diagnostics.map(d=>d.path),['b/app.ts']);
    assert.match(lint.notices.join('\n'),/a\/lib/);
  });
});


test('啟動專案限制兩支 hook 的移動目錄與巢狀 Git 專案',async t=>{
  const host=setup(t), other=setup(t);
  mkdirSync(join(host.root,'nested'));
  const nested=join(host.root,'nested');
  host.git('-C',nested,'init','-q');
  const {runPostEdit}=await import('../hooks/post-edit.mjs');
  const {runCommitGate}=await import('../hooks/commit-gate.mjs');
  const {runTool}=await import('../../../skills/coding-style/lib/runner.mjs');
  for(const target of [other.root,nested]){
    writeFileSync(join(target,'Demo.cs'),'public class demo {}');
    let calls=0;
    /** 記錄外部格式化器，Git 仍以真實 repo 判定。 @type {typeof runTool} */
    const run=(exe,args,opts)=>{
      if(exe==='git')return runTool(exe,args,opts);
      calls++;
      return {outcome:'missing',exitCode:null,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0)};
    };
    const edit=await runPostEdit({cwd:target,tool_name:'Edit',hook_event_name:'PostToolUse',tool_input:{file_path:'Demo.cs'}},{launchDir:host.root,run,userFile:null});
    assert.equal(calls,0);
    assert.match(edit.stderr.join(' '),/專案範圍/);
    const post=await runPostEdit({cwd:host.root,tool_name:'Edit',hook_event_name:'PostToolUse',tool_input:{file_path:join(target,'Demo.cs')}},{launchDir:host.root,run,userFile:null});
    assert.equal(calls,0);
    assert.ok(!post.stdout);
    const gate=await runCommitGate({cwd:host.root,tool_name:'Bash',hook_event_name:'PreToolUse',tool_input:{command:'git -C "'+target+'" commit'}},{launchDir:host.root,run,userFile:null});
    assert.match(gate.stderr.join(' '),/專案範圍/);
  }
  mkdirSync(join(host.root,'docs'));
  writeFileSync(join(host.root,'docs/coding-style.md'),'---\nextends: false\n---\n');
  host.git('add','docs/coding-style.md');
  host.git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');
  const linked=join(other.root,'registered');
  host.git('worktree','add','--detach',linked);
  const event={cwd:linked,tool_name:'Bash',hook_event_name:'PreToolUse',tool_input:{command:'git -C docs commit'}};
  const result=await runCommitGate(event,{launchDir:host.root,userFile:null});
  assert.equal(result.stdout?.hookSpecificOutput.permissionDecision,'deny');
});

test('大於三十二 MiB 的個別與合計索引內容仍可供外部檢查',async t=>{
  const {root,git}=setup(t);
  const {readStaged}=await import('../../../skills/coding-style/lib/git.mjs');
  const {withStagedWorkspace}=await import('../../../skills/coding-style/lib/staged-workspace.mjs');
  const {statSync}=await import('node:fs');
  for(const [name,mb] of [['a.dat',17],['b.dat',17],['large.dat',33]]) {
    writeFileSync(join(root,String(name)),Buffer.alloc(Number(mb)*1024*1024,Number(mb)));
  }
  git('add','*.dat');
  const staged=readStaged(root);
  withStagedWorkspace({root,staged,neededTools:{eslint:[],dotnet:[]}},workspace=>{
    for(const [name,mb] of [['a.dat',17],['b.dat',17],['large.dat',33]]) {
      assert.equal(statSync(join(workspace,String(name))).size,Number(mb)*1024*1024);
      assert.equal(readFileSync(join(workspace,String(name))).at(-1),mb);
    }
  });
});

test('hook 通知先清除控制文字，再依行數與長度限縮',async()=>{
  const {hookLines}=await import('../../../skills/coding-style/lib/reporter.mjs');
  const fake='x\n\u001b[31m\u202efake'+'a'.repeat(3000);
  const lines=hookLines(Array(120).fill(fake));
  assert.ok(lines.length<=24 && lines.every(line=>line.length<=512));
  assert.doesNotMatch(lines.join(''),/[\r\n\x1b\u202e]/);
});


test('兩支真實入口缺少主機啟動路徑時放行且略過自動操作',t=>{
  const {root}=setup(t);
  const post=fileURLToPath(new URL('../hooks/post-edit.mjs',import.meta.url));
  for(const hook of [entry,post]) {
    const proc=spawnSync(process.execPath,[hook],{cwd:root,encoding:'utf8',input:'{}'});
    assert.equal(proc.status,0);
    assert.equal(proc.stdout,'');
    assert.match(proc.stderr,/缺少啟動專案/);
  }
});

test('索引產物漂移中換行與方向控制字元均以單行文字顯示',async t=>{
  const {root,git,gate}=setup(t);
  await project(root,git);
  const oid=spawnSync('git',['rev-parse',':.editorconfig'],{cwd:root,encoding:'utf8'}).stdout.trim();
  git('-c','core.protectNTFS=false','update-index','--add','--cacheinfo','100644,'+oid+',first\n\u202esecond/eslint.config.cjs');
  const reason=gate('git commit').permissionDecisionReason;
  assert.match(reason,/first  second\/eslint.naming.generated.js/);
  assert.doesNotMatch(reason,/first\n|\u202e/);
});

test('主 checkout 以 git -C 提交另一已登記工作樹時檢查該工作樹的索引',async t=>{
  const host=setup(t), area=setup(t);
  await project(host.root,host.git);
  host.git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');
  const linked=join(area.root,'registered tree');
  host.git('worktree','add','--detach',linked);
  writeFileSync(join(linked,'.editorconfig'),'stale\n');
  host.git('-C',linked,'add','.editorconfig');
  assert.equal(host.gate('git commit').permissionDecision,undefined);
  const target=host.gate('git -C "'+linked+'" commit');
  assert.equal(target.permissionDecision,'deny');
  assert.match(target.permissionDecisionReason,/\.editorconfig/);
});

for (const tool_name of ['Bash','PowerShell']) {
  for (const scenario of ['多群組累計超時','restore 卡住','已有 error 後超時','快照超時']) {
    test(tool_name+' '+scenario,async t=>{
      const {root,git}=setup(t);
      const {runCommitGate}=await import('../hooks/commit-gate.mjs');
      const {runTool}=await import('../vendor/core/runner.mjs');
      const paths=[];
      for (const dir of ['a','b','c']) {
        mkdirSync(join(root,dir));
        writeFileSync(join(root,dir,'Demo.csproj'),'<Project />');
        writeFileSync(join(root,dir,'Demo.cs'),'public class Demo {}');
        paths.push(dir+'/Demo.csproj',dir+'/Demo.cs');
      }
      await project(root,git,paths);
      let elapsed=0;
      const calls=[];
      const error=scenario.includes('error');
      const restore=scenario.startsWith('restore');
      const snapshot=scenario.startsWith('快照');
      /** 模擬各組耗時，保留真實 Git 索引及快照。 @type {typeof runTool} */
      const run=(exe,args,opts)=>{
        if(exe==='git'){
          const result=runTool(exe,args,opts);
          if(snapshot && args.includes('--batch-check')) elapsed=151000;
          return result;
        }
        calls.push([args[0],opts?.timeoutMs]);
        const ok={outcome:/** @type {const} */('exited'),exitCode:0,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0)};
        if(calls.length===1){
          elapsed+=90000;
          if(error) writeFileSync(join(args.at(-1),'format-report.json'),JSON.stringify([{FilePath:'Demo.cs',FileChanges:[{DiagnosticId:'IDE1006',Severity:'Error'}]}]));
          return {...ok,exitCode:restore?4:error?2:0};
        }
        elapsed+=opts?.timeoutMs??0;
        return {...ok,outcome:'timeout',exitCode:null};
      };
      const result=await runCommitGate({hook_event_name:'PreToolUse',tool_name,cwd:root,tool_input:{command:'git commit'}},{run,userFile:null,now:()=>elapsed});
      const decision=result.stdout?.hookSpecificOutput;
      assert.equal(decision?.permissionDecision,error?'deny':'ask');
      const reason=decision?.permissionDecisionReason??'';
      assert.match(reason,/逾時/);
      assert.match(reason,/dotnet format style/);
      assert.match(reason,/b\/Demo.cs/);
      assert.match(reason,/c\/Demo.cs/);
      if(error) assert.match(reason,/IDE1006/);
      if(restore || snapshot) assert.match(reason,/a\/Demo.cs/);
      else if(!error) assert.doesNotMatch(reason,/a\/Demo.cs/);
      assert.deepEqual(calls,snapshot?[]:restore?[['format',120000],['restore',30000],['format',30000]]:[['format',120000],['format',60000]]);
      for(const dir of ['a','b','c']) for(const name of ['obj','bin']) assert.equal(existsSync(join(root,dir,name)),false);
    });
  }
}

test('ESLint 已確認錯誤，.NET 逾時仍拒絕，套件只從共用目錄備援讀取',async t=>{
  const {root,git}=setup(t);
  const {runCommitGate}=await import('../hooks/commit-gate.mjs');
  const {runTool}=await import('../vendor/core/runner.mjs');
  const pkg=join(root,'node_modules/eslint');
  mkdirSync(pkg,{recursive:true});
  writeFileSync(join(pkg,'package.json'),'{"bin":"bin.cjs"}');
  writeFileSync(join(pkg,'bin.cjs'),'');
  writeFileSync(join(root,'eslint.config.cjs'),'module.exports=[];');
  writeFileSync(join(root,'app.js'),'debugger;');
  writeFileSync(join(root,'Demo.csproj'),'<Project />');
  writeFileSync(join(root,'Demo.cs'),'public class Demo {}');
  await project(root,git,['Demo.csproj','Demo.cs','app.js','eslint.config.cjs']);
  const cache=mkdtempSync(join(realpathSync.native(tmpdir()),'gate-cache-'));
  const previous=process.env.NUGET_PACKAGES;
  t.after(()=>{
    if(previous===undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES=previous;
    rmSync(cache,{recursive:true,force:true});
  });
  process.env.NUGET_PACKAGES=cache;
  let sdk,elapsed=0;
  /** 以 ESLint 報告及 SDK 逾時驗證跨工具決策。 @type {typeof runTool} */
  const run=(exe,args,opts)=>{
    if(exe==='git') return runTool(exe,args,opts);
    if(exe==='dotnet'){
      sdk=opts;
      return {outcome:'timeout',exitCode:null,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0)};
    }
    elapsed+=30000;
    const report=args.slice(args.indexOf('--')+1).map(filePath=>({filePath,messages:filePath.endsWith('app.js')?[{severity:2,ruleId:'no-debugger'}]:[]}));
    return {outcome:'exited',exitCode:1,stdout:Buffer.from(JSON.stringify(report)),stderr:Buffer.alloc(0)};
  };
  const result=await runCommitGate({hook_event_name:'PreToolUse',tool_name:'Bash',cwd:root,tool_input:{command:'git commit'}},{run,userFile:null,now:()=>elapsed});
  const decision=result.stdout?.hookSpecificOutput;
  assert.equal(decision?.permissionDecision,'deny');
  assert.match(decision.permissionDecisionReason,/no-debugger/);
  assert.match(decision.permissionDecisionReason,/未驗：Demo.cs/);
  assert.doesNotMatch(decision.permissionDecisionReason,/未驗：app.js/);
  assert.equal(sdk.env.NUGET_FALLBACK_PACKAGES.split(';').at(-1),cache);
  assert.equal(sdk.env.NUGET_PACKAGES,join(sdk.env.DOTNET_CLI_HOME,'packages'));
  assert.notEqual(sdk.env.NUGET_PACKAGES,cache);
  assert.equal(existsSync(sdk.cwd),false);
});

for(const tool_name of ['Bash','PowerShell']){
  test(tool_name+' 暫存方案逾時詢問，退回逐專案仍共用期限且已知錯誤優先',async t=>{
    const {root,git}=setup(t);
    const {runCommitGate}=await import('../hooks/commit-gate.mjs');
    const {runTool}=await import('../vendor/core/runner.mjs');
    const paths=[];
    for(const dir of ['a','b']){
      mkdirSync(join(root,dir));
      writeFileSync(join(root,dir,'App.csproj'),'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
      writeFileSync(join(root,dir,'App.cs'),'public class App {}');
      paths.push(dir+'/App.csproj',dir+'/App.cs');
    }
    await project(root,git,paths);
    for(const fallback of [false,true]){
      const calls=[];
      let elapsed=0;
      /** 只模擬 SDK 回應及耗時，其餘沿用實際快照。 @type {typeof runTool} */
      const run=(exe,args,opts)=>{
        if(exe==='git')return runTool(exe,args,opts);
        calls.push([args[2].endsWith('.sln'),opts?.timeoutMs]);
        const ok={outcome:/** @type {const} */('exited'),exitCode:0,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0)};
        if(fallback && calls.length===1){elapsed+=80000;return {...ok,exitCode:1};}
        if(fallback && calls.length===2){
          elapsed+=60000;
          writeFileSync(join(args.at(-1),'format-report.json'),JSON.stringify([{FilePath:'App.cs',FileChanges:[{DiagnosticId:'IDE0007',Severity:'Error'}]}]));
          return {...ok,exitCode:2};
        }
        elapsed+=opts?.timeoutMs??0;
        return {...ok,outcome:'timeout',exitCode:null};
      };
      const result=await runCommitGate({hook_event_name:'PreToolUse',tool_name,cwd:root,tool_input:{command:'git commit'}},{userFile:null,now:()=>elapsed,run});
      const decision=result.stdout?.hookSpecificOutput;
      assert.deepEqual(calls,fallback?[[true,120000],[false,70000],[false,10000]]:[[true,120000]]);
      assert.equal(decision?.permissionDecision,fallback?'deny':'ask');
      assert.match(decision?.permissionDecisionReason??'',/未驗：b\/App.cs/);
      if(fallback) assert.match(decision?.permissionDecisionReason??'',/IDE0007/);
      else assert.match(decision?.permissionDecisionReason??'',/未驗：a\/App.cs/);
    }
  });
}
