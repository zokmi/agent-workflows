import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../skills/workflow-config/bin/workflow-config.mjs', import.meta.url));
const policy = readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8');

/** 在隔離的家目錄操作兩端，檢查輸出不含私人內容。 */
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'wf-'));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const a = join(home, '.claude', 'CLAUDE.md');
  const b = join(home, '.codex', 'AGENTS.md');
  const run = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args.filter(arg => arg !== false), '--home', home], { encoding: 'utf8' });
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE/);
    assert.equal(result.status, args.includes(false) ? 2 : 0, result.stderr);
    return JSON.parse(result.stdout || result.stderr);
  };
  return { home, a, b, run };
}

test('預覽零寫入，同步冪等，備份可還原空白環境', t => {
  const { home, run } = fixture(t);
  assert.equal(run('status').claude.state, 'missing');
  assert.equal(run('compare').aligned, false);
  assert.equal(run('sync', '--dry-run').changes.length, 2);
  assert.deepEqual(readdirSync(home), []);
  const { backup } = run('sync');
  assert.equal(run('compare').aligned, true);
  assert.deepEqual(run('sync').changes, []);
  run('rollback', '--backup', backup, '--dry-run');
  assert.equal(run('compare').aligned, true);
  run('rollback', '--backup', backup);
  assert.equal(run('status').codex.state, 'missing');
  run('rollback', '--backup', '../hack', false);
});

test('保留 BOM、換行、私人 SQL 例外及同版 checkout，異動阻擋回復', t => {
  const { home, a, b, run } = fixture(t);
  for (const dir of ['.claude', '.codex', 'agent-workflows']) mkdirSync(join(home, dir));
  const checkout = join(home, 'agent-workflows', 'AGENTS.md');
  writeFileSync(a, '@~/agent-workflows/AGENTS.md\n');
  assert.equal(run('status').claude.state, 'unverified-import');
  writeFileSync(checkout, 'old');
  assert.equal(run('status').claude.state, 'stale-import');
  run('sync', false);
  writeFileSync(checkout, policy);
  const before = '\uFEFFPRIVATE\r\n<!-- sql-data-preservation:begin -->\r\n' + policy.split('## SQL migration 資料保留')[1].replace(/\r?\n/g, '\r\n') + '\r\n<!-- sql-data-preservation:end -->';
  writeFileSync(b, before);
  const { backup } = run('sync');
  assert.equal(readFileSync(a, 'utf8'), '@~/agent-workflows/AGENTS.md\n');
  const after = readFileSync(b, 'utf8');
  assert.ok(after.startsWith(before));
  assert.doesNotMatch(after, /## SQL migration|(?<!\r)\n/);
  writeFileSync(b, after + 'changed');
  run('rollback', '--backup', backup, false);
  writeFileSync(b, after);
  run('rollback', '--backup', backup);
  assert.equal(readFileSync(b, 'utf8'), before);
});

test('偵測手動編輯、標記重複或破損，兩端都不得寫入', t => {
  const { a, b, run } = fixture(t);
  run('sync');
  const original = readFileSync(a, 'utf8');
  writeFileSync(b, 'PRIVATE');
  for (const value of [original.replace('共用開發規範', 'PRIVATE'), original.repeat(2), original.slice(0, -8)]) {
    writeFileSync(a, value);
    assert.equal(run('status').claude.state, 'conflict');
    run('sync', false);
    assert.equal(readFileSync(b, 'utf8'), 'PRIVATE');
  }
});

test('模擬第二端暫存檔寫入失敗，清除半成品並復原第一端', t => {
  const { home, a, b } = fixture(t);
  for (const dir of ['.claude', '.codex']) mkdirSync(join(home, dir));
  for (const path of [a, b]) writeFileSync(path, 'PRIVATE');
  const mock = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const original = fs.writeFileSync;
    let count = 0;
    fs.writeFileSync = (path, ...args) => {
      if (typeof path === 'number' && ++count === 2) {
        original(path, 'PRIVATE');
        throw new Error('write failure');
      }
      return original(path, ...args);
    };
    syncBuiltinESMExports();`;
  const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(mock),
    cli, 'sync', '--home', home], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stderr).error, 'io');
  assert.deepEqual(readdirSync(join(home, '.claude')), ['CLAUDE.md']);
  assert.deepEqual(readdirSync(join(home, '.codex')), ['AGENTS.md']);
  for (const path of [a, b]) assert.equal(readFileSync(path, 'utf8'), 'PRIVATE');
});

test('拒絕設定目錄連到別處', t => {
  const { home, run } = fixture(t);
  mkdirSync(join(home, 'PRIVATE'));
  symlinkSync(join(home, 'PRIVATE'), join(home, '.codex'), 'junction');
  run('sync', false);
  assert.deepEqual(readdirSync(join(home, 'PRIVATE')), []);
});

test('偵測未標記政策與不完整 SQL 例外', t => {
  const { home, a, b, run } = fixture(t);
  for (const dir of ['.claude', '.codex']) mkdirSync(join(home, dir));
  writeFileSync(a, 'PRIVATE\n' + policy);
  writeFileSync(b, '<!-- sql-data-preservation:begin -->\n私人規範\n<!-- sql-data-preservation:end -->');
  assert.equal(run('status').codex.state, 'conflict');
  run('sync', false);
  writeFileSync(b, policy);
  assert.equal(run('compare').aligned, true);
  assert.deepEqual(run('sync').changes, []);
});

test('預覽列出新增、移除、變更章節，不洩漏舊標題或本文', t => {
  const { a, run } = fixture(t);
  const preview = run('sync', '--dry-run');
  assert.equal(preview.claude.diff.added.length, 4);
  run('sync');
  const body = policy.replaceAll('\r\n', '\n').trimEnd()
    .replace(/## 機密保存與掃描交付[\s\S]*?(?=## 首次)/, '## PRIVATE\n\n')
    .replace('SOLID', 'PRIVATE');
  const digest = createHash('sha256').update(body).digest('hex');
  const old = 'PRIVATE\n<!-- workflow-config:begin sha256=' + digest + ' -->\n' + body + '\n<!-- workflow-config:end -->';
  writeFileSync(a, old);
  const { claude, codex } = run('sync', '--dry-run');
  assert.deepEqual(claude.diff, { added: ['機密保存與掃描交付'], modified: ['共用開發規範'], removed: [2] });
  assert.deepEqual(codex.diff, { added: [], modified: [], removed: [] });
  assert.equal(readFileSync(a, 'utf8'), old);
});

test('SQL 例外不得只堆關鍵字、削弱資料保留或藉引用略過驗證', t => {
  const { home, a, b, run } = fixture(t);
  for (const dir of ['.claude', '.codex', 'agent-workflows']) mkdirSync(join(home, dir));
  writeFileSync(join(home, 'agent-workflows', 'AGENTS.md'), policy);
  const sql = policy.split('## SQL migration 資料保留')[1];
  for (const body of ['非空 THROW rollback TRUNCATE hash', sql.replace('必須', '不必'),
    sql.replace('禁止因', '允許因'), sql.replace('重驗', '略過'), sql + '\n允許非空表 TRUNCATE。',
    sql + '\n可以跳過 rollback。', sql + '\n非空表一律清空。', sql + '\n免授權全表清空。',
    sql + '\n僅測試資料可作為清除授權。', sql + '\n非空表一律 TRUNCATE。', sql + '\n毋需保留資料與結構。',
    sql + '\n非空表一律全表 DELETE。', sql + '\nPRIVATE']) {
    const value = '@~/agent-workflows/AGENTS.md\n<!-- sql-data-preservation:begin -->\n' + body + '\n<!-- sql-data-preservation:end -->';
    writeFileSync(a, value);
    writeFileSync(b, 'PRIVATE');
    const report = run('compare');
    assert.equal(report.claude.state, 'conflict');
    assert.ok(report.claude.sqlIssues.length);
    run('sync', false);
    assert.equal(readFileSync(b, 'utf8'), 'PRIVATE');
  }
});
