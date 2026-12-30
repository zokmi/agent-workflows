// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../../../bin/agent-workflows.mjs', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/projects/', import.meta.url));

/** 建立隔離的個人與專案目錄。 @param {import('node:test').TestContext} t */
function setup(t) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'style-cli-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '測試 專案');
  const userFile = join(home, 'profile', 'style.md');
  mkdirSync(root);
  const env = { ...process.env, HOME: home, USERPROFILE: home,
    CODING_STYLE_USER_FILE: userFile, CLAUDE_PLUGIN_DATA: join(home, 'plugin-data'),
    DOTNET_CLI_HOME: home, npm_config_cache: join(home, 'npm-cache'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'gitconfig'), XDG_CONFIG_HOME: join(home, 'xdg') };

  /** 在暫存專案內執行實際 CLI。 @param {string[]} args @param {string} [input] @param {string} [cwd] @param {NodeJS.ProcessEnv} [selectedEnv] */
  function cli(args, input = '', cwd = root, selectedEnv = env) {
    const result = spawnSync(process.execPath, [entry, 'coding-style', ...args], { cwd, env: selectedEnv, input, encoding: 'utf8', timeout: 20000 });
    assert.ifError(result.error);
    return result;
  }

  /** 在暫存目錄中變更測試用 Git 索引。 @param {...string} args */
  function git(...args) {
    const result = spawnSync('git', args, { cwd: root, env, encoding: 'utf8', shell: false });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  }

  /** 寫入測試檔案，確保其上層存在。 @param {string} path @param {string|Buffer} content */
  function put(path, content) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return { home, root, userFile, env, cli, git, put };
}

/** 記錄 Git 工作目錄內所有資料的雜湊，驗證盤點與預覽沒有改檔。 @param {string} root */
function hashes(root) {
  /** @type {Record<string,string>} */
  const result = {};
  /** 遞迴讀取 fixture 檔案。 @param {string} base */
  function walk(base) {
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const file = join(base, entry.name);
      if (entry.isDirectory()) walk(file);
      else result[relative(root, file)] = createHash('sha256').update(readFileSync(file)).digest('hex');
    }
  }
  walk(root);
  return result;
}

const projectConfig = [
  '---', 'csharp:', '  naming:', '    - symbols:', '        kinds: [class, struct, enum, delegate, namespace]',
  '      style: pascal_case', '      severity: error', '---', '# 專案命名規範', '',
].join('\n');

test('init 建立個人預設，取消時不寫入，選擇更新時保留個人筆記', (t) => {
  const { root, userFile, cli } = setup(t);
  const cancel = cli(['init'], 'n\n');
  assert.equal(cancel.status, 0, cancel.stderr);
  assert.equal(existsSync(userFile), false);
  const create = cli(['init'], 'y\n\n');
  assert.equal(create.status, 0, create.stderr);
  const original = readFileSync(userFile, 'utf8');
  assert.match(original, /pascal_case/);
  assert.match(original, /UPPER_CASE/);
  assert.equal(existsSync(join(root, 'docs', 'coding-style.md')), false);
  const withNotes = original + '\n## 個人筆記\n保留原本的 Markdown。\n';
  writeFileSync(userFile, withNotes);
  assert.equal(cli(['init'], 'n\n').status, 0);
  assert.equal(readFileSync(userFile, 'utf8'), withNotes);
  const edit = cli(['init'], 'y\nerror\nm_\n');
  assert.equal(edit.status, 0, edit.stderr);
  assert.match(readFileSync(userFile, 'utf8'), /severity: error/);
  assert.match(readFileSync(userFile, 'utf8'), /prefix: "m_"/);
  assert.match(readFileSync(userFile, 'utf8'), /## 個人筆記\n保留原本的 Markdown。/);
});

test('check 檢查 Git 差異聯集與工作目錄最新內容，status 顯示來源', (t) => {
  const { root, cli, git, put } = setup(t);
  git('init', '-q');
  put('staged.cs', 'class Baseline {}');
  put('unstaged.cs', 'class Baseline {}');
  put('.gitignore', 'ignored.cs\n');
  git('add', '--all');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', '基準');
  put('staged.cs', 'class Staged {}');
  git('add', 'staged.cs');
  put('staged.cs', 'class latest_staged {}');
  put('unstaged.cs', 'class latest_unstaged {}');
  put('new space.cs', 'class new_item {}');
  put('ignored.cs', 'class ignored_item {}');
  put('docs/coding-style.md', projectConfig);
  const result = cli(['check', '--json']);
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.mode, 'project');
  assert.deepEqual(report.diagnostics.map(d => [d.path, d.severity, d.source.layer]), [
    ['new space.cs', 'error', 'project'], ['staged.cs', 'error', 'project'], ['unstaged.cs', 'error', 'project'],
  ]);
  const one = cli(['check', '--json', '--', join(root, 'unstaged.cs')]);
  assert.equal(one.status, 1, one.stderr);
  assert.deepEqual(JSON.parse(one.stdout).files, ['unstaged.cs']);
  const full = cli(['check', '--full', '--json', 'unstaged.cs']);
  assert.equal(full.status, 1, full.stderr);
  assert.match(JSON.parse(full.stdout).notices.join('\n'), /\.NET 專案或方案/);
  const status = cli(['status']);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /內建/);
  assert.match(status.stdout, /個人/);
  assert.match(status.stdout, /專案/);
  assert.match(status.stdout, /coding-style\.md:\d+/);
  assert.match(status.stdout, /\.editorconfig/);
});

test('非 Git 之通用模式接受明確檔案，無檔案時回傳用法錯誤', (t) => {
  const { cli, put } = setup(t);
  put('sample.cs', 'class wrong_name {}');
  const selected = cli(['check', '--json', 'sample.cs']);
  assert.equal(selected.status, 0, selected.stderr);
  const report = JSON.parse(selected.stdout);
  assert.equal(report.mode, 'general');
  assert.equal(report.diagnostics[0].severity, 'warning');
  assert.deepEqual(report.notices, []);
  const full = cli(['check', '--full', '--json', 'sample.cs']);
  assert.equal(full.status, 0, full.stderr);
  assert.deepEqual(JSON.parse(full.stdout), report);
  const empty = cli(['check', '--json']);
  assert.equal(empty.status, 2, empty.stderr);
  assert.match(JSON.parse(empty.stdout).notices.join('\n'), /Git.*指定檔案/);
  assert.equal(cli(['sync']).status, 0);
  assert.match(cli(['sync']).stdout, /專案規範/);
});

test('sync 預覽保留工作目錄並以漂移判斷 check 的退出碼', (t) => {
  const { root, cli, git, put } = setup(t);
  git('init', '-q');
  put('sample.cs', 'class Sample {}');
  put('docs/coding-style.md', projectConfig);
  put('.editorconfig', 'root = true\n');
  const eslintConfig = 'module.exports = [];\n';
  put('web/eslint.config.cjs', eslintConfig);
  const before = hashes(root);
  const preview = cli(['sync', '--dry-run']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /\.editorconfig/);
  assert.deepEqual(hashes(root), before);
  assert.equal(cli(['sync', '--check']).status, 1);
  const write = cli(['sync']);
  assert.equal(write.status, 0, write.stderr);
  assert.match(readFileSync(join(root, '.editorconfig'), 'utf8'), /coding-style:naming/);
  assert.match(readFileSync(join(root, 'web', 'eslint.naming.generated.js'), 'utf8'), /codingStyleNaming/);
  assert.equal(readFileSync(join(root, 'web', 'eslint.config.cjs'), 'utf8'), eslintConfig);
  assert.equal(cli(['sync', '--check']).status, 0);
});

test('盤點列出命名分布、排除候選及未安裝工具，且維持工作目錄雜湊', (t) => {
  const { root, cli, git, put } = setup(t);
  git('init', '-q');
  put('frontend/package.json', readFileSync(join(fixtures, 'frontend', 'package.json')));
  put('frontend/angular.json', readFileSync(join(fixtures, 'frontend', 'angular.json')));
  put('frontend/eslint.config.cjs', readFileSync(join(fixtures, 'frontend', 'eslint-config.txt')));
  put('Directory.Build.props', readFileSync(join(fixtures, 'csharp', 'Directory.Build.props')));
  put('.gitignore', readFileSync(join(fixtures, 'scan-ignore.txt')));
  put('frontend/src/app.ts', 'class AppView {}\nconst itemCount = 1;');
  put('frontend/dist/generated.ts', 'class IgnoreThis {}');
  put('private.cs', 'class UntrackedPersonalSource {}');
  put('frontend/arbitrary-lint-script.js', 'require("node:fs").writeFileSync("unexpected-write", "lint");');
  put('Sample.cs', 'class OrderService {}');
  const before = hashes(root);
  const run = cli(['project-init-scan']);
  assert.equal(run.status, 0, run.stderr);
  const scan = JSON.parse(run.stdout);
  assert.ok(scan.settings.some(s => s.path === 'Directory.Build.props' && s.enforceCodeStyleInBuild === false));
  assert.deepEqual(scan.naming.typescript.map(row => [row.style, row.count, row.examples[0].name]), [
    ['PascalCase', 1, 'AppView'], ['camelCase', 1, 'itemCount'],
  ]);
  assert.deepEqual(scan.naming.csharp[0].examples.map(row => row.name), ['OrderService']);
  assert.ok(scan.excludeCandidates.some(row => row.pattern === '**/dist/**' && row.count === 1));
  assert.ok(scan.lintScripts.some(item => item.script === 'lint' && item.missing.includes('@angular-eslint/builder')));
  assert.ok(scan.lintScripts.some(item => item.script === 'lint:custom' && item.status === 'unknown'));
  assert.deepEqual(hashes(root), before);
});

test('init 未指定覆寫時只在隔離家目錄建立規範', (t) => {
  const { home, root, userFile, env, cli } = setup(t);
  const { CODING_STYLE_USER_FILE, ...defaultEnv } = env;
  const created = cli(['init'], 'y\n\n\n', root, defaultEnv);
  assert.equal(created.status, 0, created.stderr);
  assert.ok(existsSync(join(home, '.config', 'agent-workflows', 'coding-style.md')));
  assert.equal(existsSync(userFile), false);
});

test('sync 拒絕透過連結或異常目標寫入，先驗證所有產物才更新', (t) => {
  const { home, root, cli, git, put } = setup(t);
  git('init', '-q');
  put('.editorconfig', 'root = true\n');
  put('docs/coding-style.md', projectConfig);
  put('web/eslint.config.cjs', 'module.exports = [];\n');
  const outside = join(home, 'external');
  mkdirSync(outside);
  writeFileSync(join(outside, 'keep.txt'), '保留');
  const destination = join(root, 'web', 'eslint.naming.generated.js');
  try {
    symlinkSync(outside, destination, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EPERM') throw error;
    t.diagnostic('此環境無法建立連結，改驗證有相同防護需求的異常目標型態。');
    mkdirSync(destination);
  }
  const output = cli(['sync']);
  assert.equal(output.status, 2, output.stderr);
  assert.match(output.stderr, /連結/);
  assert.equal(readFileSync(join(root, '.editorconfig'), 'utf8'), 'root = true\n');
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), '保留');
});

test('check 合併 TypeScript 命名診斷並保留專案 HTML 錯誤', (t) => {
  const { root, cli, git, put } = setup(t);
  git('init', '-q');
  put('docs/coding-style.md', projectConfig.replace('---\n#', 'typescript:\n  exclude: ["legacy/**", "scaffold/**"]\n---\n#'));
  put('eslint.config.cjs', 'module.exports = [];\n');
  put('node_modules/eslint/package.json', '{"bin":{"eslint":"actual-bin.cjs"}}');
  put('node_modules/eslint/actual-bin.cjs', [
    'const files = process.argv.slice(process.argv.indexOf("--") + 1);',
    'const args = process.argv.slice(2, process.argv.indexOf("--"));',
    'if (args[0] !== "--config" || !args[1]?.endsWith("eslint.config.cjs") || args.slice(2).join(" ") !== "--format json") process.exit(2);',
    'console.log(JSON.stringify(files.map(filePath => ({ filePath, messages: [{',
    '  ruleId: filePath.endsWith("sample.ts") ? "@typescript-eslint/naming-convention" : "@angular-eslint/template/alt-text",',
    '  line: 1, column: filePath.endsWith("sample.ts") ? 7 : 1, severity: 2,',
    '}] }))));',
    'process.exitCode = 1;',
  ].join('\n'));
  put('sample.ts', 'class wrong_name {}');
  put('template.html', '<img>');
  put('legacy/template.html', '<img>');
  put('scaffold/sample.ts', 'class wrong_name {}');
  const checked = cli(['check', '--json', 'sample.ts', 'template.html', 'legacy/template.html', 'scaffold/sample.ts']);
  assert.equal(checked.status, 1, checked.stderr);
  assert.deepEqual(JSON.parse(checked.stdout).diagnostics.map((d) => [d.path, d.rule, d.severity]), [
    ['sample.ts', '@typescript-eslint/naming-convention', 'error'],
    ['template.html', '@angular-eslint/template/alt-text', 'error'],
  ]);
  const before = hashes(root);
  assert.equal(cli(['project-init-scan']).status, 0);
  assert.deepEqual(hashes(root), before);
});

test('Node 低於 20 先顯示提示，即使沒有安裝核心模組', (t) => {
  const { root, env, put } = setup(t);
  put('standalone.mjs', readFileSync(entry));
  const simulatedVersion = 'data:text/javascript,Object.defineProperty(process.versions,"node",{value:"18.0.0"})';
  const output = spawnSync(process.execPath, ['--import', simulatedVersion, join(root, 'standalone.mjs'), 'coding-style', 'status'], {
    cwd: root, env, timeout: 20000, encoding: 'utf8',
  });
  assert.ifError(output.error);
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /Node\.js 20/);
});

test('init 修改個人規則時保留混合換行、註解與檔尾位元組', (t) => {
  const { userFile, cli } = setup(t);
  mkdirSync(dirname(userFile));
  const original = '\uFEFF---\r\ncsharp:\n  naming:\r\n    - symbols:\n        kinds: [class]\r\n' +
    '      style: pascal_case\r\n      severity: warning # 保留\n---\r\n# 筆記\n原始內容';
  writeFileSync(userFile, original);
  const run = cli(['init'], 'y\nerror\n\n');
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(readFileSync(userFile), Buffer.from(original.replace('severity: warning', 'severity: error')));
});

test('盤點辨識共用 node_modules，拒絕單一套件連結越出共用根', (t) => {
  const { home, root, cli, git, put } = setup(t);
  git('init', '-q');
  put('package.json', '{"scripts":{"lint":"ng lint web","lint:external":"ng lint outside"}}');
  put('angular.json', JSON.stringify({ projects: {
    web: { architect: { lint: { builder: '@angular-eslint/builder:lint' } } },
    outside: { architect: { lint: { builder: '@escape/builder:lint' } } },
  } }));
  const shared = join(home, 'shared-dependencies');
  const outside = join(home, 'outside-dependencies');
  mkdirSync(outside);
  writeFileSync(join(outside, 'package.json'), '{}');
  for (const name of ['@angular/cli', '@angular-eslint/builder', 'eslint', '@escape']) {
    const folder = join(shared, name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'package.json'), '{}');
  }
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    symlinkSync(shared, join(root, 'node_modules'), linkType);
    symlinkSync(outside, join(shared, '@escape', 'builder'), linkType);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EPERM') throw error;
    t.skip('此環境無法建立目錄連結。');
    return;
  }
  const run = cli(['project-init-scan']);
  assert.equal(run.status, 0, run.stderr);
  const scripts = JSON.parse(run.stdout).lintScripts;
  assert.deepEqual(scripts.map(row => [row.script, row.status, row.missing]), [
    ['lint', 'available', []],
    ['lint:external', 'missing', ['@escape/builder']],
  ]);
});

test('Windows 明確檔案接受短檔名，仍拒絕工作根外的 junction', { skip: process.platform !== 'win32' }, t => {
  const { home, root, env, cli, git, put } = setup(t);
  git('init', '-q');
  put('Sample.cs', 'public class Sample {}');
  const outsideAlias = join(home, 'outside-alias');
  symlinkSync(root, outsideAlias, 'junction');
  assert.equal(cli(['check', '--json', '--', join(outsideAlias, 'Sample.cs')]).status, 2);

  const shortName = spawnSync('cmd.exe', ['/d', '/u', '/c', 'for %I in ("%CODING_STYLE_TEST_FILE%") do @echo %~sI'], {
    env: { ...env, CODING_STYLE_TEST_FILE: join(root, 'Sample.cs') }, encoding: 'utf16le', windowsHide: true,
    windowsVerbatimArguments: true,
  });
  assert.equal(shortName.status, 0, shortName.stderr);
  const short = shortName.stdout.trim();
  if (relative(short, join(root, 'Sample.cs')) === '') return t.skip('暫存磁碟沒有產生短檔名');
  const result = cli(['check', '--json', '--', short]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).files, ['Sample.cs']);
});
