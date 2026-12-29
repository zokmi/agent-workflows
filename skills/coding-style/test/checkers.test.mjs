// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectDeclarations, checkNaming } from '../lib/light-checker.mjs';
import { formatFile } from '../lib/formatter.mjs';
import { lintEslint, lintDotnet } from '../lib/lint-tools.mjs';
import { summarize } from '../lib/reporter.mjs';
import { loadConfig } from '../lib/config-loader.mjs';
import { runTool } from '../lib/runner.mjs';

/** 建立隔離目錄並在測試後清除。 @param {import('node:test').TestContext} t */
function sandbox(t) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'style tools '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
/** 寫入測試資料與所需目錄。 @param {string} root @param {string} path @param {string} data */
function put(root, path, data) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  return file;
}
/** 建立外部工具回應。 @param {number} exitCode @param {string} [output] */
function exited(exitCode, output = '') {
  return { outcome: /** @type {const} */ ('exited'), exitCode, stdout: Buffer.from(output), stderr: Buffer.alloc(0) };
}
for (const [folder, path, expected] of /** @type {const} */ ([
  ['csharp', 'sample.cs', ['contract','WrongField','Load','BadParam','BadLocal']],
  ['typescript', 'sample.ts', ['MaxCount','READY','Load','BadParam','BadLocal','badType']],
])) {
  test(folder + ' 命名、來源與變更行', t => {
    const root = sandbox(t);
    const text = readFileSync(new URL('./fixtures/' + folder + '/' + path + (folder === 'typescript' ? '.txt' : ''), import.meta.url),'utf8');
    const config = loadConfig({root, defaultFile:fileURLToPath(new URL('../references/default-coding-style.md',import.meta.url))});
    const declarations = inspectDeclarations({path,text});
    const diagnostics = checkNaming({path,text,config});
    assert.deepEqual(diagnostics.map(d => declarations.find(v => v.line === d.line && v.column === d.column)?.name), expected);
    assert.ok(diagnostics.every(d => d.source.layer === 'default' && d.severity === 'warning'));
    assert.deepEqual(checkNaming({path,text,config,lines:new Set([3])}), diagnostics.filter(d => d.line === 3));
    assert.deepEqual(checkNaming({path:'dist/'+path,text,config}), []);
  });
}

test('排版參數與缺工具', t => {
  const root = sandbox(t);
  const file = put(root, 'space name/entry.ts','');
  assert.equal(formatFile({file,root}), null);
  put(root, 'node_modules/prettier/package.json', JSON.stringify({bin:'bin/main.cjs'}));
  const bin = put(root,'node_modules/prettier/bin/main.cjs','');
  formatFile({file,root,run(cmd,args,options) {
    assert.equal(cmd,process.execPath); assert.equal(args[0],bin); assert.ok(args.includes(file));
    assert.equal(options?.timeoutMs,30000); return exited(0);
  }});
  formatFile({file:put(root,'space name/Foo.cs',''),root,run(cmd,args,options){
    assert.equal(cmd,'dotnet'); assert.deepEqual(args,['format','whitespace',dirname(file),'--folder','--include','Foo.cs']);
    assert.equal(options?.timeoutMs,120000); return exited(0);
  }});
});

test('ESLint 混合嚴重度、摘要與無法判讀的輸出', t => {
  const root = sandbox(t);
  const file = put(root,'site space/a.html','');
  const files = [file];
  assert.ok(lintEslint({root,files}).notices.length);
  put(root,'eslint.config.mjs',''); put(root,'node_modules/eslint/package.json','{"bin":{"eslint":"bin/eslint.js"}}');
  const bin = put(root,'node_modules/eslint/bin/eslint.js','');
  const result = lintEslint({root,files,cacheLocation:join(root,'.cache'),run(cmd,args,options){
    assert.equal(cmd,process.execPath); assert.equal(args[0],bin); assert.ok(args.includes('--cache-location'));
    assert.equal(options?.timeoutMs,30000);
    return exited(1,JSON.stringify([{filePath:file,messages:[1,2].map(severity=>({severity,line:1,column:3,ruleId:'example',message:'示例'}))}]));
  }});
  assert.deepEqual(result.diagnostics.map(d=>d.severity), ['warning','error']);
  assert.deepEqual(result.files,['site space/a.html']);
  assert.ok(summarize(result,1).includes('example'));
  assert.ok(lintEslint({root,files,run:()=>exited(1,'sensitive text')}).notices.length);
  assert.ok(!summarize(lintEslint({root,files,run:()=>exited(1,'sensitive text')})).includes('sensitive text'));
});

test('dotnet 報告相對路徑、重複項與格式錯誤', t => {
  const root = sandbox(t);
  const files = [put(root,'src/Foo.cs','')];
  put(root,'src/Project.csproj','');
  const result = lintDotnet({root,files,run(cmd,args,options){
    assert.equal(options?.timeoutMs,120000); assert.equal(cmd,'dotnet');
    const dir = args[args.indexOf('--report')+1];
    const change = {LineNumber:2,CharNumber:3,DiagnosticId:'IDE1006',FormatDescription:'warning IDE1006: sample'};
    put(dir,'format-report.json',JSON.stringify([{FilePath:'Foo.cs',FileChanges:[change,change]}]));
    return exited(2);
  }});
  assert.equal(result.diagnostics.length,1);
  assert.deepEqual(result.files,['src/Foo.cs']);
  assert.equal(result.diagnostics[0].path,'src/Foo.cs');
  assert.equal(result.diagnostics[0].severity,'warning');
  assert.ok(lintDotnet({root,files,run:()=>exited(2)}).notices.length);
});
test('以實際檔案路徑回報的工具診斷保留工作根相對路徑', t => {
  const physical = sandbox(t);
  const root = join(sandbox(t), 'project-alias');
  symlinkSync(physical, root, 'junction');
  const cs = put(physical, 'src/Foo.cs', '');
  const ts = put(physical, 'src/foo.ts', '');
  const outside = put(sandbox(t), 'Foo.cs', '');
  put(physical, 'src/Project.csproj', '');
  put(physical, 'eslint.config.mjs', '');
  put(physical, 'node_modules/eslint/package.json', '{"bin":"bin.cjs"}');
  put(physical, 'node_modules/eslint/bin.cjs', '');
  const dotnet = lintDotnet({ root, files: ['src/Foo.cs'], run(_exe, args, options) {
    assert.equal(options?.cwd, realpathSync.native(join(physical, 'src')));
    assert.equal(args[2], realpathSync.native(join(physical, 'src', 'Project.csproj')));
    const report = args[args.indexOf('--report') + 1];
    const change = { LineNumber: 2, CharNumber: 3, DiagnosticId: 'IDE1006' };
    put(report, 'format-report.json', JSON.stringify([cs, outside].map(path => ({
      FilePath: realpathSync.native(path), FileChanges: [change],
    }))));
    return exited(2);
  } });
  assert.deepEqual(dotnet.notices, []);
  assert.deepEqual(dotnet.diagnostics.map(d => d.path), ['src/Foo.cs']);
  const eslint = lintEslint({ root, files: ['src/foo.ts'], run: () => exited(1, JSON.stringify([{
    filePath: realpathSync.native(ts), messages: [{ severity: 2, ruleId: 'example' }],
  }])) });
  assert.deepEqual(eslint.notices, []);
  assert.deepEqual(eslint.diagnostics.map(d => d.path), ['src/foo.ts']);
});

test('跨行大括號與可確定的區域函式', () => {
  const source = ['class Service','{','  private string _cache;', '  public async Task LoadAsync()', '  {',
    '    async Task Read()','    {','      var item = 2;', '    }','    return;', '  }','}'].join('\n');
  const declarations = inspectDeclarations({path:'Service.cs',text:source});
  assert.deepEqual(declarations.map(d=>[d.name,d.kind]), [
    ['Service','class'],['_cache','field'],['LoadAsync','method'],['Read','local_function'],['item','local']]);
});

test('SDK 可用時驗證實際 IDE1006 報告', { timeout:180000 }, t=>{
  const root = realpathSync.native(sandbox(t));
  const env = {HOME:root,USERPROFILE:root,CODING_STYLE_USER_FILE:join(root,'user.md'),CLAUDE_PLUGIN_DATA:join(root,'plugin'),
    DOTNET_CLI_HOME:root,DOTNET_NOLOGO:'1',DOTNET_CLI_TELEMETRY_OPTOUT:'1',NUGET_PACKAGES:join(root,'packages')};
  const run = /** @type {typeof runTool} */ ((cmd,args,options)=>runTool(cmd,args,{...options,env}));
  const sdk = run('dotnet',['--list-sdks'],{cwd:root,timeoutMs:30000});
  if (sdk.exitCode!==0 || !/^8\./m.test(sdk.stdout.toString())) return t.skip('環境未安裝 .NET 8 SDK');
  const version = /^8\.[\d.]+/m.exec(sdk.stdout.toString())?.[0];
  put(root,'global.json',JSON.stringify({sdk:{version}}));
  put(root,'NuGet.Config','<configuration><packageSources><clear /></packageSources></configuration>');
  put(root,'Fixture.csproj','<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
  const file = put(root,'Fixture.cs','public class Fixture { private int BadField; }');
  put(root,'.editorconfig',['root = true','','[*.cs]','dotnet_diagnostic.IDE1006.severity = warning',
    'dotnet_naming_rule.fields.symbols = fields','dotnet_naming_rule.fields.style = prefix','dotnet_naming_rule.fields.severity = warning',
    'dotnet_naming_symbols.fields.applicable_kinds = field','dotnet_naming_symbols.fields.applicable_accessibilities = private',
    'dotnet_naming_style.prefix.required_prefix = _','dotnet_naming_style.prefix.capitalization = camel_case'].join('\n'));
  assert.equal(run('dotnet',['restore','Fixture.csproj','--configfile','NuGet.Config'],{cwd:root,timeoutMs:30000}).exitCode,0);
  let observation = '';
  const result = lintDotnet({root,files:[file],run(cmd,args,options) {
    const response = run(cmd,args,options);
    const report = join(args[args.indexOf('--report') + 1], 'format-report.json');
    const output = existsSync(report) ? readFileSync(report, 'utf8').slice(0, 2000) : '無報告';
    observation = ['SDK ' + version, response.outcome + ' ' + response.exitCode, output,
      response.stderr.toString().slice(0, 1200)].join('\n');
    return response;
  }});
  assert.ok(result.diagnostics.some(d=>d.rule==='IDE1006' && d.path==='Fixture.cs'),
    [...result.notices, observation].join('\n'));
});
test('共用套件 junction 的快取仍位於 worktree', t => {
  const root = sandbox(t), installed = sandbox(t);
  put(installed,'eslint/package.json','{"bin":"bin/main.cjs"}');
  put(installed,'eslint/bin/main.cjs','');
  try { symlinkSync(installed,join(root,'node_modules'),process.platform==='win32'?'junction':'dir'); }
  catch (error) {
    if (process.platform==='win32' && error instanceof Error && 'code' in error && error.code==='EPERM') return t.skip('Windows 測試環境未授予 junction 權限');
    throw error;
  }
  put(root,'eslint.config.cjs','');
  const file = put(root,'app.ts','');
  const cache = join(root,'.eslintcache');
  const result = lintEslint({root,files:[file],cacheLocation:cache,run(_cmd,args){
    assert.equal(args[args.indexOf('--cache-location')+1],cache);
    return exited(0,JSON.stringify([{filePath:file,messages:[]}]));
  }});
  assert.deepEqual(result.files,['app.ts']);
});
test('有 ESLint flat config 版本時實測錯誤', t => {
  const root = sandbox(t);
  let manifest;
  try { manifest = createRequire(import.meta.url).resolve('eslint/package.json'); }
  catch { return t.skip('測試環境未安裝可解析的 ESLint 套件'); }
  if (Number(JSON.parse(readFileSync(manifest,'utf8')).version.split('.')[0]) < 9) return t.skip('此 ESLint 版本未預設使用 flat config');
  symlinkSync(dirname(dirname(manifest)),join(root,'node_modules'),process.platform==='win32'?'junction':'dir');
  put(root,'eslint.config.cjs',"module.exports=[{rules:{'no-debugger':'error'}}]");
  const file = put(root,'app.js','debugger;');
  const env = { HOME:root,USERPROFILE:root,CODING_STYLE_USER_FILE:join(root,'user.md'),CLAUDE_PLUGIN_DATA:join(root,'plugin') };
  const result = lintEslint({root,files:[file],run:(cmd,args,options)=>runTool(cmd,args,{...options,env})});
  assert.ok(result.diagnostics.some(d=>d.rule==='no-debugger' && d.severity==='error'));
});
test('固定各工具的專案設定與還原選項', t=>{
  const root=sandbox(t);
  put(root,'node_modules/eslint/package.json','{"bin":"cli.js"}');
  put(root,'node_modules/eslint/cli.js','');
  const left=put(root,'left/a.ts',''), right=put(root,'right/b.ts','');
  const configs=[put(root,'left/eslint.config.mjs',''), put(root,'right/eslint.config.cjs','')];
  const selected=[];
  lintEslint({root,files:[left,right],run(_exe,args){selected.push(args[args.indexOf('--config')+1]);return exited(0,'[]');}});
  assert.deepEqual(selected,configs);
});
test('Prettier 固定 config 或停用父層搜尋',t=>{
  const root=sandbox(t), file=put(root,'lib/code.ts','');
  put(root,'node_modules/prettier/package.json','{"bin":"cli.js"}');
  put(root,'node_modules/prettier/cli.js','');
  const collect=()=>{let flags=[];formatFile({root,file,run(_exe,args){flags=args;return exited(0);}});return flags;};
  put(root,'.editorconfig','root = true\n[*]\nindent_size = 4');
  let neutral = '';
  formatFile({root,file,run(_exe,args){
    assert.ok(!args.includes('--no-config'));
    neutral=args[args.indexOf('--config')+1];
    assert.deepEqual(JSON.parse(readFileSync(neutral,'utf8')), {});
    return exited(0);
  }});
  assert.ok(neutral && existsSync(neutral));
  const fallback = collect();
  assert.equal(fallback[fallback.indexOf('--config') + 1], neutral);
  const yaml=put(root,'package.yaml','name: test\nprettier:\n  semi: true\n');
  const yamlArgs=collect();
  assert.equal(yamlArgs[yamlArgs.indexOf('--config')+1],yaml);
  const pkg=put(root,'package.json','{"prettier":{"semi":true}}');
  let args=collect();assert.equal(args[args.indexOf('--config')+1],pkg);
  const local=put(root,'lib/.prettierrc.json','{}');
  args=collect();assert.equal(args[args.indexOf('--config')+1],local);
  assert.ok(!args.includes('--no-editorconfig'));
});
test('dotnet 只在明確指定時還原',t=>{
  const root=sandbox(t),file=put(root,'Foo.cs','');
  put(root,'Foo.csproj','');
  for(const allowRestore of [undefined,true]){
    let restored;
    lintDotnet({root,files:[file],allowRestore,run(_exe,args){restored=!args.includes('--no-restore');return exited(0);}});
    assert.equal(restored,allowRestore===true);
  }
});
test('可確定的欄位、事件、屬性註解及 TS 類別方法診斷',t=>{
  const config=loadConfig({root:sandbox(t),defaultFile:fileURLToPath(new URL('../references/default-coding-style.md',import.meta.url))});
  for(const [path,text,names] of [
    ['A.cs','class Good { int Bad; [Obsolete] public async Task Load() {} public event Action badEvent; }',['Bad','Load','badEvent']],
    ['A.ts','class Good { public BadMethod(BadArg: number): void { helper(BadArg); } }',['BadMethod','BadArg']]
  ]){
    const decls=inspectDeclarations({path,text});
    assert.deepEqual(checkNaming({path,text,config}).map(d=>decls.find(x=>x.column===d.column)?.name),names);
  }
});
test('結束碼 4 僅限隔離快照分開還原並重驗一次，保留首次失敗和新報告',t=>{
  const root=sandbox(t),file=put(root,'Foo.cs','');
  put(root,'Foo.csproj','');
  for(const [allowRestore,code,restore,final,count] of [
    [false,4,0,0,1],[true,1,0,0,1],[true,4,1,0,2],[true,4,0,4,3],[true,4,0,2,3]
  ]){
    const calls=[];
    const result=lintDotnet({root,files:[file],allowRestore:Boolean(allowRestore),run(_exe,args){
      calls.push(args);
      if(args[0]==='restore')return exited(Number(restore),'PRIVATE');
      const dir=args[args.indexOf('--report')+1];
      const rule=calls.length===1?'STALE':'IDE0007';
      put(dir,'format-report.json',JSON.stringify([{FilePath:'Foo.cs',FileChanges:[{DiagnosticId:rule}]}]));
      return exited(Number(calls.length===1?code:final),'PRIVATE');
    }});
    assert.equal(calls.length,count);
    if(count>1)assert.deepEqual(calls[1].slice(0,1),['restore']);
    if(count===3)assert.ok(calls[2].includes('--no-restore'));
    assert.match(result.notices.join(),new RegExp('結束碼 '+code));
    assert.doesNotMatch(result.notices.join(),/PRIVATE/);
    assert.deepEqual(result.diagnostics.map(d=>d.rule),final===2?['IDE0007']:[]);
    assert.equal(result.files.length,final===2?1:0);
  }
});

/** 建立同名的 SDK 專案，測試快照內的方案合併與路徑對應。 */
function solutionFixture(t) {
  const root=sandbox(t);
  const files=['a','b','c'].map(dir=>{
    put(root,dir+'/App.csproj','<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
    return put(root,dir+'/App.cs','public class App {}');
  });
  const trace=files.map(f=>join(dirname(f),'obj','Debug','net8.0','App.GeneratedMSBuildEditorConfig.editorconfig')).join('\n');
  return {root,files,trace,allowRestore:true,combineProjects:true};
}

test('暫存方案只納入受測專案且同名檔案保留各自的診斷',t=>{
  const options=solutionFixture(t);
  const original=put(options.root,'Existing.sln','unrelated');
  put(options.root,'other/Other.csproj','<Project/>');
  const calls=[];
  const result=lintDotnet({...options,run(exe,args,opts){
    const entry=args[2];
    calls.push({entry,body:readFileSync(entry,'utf8'),args,opts});
    const data=['a','b'].map((d,i)=>({FilePath:join(d,'App.cs'),FileChanges:[{DiagnosticId:'IDE0007',LineNumber:1,CharNumber:41,FormatDescription:(i?'error':'warning')+' IDE0007'}]}));
    put(args.at(-1),'format-report.json',JSON.stringify(data));
    return exited(2,options.trace);
  }});
  assert.equal(calls.length,1);
  const [{entry,body,args,opts}]=calls;
  assert.match(entry,/\.sln$/);
  assert.notEqual(entry,original);
  assert.equal(existsSync(entry),false);
  assert.equal(readFileSync(original,'utf8'),'unrelated');
  assert.doesNotMatch(body,/Other.csproj/);
  for(const dir of ['a','b','c']){
    assert.ok(body.includes(dir+'\\App.csproj'));
    assert.ok(args.includes(join(dir,'App.cs')));
  }
  assert.equal(opts.timeoutMs,120000);
  assert.equal(opts.env.MSBUILDDISABLENODEREUSE,'1');
  assert.deepEqual(result.files,['a/App.cs','b/App.cs','c/App.cs']);
  assert.deepEqual(result.diagnostics.map(d=>[d.path,d.severity,d.line,d.column]),[['a/App.cs','warning',1,41],['b/App.cs','error',1,41]]);
});

test('暫存方案還原失敗、漏載或報告不完整時逐專案重驗',t=>{
  const options=solutionFixture(t);
  for(const mode of ['restore','missing','report','partial']){
    const calls=[];
    const result=lintDotnet({...options,run(exe,args){
      const file=args[2];
      calls.push(file);
      if(file.endsWith('.sln')){
        if(mode==='restore')return exited(4);
        if(mode==='partial'){
          put(args.at(-1),'format-report.json',JSON.stringify([{FilePath:'a/App.cs',FileChanges:[{DiagnosticId:'IDE0007',Severity:'Warning'}]}]));
          return exited(2);
        }
        if(mode==='report')put(args.at(-1),'format-report.json','{');
        return exited(0,mode==='missing'?'':options.trace);
      }
      if(calls.length===2){
        put(args.at(-1),'format-report.json',JSON.stringify([{FilePath:'App.cs',FileChanges:[{DiagnosticId:'IDE0007',Severity:'Error'}]}]));
        return exited(2);
      }
      return exited(0);
    }});
    assert.equal(calls.length,4,mode);
    assert.equal(existsSync(calls[0]),false);
    assert.equal(result.diagnostics.length,1);
    assert.equal(result.diagnostics[0].severity,'error');
    assert.equal(result.files.length,3);
  }
});

test('非快照、單專案、分層設定或自訂 MSBuild 仍走原檢查',t=>{
  for(const mode of ['cli','one','sdk','nuget','props','solution','reference','nested','reverse']){
    const options=solutionFixture(t);
    if(mode==='cli')options.allowRestore=false;
    if(mode==='one')options.files.length=1;
    if(mode==='nested'||mode==='reverse'){
      put(options.root,'Parent.csproj',readFileSync(join(options.root,'a/App.csproj'),'utf8'));
      options.files.push(put(options.root,'Parent.cs','public class Parent {}'));
      if(mode==='reverse')options.files.reverse();
    }
    if(mode==='sdk')put(options.root,'b/global.json','{}');
    if(mode==='nuget')put(options.root,'a/NuGet.Config','<configuration/>');
    if(mode==='props')put(options.root,'Directory.Build.props','<Project/>');
    if(['solution','reference'].includes(mode))put(options.root,'a/App.csproj',readFileSync(join(options.root,'a/App.csproj'),'utf8').replace('</Project>',(mode==='solution'?'<PropertyGroup><Path>$(SolutionDir)</Path></PropertyGroup>':'<ItemGroup><ProjectReference Include="../b/App.csproj"/></ItemGroup>')+'</Project>'));
    const calls=[];
    lintDotnet({...options,run(exe,args){calls.push(args[2]);return exited(0);}});
    assert.equal(calls.length,options.files.length,mode);
    assert.ok(calls.every(entry=>entry.endsWith('.csproj')),mode);
  }
});

test('實際 SDK 的暫存方案只檢查指定檔案，保留跨專案 warning 與 error',t=>{
  const options=solutionFixture(t);
  const {root}=options;
  const sdk=runTool('dotnet',['--list-sdks']).stdout.toString().match(/^(8\.0\.\d+) /m)?.[1];
  if(!sdk){t.skip('缺少 .NET 8 SDK');return;}
  put(root,'global.json',JSON.stringify({sdk:{version:sdk,rollForward:'latestPatch'}}));
  put(root,'NuGet.Config','<configuration><packageSources><clear /></packageSources></configuration>');
  for(const dir of ['a','b','c']){
    const severity=dir==='a'?'warning':'error';
    put(root,dir+'/.editorconfig','root = true\n[*.cs]\ncsharp_style_var_for_built_in_types = true:'+severity+'\ndotnet_diagnostic.IDE0007.severity = '+severity+'\n');
    const source='public class App { public int Count() { int total = 1; return total; } }\n';
    if(dir!=='c')put(root,dir+'/App.cs',source);
    put(root,dir+'/Other.cs',source.replace('class App','class Other'));
  }
  const calls=[];
  const result=lintDotnet({...options,run(exe,args,opts){
    calls.push(args[2]);
    return runTool(exe,args,{...opts,env:{...opts?.env,DOTNET_CLI_HOME:root,NUGET_PACKAGES:join(root,'packages'),NUGET_HTTP_CACHE_PATH:join(root,'http'),DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_NOLOGO:'1'}});
  }});
  assert.deepEqual(result.notices,[]);
  assert.equal(calls.length,1);
  assert.match(calls[0],/\.sln$/);
  assert.equal(existsSync(calls[0]),false);
  assert.deepEqual(result.diagnostics.map(d=>[d.path,d.rule,d.severity]).sort(),[['a/App.cs','IDE0007','warning'],['b/App.cs','IDE0007','error']]);
});

test('套件帶入自訂建置資產或無法查證資產時必須逐專案重驗',t=>{
  for(const kind of ['build','buildTransitive','unknown','lib']){
    const options=solutionFixture(t);
    const entry=join(options.root,'b/App.csproj');
    writeFileSync(entry,readFileSync(entry,'utf8').replace('</Project>','<ItemGroup><PackageReference Include="Example" Version="1.0.0"/></ItemGroup></Project>'));
    const calls=[];
    const result=lintDotnet({...options,run(exe,args){
      calls.push(args[2]);
      if(args[2].endsWith('.sln')){
        if(kind!=='unknown'){
          const files=[kind==='lib'?'lib/net8.0/Example.dll':kind+'/Example.targets'];
          put(options.root,'b/obj/project.assets.json',JSON.stringify({libraries:{'Example/1.0.0':{type:'package',files}}}));
        }
        return exited(0,options.trace);
      }
      return exited(0);
    }});
    assert.equal(calls.length,kind==='lib'?1:4,kind);
    assert.equal(result.files.length,3);
  }
});
