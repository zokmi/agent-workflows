// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { changedPaths, gitRoot, readStaged } from '../lib/git.mjs';
import { detectMode } from '../lib/mode.mjs';
import { runTool } from '../lib/runner.mjs';

const fixtures = fileURLToPath(new URL('./fixtures/git/', import.meta.url));

/**
 * 建立隔離的測試工作目錄、家目錄及 Git 環境。
 * @param {import('node:test').TestContext} t
 * @param {'mixed'|'non-git'} fixture
 */
function arrange(t, fixture = 'non-git') {
  const sandbox = mkdtempSync(join(realpathSync.native(tmpdir()), 'coding-style-git-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, 'repo with space');
  const home = join(sandbox, 'home');
  mkdirSync(home);
  cpSync(join(fixtures, fixture), root, { recursive: true });
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('GIT_')) env[key] = undefined;
  }
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    CODING_STYLE_USER_FILE: join(home, 'coding-style.md'),
    CLAUDE_PLUGIN_DATA: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: sandbox,
  });
  /** @type {typeof runTool} */
  const run = (executable, args, options = {}) =>
    runTool(executable, args, { ...options, env: { ...env, ...options.env } });
  return { root, sandbox, env, run };
}

/**
 * 以 Node 子程序準備 Git 測資，避免依賴待測執行器。
 * @param {ReturnType<typeof arrange>} fixture
 * @param {string[]} args
 * @param {{input?: Buffer, env?: NodeJS.ProcessEnv, cwd?: string}} [options]
 */
function git(fixture, args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: options.cwd ?? fixture.root,
    env: { ...fixture.env, ...options.env },
    input: options.input,
    shell: false,
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr?.toString());
  return result.stdout;
}

/**
 * 初始化測試 repo 並隔離提交所需的設定。
 * @param {ReturnType<typeof arrange>} fixture
 */
function init(fixture) {
  git(fixture, ['init', '--initial-branch=main']);
  git(fixture, ['config', 'user.name', 'Fixture']);
  git(fixture, ['config', 'user.email', 'fixture@example.invalid']);
  git(fixture, ['config', 'core.autocrlf', 'false']);
}

/**
 * 建立可辨識的普通檔、換行路徑及符號連結索引項目。
 * @param {ReturnType<typeof arrange>} fixture
 * @param {string} name
 * @param {string} mode
 * @param {Buffer} bytes
 */
function indexBlob(fixture, name, mode, bytes) {
  const oid = git(fixture, ['hash-object', '-w', '--stdin'], { input: bytes }).toString().trim();
  // 以單次 Git 設定重現 POSIX 來源可包含的換行路徑，避免在 Windows 建立該工作檔。
  git(fixture, ['-c', 'core.protectNTFS=false', 'update-index', '-z', '--index-info'], { input: Buffer.from(`${mode} ${oid}\t${name}\0`) });
  return oid;
}

test('工具獨立接收參數、工作目錄及環境，保留輸入與輸出位元組', (t) => {
  const { root, run } = arrange(t);
  const bytes = Buffer.from([0, 255, 13, 10, 195, 169]);
  const args = ['space name', 'line\nbreak', '$()', '--flag'];
  const script = "process.stdout.write(require('node:fs').readFileSync(0)); process.stderr.write(JSON.stringify([process.cwd(), process.env.TASK_GIT_CONTEXT, process.argv.slice(1)])); process.exitCode = 7;";
  const result = run(process.execPath, ['-e', script, '--', ...args], {
    cwd: root, env: { TASK_GIT_CONTEXT: 'fixture' }, input: bytes,
  });
  assert.equal(result.outcome, 'exited');
  assert.equal(result.exitCode, 7);
  assert.deepEqual(result.stdout, bytes);
  assert.deepEqual(JSON.parse(result.stderr.toString()), [root, 'fixture', args]);
});

test('工具區分缺少執行檔、逾時與超出輸出限制', (t) => {
  const { root, run } = arrange(t);
  assert.equal(run(join(root, 'missing-executable'), [], { cwd: root }).outcome, 'missing');
  assert.equal(run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: root, timeoutMs: 300 }).outcome, 'timeout');
  assert.equal(run(process.execPath, ['-e', "process.stdout.write('x'.repeat(8192))"], { cwd: root, maxBuffer: 64 }).outcome, 'failed');
});

test('非 repo 和找不到 Git 時採一般模式，即使有專案檔', (t) => {
  const fixture = arrange(t);
  const { root, run } = fixture;
  assert.equal(readFileSync(join(root, 'file.txt'), 'utf8').trim(), 'non-git fixture');
  assert.equal(gitRoot(root, run), null);
  init(fixture);
  assert.equal(gitRoot(root, (executable, args, options) =>
    run(executable, args, { ...options, env: { PATH: '', Path: '' } })), null);
  assert.equal(detectMode(null, true), 'general');
  assert.equal(detectMode(root, false), 'general');
  assert.equal(detectMode(root, true), 'project');
});

test('主 checkout 子目錄與 linked worktree 分別取得自己的索引', (t) => {
  const fixture = arrange(t, 'mixed');
  const { root, sandbox, run } = fixture;
  init(fixture);
  git(fixture, ['add', '.']);
  git(fixture, ['commit', '-m', 'fixture']);
  const nested = join(root, 'nested');
  mkdirSync(nested);
  const mainRoot = gitRoot(nested, run);
  assert.ok(mainRoot);
  assert.equal(relative(root, mainRoot), '');
  const linked = join(sandbox, 'linked worktree');
  git(fixture, ['worktree', 'add', '--detach', linked]);
  const linkedRoot = gitRoot(linked, run);
  assert.ok(linkedRoot);
  assert.equal(relative(linked, linkedRoot), '');
  writeFileSync(join(linked, 'moved.txt'), 'linked bytes');
  git(fixture, ['add', '--', 'moved.txt'], { cwd: linked });
  assert.deepEqual(readStaged(root, run).paths, []);
  const snapshot = readStaged(linked, run);
  assert.deepEqual(snapshot.paths, ['moved.txt']);
  assert.deepEqual(snapshot.read('moved.txt'), Buffer.from('linked bytes'));
  assert.deepEqual(snapshot.read('space name.txt'), Buffer.from('original\n'));
});

test('空 HEAD 和未建立的索引也能取得候選', (t) => {
  const fixture = arrange(t, 'mixed');
  const { root, run } = fixture;
  init(fixture);
  assert.deepEqual(readStaged(root, run).paths, []);
  assert.deepEqual(readStaged(root, run).entries.size, 0);
  git(fixture, ['add', '--', 'space name.txt']);
  assert.deepEqual(readStaged(root, run).paths, ['space name.txt']);
  assert.deepEqual(readStaged(root, run).read('space name.txt'), Buffer.from('original\n'));
});

test('CLI 聯集保留 staged、unstaged 與未忽略的新檔', (t) => {
  const fixture = arrange(t, 'mixed');
  const { root, run } = fixture;
  init(fixture);
  writeFileSync(join(root, '.gitignore'), 'ignored.txt\n');
  git(fixture, ['add', '.']);
  git(fixture, ['commit', '-m', 'fixture']);
  renameSync(join(root, 'moved.txt'), join(root, 'new name.txt'));
  git(fixture, ['add', '--', 'moved.txt', 'new name.txt']);
  rmSync(join(root, 'deleted.txt'));
  git(fixture, ['add', '--', 'deleted.txt']);
  writeFileSync(join(root, 'space name.txt'), 'disk only');
  writeFileSync(join(root, 'intent.txt'), 'intent');
  git(fixture, ['add', '-N', '--', 'intent.txt']);
  writeFileSync(join(root, 'untracked.txt'), 'untracked');
  writeFileSync(join(root, 'ignored.txt'), 'ignored');

  assert.deepEqual(changedPaths(root, run), ['intent.txt', 'new name.txt', 'space name.txt', 'untracked.txt']);
  const snapshot = readStaged(root, run);
  assert.deepEqual(snapshot.paths, ['new name.txt']);
  assert.equal(snapshot.read('deleted.txt'), null);
  assert.equal(snapshot.read('moved.txt'), null);
  assert.equal(snapshot.read('intent.txt'), null);
});

test('索引快照保留部分暫存、非文字位元組及原始 Git 模式', (t) => {
  const fixture = arrange(t, 'mixed');
  const { root, run } = fixture;
  init(fixture);
  git(fixture, ['add', '--', 'space name.txt']);
  writeFileSync(join(root, 'space name.txt'), 'disk bytes');
  const bytes = Buffer.from([255, 0, 13, 10, 195, 169, 10]);
  const name = 'one\nline.txt';
  const oid = indexBlob(fixture, name, '100755', bytes);
  indexBlob(fixture, 'link.txt', '120000', Buffer.from('space name.txt'));
  const snapshot = readStaged(root, run);

  git(fixture, ['add', '--', 'space name.txt']);
  assert.deepEqual(snapshot.paths, ['link.txt', name, 'space name.txt']);
  assert.deepEqual(snapshot.entries.get(name), { oid, mode: '100755' });
  assert.deepEqual(snapshot.read(name), bytes);
  assert.equal(snapshot.entries.get('link.txt')?.mode, '120000');
  assert.equal(snapshot.read('link.txt'), null);
  assert.deepEqual(snapshot.read('space name.txt'), Buffer.from('original\n'));
});

test('自訂相對索引可讀取候選且不改寫原始索引', (t) => {
  const fixture = arrange(t, 'mixed');
  const { root, run } = fixture;
  init(fixture);
  git(fixture, ['add', '--', 'space name.txt'], { env: { GIT_INDEX_FILE: 'custom index' } });
  const index = join(root, 'custom index');
  const before = readFileSync(index);
  /** @type {typeof runTool} */
  const alternateRun = (executable, args, options) =>
    run(executable, args, { ...options, env: { GIT_INDEX_FILE: 'custom index', ...options?.env } });
  const snapshot = readStaged(root, alternateRun);
  assert.deepEqual(snapshot.paths, ['space name.txt']);
  assert.deepEqual(snapshot.read('space name.txt'), Buffer.from('original\n'));
  assert.deepEqual(readFileSync(index), before);
  assert.deepEqual(readStaged(root, run).paths, []);
});

test('未合併索引拒絕提供不完整快照', (t) => {
  const fixture = arrange(t);
  const { root, run } = fixture;
  init(fixture);
  const oid = git(fixture, ['hash-object', '-w', '--stdin'], { input: Buffer.from('ours') }).toString().trim();
  git(fixture, ['update-index', '-z', '--index-info'], { input: Buffer.from(`100644 ${oid} 2\tconflict.txt\0`) });
  assert.throws(() => readStaged(root, run), /衝突/);
});

test('工作目錄不存在時回報程序失敗，並指出工作目錄', (t) => {
  const { root, run } = arrange(t);
  const missingCwd = join(root, 'missing directory');
  const result = run(process.execPath, ['--version'], { cwd: missingCwd });
  assert.equal(result.outcome, 'failed');
  assert.match(result.stderr.toString(), /工作目錄/);
});

test('強制逾時能結束攔截 SIGTERM 的直接子程序', {
  skip: process.platform === 'win32',
}, (t) => {
  const { root, env } = arrange(t);
  const runnerUrl = new URL('../lib/runner.mjs', import.meta.url).href;
  const child = "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setTimeout(() => {}, 4000);";
  const script = `
    import { runTool } from ${JSON.stringify(runnerUrl)};
    const start = performance.now();
    const result = runTool(process.execPath, ['-e', ${JSON.stringify(child)}], {
      cwd: process.cwd(), timeoutMs: 1000,
    });
    console.log(JSON.stringify([result.outcome, result.stdout.toString(), performance.now() - start]));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    env,
    timeout: 5500,
    killSignal: 'SIGKILL',
    shell: false,
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr?.toString());
  const [outcome, ready, elapsed] = JSON.parse(result.stdout.toString());
  assert.equal(outcome, 'timeout');
  assert.equal(ready, 'ready');
  assert.ok(elapsed < 3000, `逾時的直接子程序耗時 ${elapsed} ms`);
});

test('Git 根目錄區分裸 repo、逾時及其他程序失敗', (t) => {
  const fixture = arrange(t);
  const { root, run } = fixture;
  git(fixture, ['init', '--bare', '--initial-branch=main']);
  assert.equal(gitRoot(root, run), null);
  assert.throws(() => gitRoot(join(root, 'missing directory'), run), /Git.+失敗/);
  assert.throws(() => gitRoot(root, () => ({
    exitCode: null,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    outcome: 'timeout',
  })), /Git.+逾時/);
  writeFileSync(join(root, 'config'), '[broken');
  assert.throws(() => gitRoot(root, run), /Git.+失敗/);
});

test('CLI 掃描遇到僅時間戳變動時不改寫索引', (t) => {
  const fixture = arrange(t);
  const { root, run } = fixture;
  init(fixture);
  git(fixture, ['config', 'diff.autoRefreshIndex', 'true']);
  git(fixture, ['add', '--', 'file.txt']);
  git(fixture, ['commit', '-m', 'fixture']);
  const index = join(root, '.git', 'index');
  const before = readFileSync(index);
  const earlier = new Date('2004-01-01T00:00:00.000Z');
  utimesSync(join(root, 'file.txt'), earlier, earlier);
  assert.deepEqual(changedPaths(root, run), []);
  assert.equal(readFileSync(index).equals(before), true, 'CLI 掃描改寫了索引位元組');
});

test('快照比較共用同一個 HEAD，即使兩次差異查詢之間分支移動', (t) => {
  const fixture = arrange(t);
  const { root, run } = fixture;
  init(fixture);
  const config = 'coding-style.md';
  writeFileSync(join(root, config), 'initial rules');
  git(fixture, ['add', '--', config]);
  git(fixture, ['commit', '-m', 'first rules']);
  const first = git(fixture, ['rev-parse', 'HEAD']).toString().trim();
  writeFileSync(join(root, config), 'updated rules');
  git(fixture, ['add', '--', config]);
  git(fixture, ['commit', '-m', 'updated rules']);
  /** @type {typeof runTool} */
  const movingHead = (executable, args, options) => {
    const result = run(executable, args, options);
    if (args.includes('--ita-invisible-in-index')) git(fixture, ['update-ref', 'HEAD', first]);
    return result;
  };
  const snapshot = readStaged(root, movingHead);
  assert.equal(git(fixture, ['rev-parse', 'HEAD']).toString().trim(), first);
  assert.deepEqual(snapshot.paths, []);
  assert.deepEqual(snapshot.read(config), Buffer.from('updated rules'));
});