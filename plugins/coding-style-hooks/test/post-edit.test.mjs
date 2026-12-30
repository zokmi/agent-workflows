// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { realpathSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const hook = new URL('../hooks/post-edit.mjs', import.meta.url);
const config = new URL('../vendor/references/default-coding-style.md', import.meta.url);

/** 建立本次測試專用的工作目錄與子程序環境。 @param {import('node:test').TestContext} t */
function setup(t) {
  const area = mkdtempSync(join(realpathSync.native(tmpdir()), 'style post '));
  t.after(() => rmSync(area, {recursive: true, force: true}));
  const root = join(area, 'repo');
  mkdirSync(root);
  const userFile = join(area, 'user.md');
  const env = {
    ...process.env, HOME: area, USERPROFILE: area, CODING_STYLE_USER_FILE: userFile,
    CLAUDE_PLUGIN_DATA: area, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(area, '.gitconfig'),
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
  return {area, root, env, options: { defaultFile: fileURLToPath(config), userFile }};
}

/** 執行暫存倉庫的 Git 指令。 @param {ReturnType<typeof setup>} fixture @param {...string} args */
function git({root, env}, ...args) {
  const response = spawnSync('git', args, {cwd: root, env, encoding: 'utf8', shell: false});
  assert.equal(response.status, 0, response.stderr);
}

/** 建立一個工作檔，必要時建立上層目錄。 @param {string} root @param {string} path @param {string|Buffer} content */
function put(root, path, content) {
  const file = join(root, path);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, content);
  return file;
}

/** 以資料檔物化可重複執行的前端工具。 @param {string} root */
function installTools(root) {
  for (const tool of ['prettier', 'eslint']) {
    put(root, 'node_modules/' + tool + '/package.json', '{"bin":"bin.cjs"}');
    put(root, 'node_modules/' + tool + '/bin.cjs', readFileSync(new URL('./fixtures/frontend/' + tool + '-bin.txt', import.meta.url)));
  }
  put(root, 'eslint.config.mjs', 'export default [];');
}

/** 組出和實際事件相同的欄位。 @param {string} cwd @param {string} path */
function event(cwd, path) {
  return {cwd, hook_event_name:'PostToolUse', tool_name:'Edit', tool_input:{file_path: path}};
}

/** 在暫存目錄啟動真正的 hook 入口。 @param {ReturnType<typeof setup>} fixture @param {string} input */
function execute({root, env}, input) {
  return spawnSync(process.execPath, [fileURLToPath(hook),root], {
    cwd: root, env, input, timeout:20_000, encoding:'utf8', shell:false,
  });
}

test('壞 JSON、非目標事件及建置目錄從 stdin 無輸出放行', t => {
  const fixture = setup(t);
  const generated = put(fixture.root, 'dist/a.ts', '');
  for (const input of ['{', '{}', JSON.stringify({...event(fixture.root, 'a.ts'), tool_name:'Read'}), JSON.stringify(event(fixture.root, generated))]) {
    const result = execute(fixture, input);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  }
});

test('獨立入口在專案 ESLint 回傳前二十筆 additionalContext 並使用工作根快取', t => {
  const fixture = setup(t);
  git(fixture, 'init');
  put(fixture.root, 'docs/coding-style.md', '---\n{}\n---\n'.replace('{}\n', 'extends: true\n'));
  installTools(fixture.root);
  const nested = join(fixture.root, 'src');
  const file = put(fixture.root, 'src/a.html', 'old');
  const result = execute(fixture, JSON.stringify({...event(nested, ''), tool_input: {filePath: 'a.html'}}));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const json = JSON.parse(result.stdout);
  assert.equal(json.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.equal(json.hookSpecificOutput.additionalContext.match(/\[fixture\/naming\]/g).length, 20);
  assert.match(json.hookSpecificOutput.additionalContext, /23/);
  assert.match(readFileSync(file, 'utf8'), /wrongFlag/);
  assert.ok(existsSync(join(fixture.root, '.eslintcache')));
  assert.ok(!existsSync(join(nested, '.eslintcache')));
});

test('通用模式於格式化後讀取工作檔並只執行輕量命名', async t => {
  const fixture = setup(t);
  installTools(fixture.root);
  const file = put(fixture.root, 'src/a.ts', 'const isGood: boolean = true;\n');
  const {runPostEdit} = await import(hook.href);
  const {runTool} = await import(new URL('../../../skills/coding-style/lib/runner.mjs', import.meta.url).href);
  /** @type {typeof runTool} */
  const run = (exe, args, options) => {
    assert.ok(!args.includes('--format'), '通用模式不應呼叫 ESLint');
    return runTool(exe, args, {...options, env: {...fixture.env, ...options?.env}});
  };
  const result = await runPostEdit(event(fixture.root, file), {...fixture.options, run});
  assert.match(result.stdout?.hookSpecificOutput.additionalContext ?? '', /wrongFlag/);
  assert.ok(!existsSync(join(fixture.root, '.eslintcache')));
});

test('專案排除與越界路徑於任何排版前放行', async t => {
  const fixture = setup(t);
  git(fixture, 'init');
  put(fixture.root, 'docs/coding-style.md', '---\ntypescript:\n  exclude: ["**/ignored.ts"]\n---\n');
  installTools(fixture.root);
  const file = put(fixture.root, 'src/ignored.ts', 'const isGood: boolean = true;\n');
  const outside = put(fixture.area, 'other/a.ts', 'const isOutside: boolean = true;\n');
  symlinkSync(dirname(outside), join(fixture.root, 'jump'), 'junction');
  const {runPostEdit} = await import(hook.href);
  for (const candidate of [file, outside, 'jump/a.ts', 'src/types.d.ts']) {
    const result = await runPostEdit(event(fixture.root, candidate), fixture.options);
    assert.equal(result.stdout, undefined);
    if (candidate===outside || candidate===('jump/a.ts')) assert.match(result.stderr.join(' '),/專案範圍/);
    else assert.deepEqual(result.stderr, []);
  }
  assert.match(readFileSync(file, 'utf8'), /isGood/);
  assert.match(readFileSync(outside, 'utf8'), /isOutside/);
});

test('接受宿主啟動路徑的上層別名，仍拒絕專案外的連結', async t => {
  const fixture = setup(t);
  git(fixture, 'init');
  installTools(fixture.root);
  const hostAlias = join(fixture.area, 'host-alias');
  const outsideAlias = join(fixture.area, 'outside-alias');
  symlinkSync(fixture.area, hostAlias, 'junction');
  symlinkSync(fixture.root, outsideAlias, 'junction');
  const launch = join(hostAlias, 'repo');
  const edited = put(fixture.root, 'src/a.ts', 'const isGood: boolean = true;\n');
  const { runPostEdit } = await import(hook.href);
  const eventFile = join(launch, 'src', 'a.ts');
  const result = await runPostEdit(event(launch, eventFile), { ...fixture.options, launchDir: launch });
  assert.deepEqual(result.stderr, []);
  assert.match(readFileSync(edited, 'utf8'), /wrongFlag/);
  const rejected = await runPostEdit(event(launch, join(outsideAlias, 'src', 'a.ts')),
    { ...fixture.options, launchDir: launch });
  assert.match(rejected.stderr.join(' '), /專案範圍/);
});

test('共用套件 junction 下的快取仍寫在 linked worktree 根', t => {
  const fixture = setup(t);
  git(fixture, 'init');
  put(fixture.root, 'docs/coding-style.md', '---\nextends: true\n---\n');
  installTools(fixture.root);
  const cacheOwner = join(fixture.area, 'linked tree');
  const target = 'src/a.ts';
  put(fixture.root, target, 'const isGood: boolean = true;\n');
  git(fixture, 'add', 'docs/coding-style.md', 'eslint.config.mjs', target);
  git(fixture, 'commit', '-m', 'fixture');
  git(fixture, 'worktree', 'add', '--detach', cacheOwner);
  symlinkSync(join(fixture.root, 'node_modules'), join(cacheOwner, 'node_modules'), 'junction');
  const result = execute({...fixture, root: cacheOwner}, JSON.stringify(event(cacheOwner, target)));
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /fixture\/naming/);
  assert.ok(existsSync(join(cacheOwner, '.eslintcache')));
  assert.ok(!existsSync(join(fixture.root, '.eslintcache')));
});

test('C# 排版後依 Git 新增行定位同檔宣告並略過未改宣告', async t => {
  const fixture = setup(t);
  git(fixture, 'init');
  const path = 'src/a cs.cs';
  const file = put(fixture.root, path, 'class old_name {}\n');
  git(fixture, 'add', '--', path);
  git(fixture, 'commit', '-m', 'fixture');
  put(fixture.root, path, 'class old_name {}\nclass edited_name {}\n');
  const {runPostEdit} = await import(hook.href);
  const {runTool} = await import(new URL('../../../skills/coding-style/lib/runner.mjs', import.meta.url).href);
  /** @type {typeof runTool} */
  const run = (exe, args, options) => {
    if (exe === 'dotnet') {
      assert.equal(options?.timeoutMs, 120_000);
      writeFileSync(file, 'class old_name {}\n\nclass formatted_name {}\n');
      return {outcome:'exited', exitCode:0, stdout:Buffer.alloc(0), stderr:Buffer.alloc(0)};
    }
    return runTool(exe, args, {...options, env: {...fixture.env, ...options?.env}});
  };
  const result = await runPostEdit(event(fixture.root, path), {...fixture.options, run});
  const context = result.stdout?.hookSpecificOutput.additionalContext ?? '';
  assert.match(context, /:3:7 .*formatted_name/);
  assert.doesNotMatch(context, /old_name|edited_name/);
});

test('格式化工具逾時、缺少執行檔或 ESLint 逾時只回報 stderr', async t => {
  const fixture = setup(t);
  git(fixture, 'init');
  put(fixture.root, 'docs/coding-style.md', '---\nextends: true\n---\n');
  installTools(fixture.root);
  put(fixture.root, 'good.cs', 'class Good {}\n');
  put(fixture.root, 'good.ts', 'const isGood: boolean = true;\n');
  const {runPostEdit} = await import(hook.href);
  const {runTool} = await import(new URL('../../../skills/coding-style/lib/runner.mjs', import.meta.url).href);
  for (const [path, outcome] of /** @type {const} */ ([['good.cs', 'missing'], ['good.cs', 'timeout'], ['good.ts', 'timeout']])) {
    /** @type {typeof runTool} */
    const run = (exe, args, options) => {
      if (exe === 'dotnet' || args.includes('--format')) return {outcome, exitCode:null, stdout:Buffer.alloc(0), stderr:Buffer.from('sensitive text')};
      if (exe === process.execPath) return {outcome:'exited', exitCode:0, stdout:Buffer.alloc(0), stderr:Buffer.alloc(0)};
      return runTool(exe, args, {...options, env: {...fixture.env, ...options?.env}});
    };
    const {stderr, stdout} = await runPostEdit(event(fixture.root, path), {...fixture.options, run});
    assert.equal(stdout, undefined);
    assert.match(stderr.join('\n'), outcome === 'missing' ? /缺少/ : /逾時/);
    assert.doesNotMatch(stderr.join('\n'), /sensitive text/);
  }
});

test('非 Git 的 C# 只在可核對的工具回應範圍檢查', async t => {
  const fixture = setup(t);
  put(fixture.root, 'a.cs', 'class old_name {}\nclass edited_name {}\n');
  const {runPostEdit} = await import(hook.href);
  const {runTool} = await import(new URL('../../../skills/coding-style/lib/runner.mjs', import.meta.url).href);
  /** @type {typeof runTool} */
  const run = (exe, args, options) => exe === 'dotnet'
    ? {outcome:'exited', exitCode:0, stdout:Buffer.alloc(0), stderr:Buffer.alloc(0)}
    : runTool(exe, args, {...options, env: {...fixture.env, ...options?.env}});
  const input = event(fixture.root, 'a.cs');
  const opts = {...fixture.options, run};
  const unknown = await runPostEdit(input, opts);
  assert.match(unknown.stderr.join('\n'), /無法確認.*行/);
  const edit = await runPostEdit({...input, tool_response:{structuredPatch:[
    {newStart:1,newLines:2,lines:[' class old_name {}','+class edited_name {}']},
  ]}}, opts);
  assert.match(edit.stdout?.hookSpecificOutput.additionalContext ?? '', /edited_name/);
  assert.doesNotMatch(edit.stdout?.hookSpecificOutput.additionalContext ?? '', /old_name/);
  const write = await runPostEdit({...input, tool_name:'Write',
    tool_input:{file_path:'a.cs',content:'class old_name {}\nclass edited_name {}\n'},
    tool_response:{type:'create'},
  }, opts);
  assert.match(write.stdout?.hookSpecificOutput.additionalContext ?? '', /old_name/);
});

test('優先處理工具回應的 filePath', async t=>{
  const fixture=setup(t);
  const file=put(fixture.root,'target.ts','const WrongName = 3;');
  const {runPostEdit}=await import(hook.href);
  const result=await runPostEdit({...event(fixture.root,'unrelated.md'),tool_response:{filePath:file}},fixture.options);
  assert.match(result.stdout?.hookSpecificOutput.additionalContext??'',/WrongName/);
});
test('存放於 dist 上層目錄的專案仍檢查編輯檔', async t=>{
  const fixture=setup(t);
  const root=join(fixture.root,'dist','app');
  const file=put(root,'a.ts','const WrongName = 3;');
  git({...fixture,root},'init');
  const {runPostEdit}=await import(hook.href);
  const result=await runPostEdit(event(root,file),fixture.options);
  assert.match(result.stdout?.hookSpecificOutput.additionalContext??'',/WrongName/);
});
test('專案內 junction 指向排除目錄時跳過',async t=>{
  const fixture=setup(t);
  git(fixture,'init');
  put(fixture.root,'docs/coding-style.md','---\ntypescript:\n  exclude: ["ignored/**"]\n---\n');
  const file=put(fixture.root,'ignored/a.ts','const WrongName = 3;');
  try { symlinkSync(dirname(file),join(fixture.root,'alias'),'junction'); }
  catch(error){if(process.platform==='win32' && error.code==='EPERM')return t.skip('此環境缺 junction 權限');throw error;}
  const {runPostEdit}=await import(hook.href);
  const result=await runPostEdit(event(fixture.root,'alias/a.ts'),fixture.options);
  assert.deepEqual(result,{stderr:[]});
});