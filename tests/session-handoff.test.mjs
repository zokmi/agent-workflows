import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../skills/session-handoff/bin/handoff.mjs', import.meta.url));

/** 建立已提交的隔離倉庫，避免沿用外層 Git 環境。 */
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'handoff test '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const run = (cmd, args, input) => spawnSync(cmd, args, { cwd, env, input, encoding: 'utf8' });
  const git = (...args) => run('git', args);
  const handoff = (op, input, ...args) => run(process.execPath, [cli, op, ...args], input);
  assert.equal(git('init', '-b', 'main').status, 0);
  assert.equal(git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'start').status, 0);
  return { cwd, git, handoff };
}

test('舊版含機密的交接只報警，不回顯摘要或未驗證欄位', t => {
  const { cwd, handoff } = fixture(t);
  assert.equal(handoff('save', '測試摘要').status, 0);
  const path = join(cwd, '.git/agent-workflows-handoff.json');
  const previous = JSON.parse(handoff('resume').stdout).previous;
  writeFileSync(path, JSON.stringify({ ...previous, notes: 'token=PRIVATE' }));
  const audit = handoff('audit');
  assert.equal(audit.status, 1);
  assert.match(audit.stdout, /sensitive/);
  const resume = handoff('resume');
  assert.equal(resume.status, 2);
  assert.doesNotMatch(audit.stdout + resume.stdout + resume.stderr, /PRIVATE/);
  previous.snapshot.reviews.push('PRIVATE');
  previous.snapshot.extra = 'PRIVATE';
  writeFileSync(path, JSON.stringify({ ...previous, extra: 'PRIVATE' }));
  const filtered = handoff('resume');
  assert.equal(filtered.status, 0);
  assert.match(filtered.stdout, /測試摘要/);
  assert.deepEqual(JSON.parse(filtered.stdout).previous.snapshot.reviews, ['code-review']);
  assert.doesNotMatch(filtered.stdout + filtered.stderr, /PRIVATE/);
});

test('交接不污染工作樹、識別變更、拒絕跨分支覆寫並保留封存', t => {
  const { cwd, git, handoff } = fixture(t);
  assert.equal(handoff('save', '  ').status, 2);
  assert.equal(handoff('save', '下一步：測試').status, 0);
  assert.equal(git('status', '--porcelain').stdout, '');
  assert.equal(handoff('save', '\0'.repeat(65536)).status, 2);
  assert.match(handoff('resume').stdout, /下一步：測試/);
  writeFileSync(join(cwd, 'new'), 'a');
  assert.equal(handoff('resume').status, 1);
  assert.equal(handoff('save', '已更新').status, 0);
  assert.equal(git('switch', '-c', 'other').status, 0);
  assert.equal(handoff('resume').status, 1);
  assert.equal(handoff('save', '不可覆蓋').status, 2);
  assert.equal(handoff('close').status, 2);
  git('switch', 'main');
  assert.match(handoff('close').stdout, /archive/);
  assert.equal(handoff('resume').status, 2);
  const summary = 'PRIVATE 測試進度';
  const preview = handoff('import', summary, '--branch', 'main', '--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  assert.doesNotMatch(preview.stdout, /PRIVATE/);
  assert.equal(JSON.parse(handoff('list').stdout).records.length, 1);
  for (const notes of [' ', 'token=PRIVATE', 'Authorization: Bearer PRIVATE', 'a'.repeat(65537), Buffer.from([255])]) {
    const rejected = handoff('import', notes, '--branch', 'main');
    assert.equal(rejected.status, 2);
    assert.doesNotMatch(rejected.stdout + rejected.stderr, /PRIVATE/);
  }
  assert.equal(handoff('import', summary, '--branch', 'other').status, 2);
  assert.equal(handoff('import', summary, '--branch', 'main').status, 0);
  assert.equal(handoff('import', '不可覆蓋', '--branch', 'main').status, 2);
  assert.match(handoff('resume').stdout, /PRIVATE/);
  const listed = handoff('list');
  assert.equal(JSON.parse(listed.stdout).records.length, 2);
  assert.doesNotMatch(listed.stdout, /PRIVATE|已更新/);
  assert.equal(handoff('audit').status, 0);
  writeFileSync(join(cwd, 'new'), 'changed');
  const drift = handoff('audit');
  assert.equal(drift.status, 1);
  assert.match(drift.stdout, /changed/);
  assert.doesNotMatch(drift.stdout, /PRIVATE/);
  assert.equal(handoff('archive', undefined, '--dry-run').status, 0);
  assert.match(handoff('resume').stdout, /PRIVATE/);
  const archived = handoff('archive');
  assert.equal(archived.status, 0);
  assert.equal(handoff('resume').status, 2);
  assert.equal(handoff('audit').status, 0);
  writeFileSync(archived.stdout.trim(), 'PRIVATE broken');
  const broken = handoff('audit');
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /invalid/);
  assert.doesNotMatch(broken.stdout + broken.stderr, /PRIVATE/);
});

test('分支記憶依可驗證的提交、完成標記及長期規則分類，不洩漏摘要', t => {
  const { git, handoff } = fixture(t);
  const head = git('rev-parse', 'HEAD').stdout.trim();
  git('switch', '-c', 'feature/x');
  git('-c', 'user.name=test', '-c', 'user.email=a@b.c', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'work');
  git('branch', 'feature/#6587_fix');
  const rows = [{ branch: 'feature/#6587_fix' }, { branch: 'feature/x', completed: true },
    { branch: 'gone', head }, { branch: 'gone' }, { rule: true }];
  const result = handoff('classify', JSON.stringify(rows.map(row => ({ ...row, notes: 'PRIVATE' }))), '--base', 'main');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /PRIVATE|feature|gone/);
  assert.deepEqual(JSON.parse(result.stdout).items.map(row => row.state), ['ongoing', 'completed', 'merged', 'unknown', 'rule']);
  assert.equal(handoff('classify', '[{"branch":"--help","notes":"x"}]', '--base', 'main').status, 2);
});

test('批次預覽須核准同一份輸入，只備份封存已結案記憶且可重驗', t => {
  const { cwd, git, handoff } = fixture(t);
  const input = JSON.stringify([{ branch: 'gone', head: git('rev-parse', 'HEAD').stdout.trim(), notes: 'PRIVATE' },
    { rule: true, notes: '保留' }]);
  const args = ['--base', 'main'];
  const preview = handoff('migrate', input, ...args, '--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  const { digest, selected } = JSON.parse(preview.stdout);
  assert.deepEqual(selected, [1]);
  const file = join(cwd, '.git', 'memory-' + digest + '.json');
  assert.equal(existsSync(file), false);
  assert.equal(handoff('migrate', input, ...args).status, 2);
  const apply = [...args, '--apply', digest];
  assert.equal(handoff('migrate', input.replace('PRIVATE', 'changed'), ...apply).status, 2);
  assert.equal(handoff('migrate', input.replace('PRIVATE', 'token=bad'), ...args, '--dry-run').status, 2);
  const result = handoff('migrate', input, ...apply);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(preview.stdout + result.stdout, /PRIVATE|gone/);
  assert.equal(JSON.parse(readFileSync(file)).archive[0].notes, 'PRIVATE');
  assert.equal(JSON.parse(readFileSync(file)).backup.length, 1);
  assert.equal(handoff('migrate', input, ...apply).status, 0);
  writeFileSync(file, 'changed');
  assert.equal(handoff('migrate', input, ...apply).status, 2);
});
