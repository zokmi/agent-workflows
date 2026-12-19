import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../skills/delivery-review/bin/candidate.mjs', import.meta.url));

/** 建立獨立 Git 倉庫，實際呼叫候選檢查器。 */
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'delivery 測試 '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // 避免從 Git hook 繼承外部倉庫、索引或工作樹設定。
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });
  const git = (...args) => run('git', ...args);
  const write = (name, value) => writeFileSync(join(cwd, name), value);
  const review = (...args) => JSON.parse(run(process.execPath, cli, 'main', ...args));
  git('init', '-b', 'main');
  write('file', 'start');
  git('add', '.');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-m', 'initial');
  const hook = (name, command = 'git commit && git push') => execFileSync(process.execPath,
    [fileURLToPath(new URL('../plugins/review-gate-hooks/hooks/' + name + '.mjs', import.meta.url))],
    { cwd, env, encoding: 'utf8', input: JSON.stringify({ cwd, tool_input: { command } }) });
  return { git, write, review, hook };
}

test('審查替代須有明示授權與能力，缺項不能降低證據要求', t => {
  const { review, write } = fixture(t);
  const input = { available: ['readonly-auditor', 'security-review', 'agent-workflows:sql-migration-review'],
    equivalents: { 'code-review': 'readonly-auditor', 'security-review': 'readonly-auditor',
      'iso27001-secure-code-review': 'independent-reviewer' } };
  write('caps.json', JSON.stringify(input));
  const flags = ['--feature', '--bdd', '--sql'];
  const original = review(...flags);
  const args = [...flags, '--capabilities', 'caps.json'];
  const result = review(...args);
  assert.equal(result.fingerprint, original.fingerprint);
  assert.deepEqual(result.reviews, original.reviews);
  assert.deepEqual(result.plan.map(row => row.route), ['equivalent', 'native', 'pending', 'pending', 'native']);
  assert.equal(result.plan[0].provider, 'readonly-auditor');
  assert.throws(() => review(...args, '--expect', original.fingerprint, '--record',
    ...original.reviews.map(name => name + '=' + 'a'.repeat(64))), { status: 2 });
  write('caps.json', JSON.stringify({ available: ['readonly-auditor'] }));
  assert.equal(review('--capabilities', 'caps.json').plan[0].route, 'pending');
  write('caps.json', JSON.stringify({ available: ['code-review:code-review'] }));
  assert.equal(review('--capabilities', 'caps.json').plan[0].route, 'native');
  write('caps.json', JSON.stringify({ available: 'code-review' }));
  assert.throws(() => review('--capabilities', 'caps.json'), { status: 2 });
});

test('兩個獨立封裝的審查核心必須一致', () => {
  assert.deepEqual(readFileSync(new URL('../skills/delivery-review/bin/branch.mjs', import.meta.url)),
    readFileSync(new URL('../plugins/review-gate-hooks/hooks/lib/branch.mjs', import.meta.url)));
  assert.deepEqual(readFileSync(new URL('../skills/delivery-review/bin/evidence.mjs', import.meta.url)),
    readFileSync(new URL('../plugins/review-gate-hooks/hooks/lib/evidence.mjs', import.meta.url)));
});

test('核對各審查紀錄，證據不足、過期或損毀時攔截提交與推送', t => {
  const { git, review, write, hook } = fixture(t);
  const hash = review('--sql').fingerprint;
  const record = (...entries) => review('--sql', '--expect', hash, '--record', ...entries);
  const proof = 'a'.repeat(64);
  assert.throws(() => record('code-review=' + proof), { status: 2 });
  assert.throws(() => record('code-review=secret', 'sql-migration-review=' + proof), { status: 2 });
  record('code-review=' + proof, 'sql-migration-review=' + proof);
  assert.equal(review('--sql', '--verify').fingerprint, hash);
  assert.equal(hook('commit-review-gate'), '');
  assert.equal(hook('push-review-guard', 'git push origin HEAD:refs/heads/main'), '');
  assert.equal(hook('push-review-guard', 'git push origin ' + git('rev-parse', 'HEAD').trim() + ':refs/heads/main'), '');
  for (const command of ['git push origin other', 'git push --all', 'git push origin main other', 'git push', 'git commit && git push origin HEAD']) {
    assert.match(hook('push-review-guard', command), /ask/, command);
  }
  write('file', 'changed');
  assert.throws(() => review('--sql', '--verify'), { status: 1 });
  assert.match(hook('commit-review-gate'), /deny/);
  assert.match(hook('push-review-guard'), /deny/);
  write('.git/delivery-review.json', '{}');
  assert.match(hook('commit-review-gate'), /deny/);
});

test('固定候選，辨識未追蹤內容、索引與工作樹差異並拒絕舊證據', t => {
  const { git, write, review } = fixture(t);
  git('switch', '-c', '6587-grid');
  const first = review();
  assert.deepEqual(first.branchPolicy, { issue: '6587', feature: true, hotfix: false });
  assert.deepEqual(first.reviews, ['code-review', 'security-review', 'iso27001-secure-code-review']);
  assert.deepEqual(review('--expect', first.fingerprint), first);
  write('新 檔', 'one');
  const second = review();
  assert.notEqual(first.fingerprint, second.fingerprint);
  write('新 檔', 'two');
  const third = review();
  assert.notEqual(second.fingerprint, third.fingerprint);
  git('add', '.');
  const staged = review();
  assert.notEqual(third.fingerprint, staged.fingerprint);
  write('file', 'edit');
  assert.throws(() => review('--expect', staged.fingerprint), { status: 1 });
});

test('分支及額外風險決定審查，拒絕未知參數', t => {
  const { git, review } = fixture(t);
  assert.deepEqual(review().reviews, ['code-review']);
  assert.deepEqual(review('--security', '--bdd', '--sql').reviews,
    ['code-review', 'security-review', 'bdd-skills:bdd-scenario-audit', 'sql-migration-review']);
  git('switch', '-c', 'hotfix/example');
  assert.deepEqual(review().reviews, ['code-review', 'security-review']);
  assert.throws(() => review('--typo'), { status: 2 });
});

test('會話能力自動配對別名，逐項授權替代且不採用專案自薦', t => {
  const { review, write } = fixture(t);
  write('session.txt', '/readonly-auditor\nagent-workflows:iso27001-secure-code-review\nsecurity-review:security-review');
  const args = ['--feature', '--session', 'session.txt'];
  assert.deepEqual(review(...args).plan.map(r => r.route), ['pending', 'native', 'native']);
  const result = review(...args, '--allow-auditor', 'code-review');
  assert.equal(result.plan[0].route, 'equivalent');
  assert.equal(result.plan[0].provider, 'readonly-auditor');
  assert.throws(() => review(...args, '--allow-auditor', 'sql-migration-review'));
  assert.throws(() => review(...args, '--verify'));
  write('session.txt', 'readonly-auditor=code-review');
  assert.throws(() => review(...args));
});
