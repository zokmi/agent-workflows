import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

/** 在測試目錄中執行 Git，回傳成功指令的輸出。 */
function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
}

/** 建立可獨立快轉或分岔的兩份 checkout。 */
function fixture(t) {
  const temp = resolve(tmpdir());
  const root = mkdtempSync(join(temp, 'workflow sync '));
  t.after(() => {
    assert.equal(dirname(root), temp);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const upstream = join(root, '上游 repo');
  const reader = join(root, 'reader');
  const skill = join('skills', 'development-workflow', 'SKILL.md');
  git(root, 'init', '--initial-branch=main', upstream);
  mkdirSync(join(upstream, dirname(skill)), { recursive: true });
  writeFileSync(join(upstream, skill), 'first');
  cpSync(new URL('../scripts/', import.meta.url), join(upstream, 'scripts'), { recursive: true });
  git(upstream, 'add', '.');
  commit(upstream, 'initial');
  const origin = pathToFileURL(upstream).href;
  git(root, 'clone', origin, reader);

  /** 從 repo 外啟動，驗證 CLI 能依腳本位置選取 checkout。 */
  function sync(...args) {
    return spawnSync(process.execPath, [
      join(reader, 'scripts', 'sync.mjs'), '--branch', 'main', '--expected-origin', origin, ...args,
    ], { cwd: root, encoding: 'utf8' });
  }
  return { root, reader, upstream, skill, sync };
}

/** 使用限本次指令的測試身分提交。 */
function commit(repo, message) {
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-am', message);
}

test('同步後兩個技能連結可讀新版，再執行可維持同一版本', t => {
  const { root, reader, upstream, skill, sync } = fixture(t);
  git(reader, 'config', 'branch.main.mergeOptions', '--squash');
  const installRoot = join(root, 'install root');
  execFileSync(process.execPath, [join(reader, 'scripts', 'install.mjs'), '--link', '--install-root', installRoot]);
  writeFileSync(join(upstream, skill), 'second');
  commit(upstream, 'update');
  const next = git(upstream, 'rev-parse', 'HEAD');
  for (let round = 0; round < 2; round++) {
    const result = sync();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(reader, 'rev-parse', 'HEAD'), next);
    for (const agentDir of ['.agents', '.claude']) {
      assert.equal(readFileSync(join(installRoot, agentDir, skill), 'utf8'), 'second');
    }
  }
});

test('子目錄、來源不符、分支不符及本機異動均停止同步', t => {
  const { reader, skill, sync } = fixture(t);
  const initial = git(reader, 'rev-parse', 'HEAD');
  for (const [args, diagnostic] of [
    [['--repository', join(reader, 'skills')], /root/i],
    [['--expected-origin', 'different origin'], /origin/i],
    [['--branch', 'release'], /branch/i],
  ]) {
    const result = sync(...args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, diagnostic);
  }
  const local = join(reader, 'local.txt');
  writeFileSync(local, 'untracked');
  assert.notEqual(sync().status, 0);
  assert.equal(readFileSync(local, 'utf8'), 'untracked');
  rmSync(local);
  writeFileSync(join(reader, skill), 'local edit');
  assert.notEqual(sync().status, 0);
  git(reader, 'add', skill);
  assert.notEqual(sync().status, 0);
  assert.equal(readFileSync(join(reader, skill), 'utf8'), 'local edit');
  assert.equal(git(reader, 'rev-parse', 'HEAD'), initial);
});

test('保留超前與分岔的本機 commit', t => {
  const { reader, upstream, skill, sync } = fixture(t);
  writeFileSync(join(reader, skill), 'local');
  commit(reader, 'local commit');
  const localHead = git(reader, 'rev-parse', 'HEAD');
  assert.notEqual(sync().status, 0);
  writeFileSync(join(upstream, skill), 'remote');
  commit(upstream, 'remote commit');
  assert.notEqual(sync().status, 0);
  assert.equal(git(reader, 'rev-parse', 'HEAD'), localHead);
  assert.equal(readFileSync(join(reader, skill), 'utf8'), 'local');
});

test('遠端新增同名檔時保留本機被忽略的檔案', t => {
  const { reader, upstream, sync } = fixture(t);
  const initial = git(reader, 'rev-parse', 'HEAD');
  writeFileSync(join(reader, '.git', 'info', 'exclude'), 'private.txt\n');
  writeFileSync(join(reader, 'private.txt'), 'local only');
  writeFileSync(join(upstream, 'private.txt'), 'remote');
  git(upstream, 'add', 'private.txt');
  commit(upstream, 'track file');
  assert.equal(git(reader, 'status', '--porcelain'), '');
  assert.notEqual(sync().status, 0);
  assert.equal(git(reader, 'rev-parse', 'HEAD'), initial);
  assert.equal(readFileSync(join(reader, 'private.txt'), 'utf8'), 'local only');
});
