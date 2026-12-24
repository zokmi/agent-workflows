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
  /** 送出指定工具的事件，不執行輸入的指令。 */
  const hook = (name, command = 'git commit && git push', tool_name = 'Bash') => execFileSync(process.execPath,
    [fileURLToPath(new URL('../plugins/review-gate-hooks/hooks/' + name + '.mjs', import.meta.url))],
    { cwd, env, encoding: 'utf8', input: JSON.stringify({ cwd, tool_name, tool_input: { command } }) });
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
  assert.deepEqual(readFileSync(new URL('../skills/coding-style/lib/powershell.mjs', import.meta.url)),
    readFileSync(new URL('../plugins/review-gate-hooks/hooks/lib/powershell.mjs', import.meta.url)));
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
  assert.equal(hook('push-review-guard', '& git.exe push origin HEAD:refs/heads/main','PowerShell'), '');
  for (const command of ['& git push origin $ref','git.exe push origin HEAD other','git push origin HEAD; git status',
    'if ($ok) { git push origin HEAD }','git --% push origin other','git push origin HEAD | Out-Null']) {
    assert.match(hook('push-review-guard',command,'PowerShell'),/ask/,command);
  }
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

test('雙端會話只採明確授權且可用的獨立人選，原生優先且不得取代交付證據', t => {
  const { review, write } = fixture(t);
  const args = ['--feature','--session','session.txt'];
  const grant = ['--allow-reviewer','code-review','team:independent'];
  write('session.txt','readonly-auditor,team:independent,other:security-review');
  const before = review(...args);
  assert.equal(before.plan[0].reason,'approval-required');
  assert.equal(before.plan[1].route,'pending');
  const assigned = review(...args,...grant);
  assert.equal(assigned.fingerprint,before.fingerprint);
  assert.deepEqual(assigned.plan.map(item => item.route),['equivalent','pending','pending']);
  assert.equal(assigned.plan[0].provider,'team:independent');
  assert.throws(() => review(...args,...grant,'--allow-auditor','code-review'));
  assert.throws(() => review(...args,...grant,'--verify'));
  assert.throws(() => review(...grant));
  for (const provider of ['../bad','agent-workflows:sql-migration-review','other:security-review']) {
    assert.throws(() => review(...args,'--allow-reviewer','security-review',provider));
  }
  assert.throws(() => review(...args,'--allow-reviewer','sql-migration-review','team:independent'));
  write('session.txt','independent');
  assert.equal(review(...args,...grant).plan[0].reason,'provider-unavailable');
  write('session.txt','/code-review:code-review,team:independent');
  assert.equal(review(...args,...grant).plan[0].route,'native');
});

test('同名衝突不能用短名核准審查者，已知原生全名仍可精確匹配', t => {
  const { review, write } = fixture(t);
  const args = ['--session','session.txt','--allow-reviewer','code-review','auditor'];
  write('session.txt','auditor,third:auditor');
  assert.equal(review(...args).plan[0].reason,'ambiguous');
  write('session.txt','code-review,third:code-review');
  assert.equal(review('--session','session.txt').plan[0].reason,'ambiguous');
  write('session.txt','code-review:code-review,third:code-review');
  assert.equal(review(...args).plan[0].route,'native');
});

test('B2 每端的授權、資格與當輪清單均須對應，規劃不產生證據',t=>{
  const {review,write}=fixture(t);
  write('list','quality\nreader');
  const entry={agent:'codex',review:'code-review',provider:'quality',authorized:true,qualified:true,independent:true,readOnly:true};
  const flags=['--feature','--session','list','--reviewers','people'];
  const allow=['--allow-reviewer','code-review','quality'];
  const args=[...flags,'--agent','codex'];
  write('people',JSON.stringify([entry]));
  assert.throws(()=>review(...flags),{status:2});
  assert.equal(review(...args).plan[0].route,'pending');
  const plan=review(...args,...allow,'--allow-reviewer','security-review','quality').plan;
  assert.equal(plan[0].route,'equivalent');
  assert.equal(plan[1].route,'pending');
  assert.equal(review(...flags,'--agent','claude',...allow).plan[0].route,'pending');
  assert.equal(review(...args,...allow.slice(0,2),'reader').plan[0].route,'pending');
  write('checks',JSON.stringify([{agent:'codex',name:'quality',automatic:'blocked'}]));
  assert.equal(review(...args,...allow,'--skill-checks','checks').plan[0].route,'pending');
  write('people',JSON.stringify([{...entry,qualified:false}]));
  assert.equal(review(...args,...allow).plan[0].route,'pending');
  assert.throws(()=>review(...args,...allow,'--verify'),{status:2});
});
