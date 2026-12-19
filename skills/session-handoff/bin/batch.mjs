import { execFileSync, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSummary, sensitiveRecord, writeNew } from './records.mjs';

/** 僅在目前倉庫查詢本機引用，不執行記憶提供的命令。 */
function git(...args) {
  return execFileSync('git', ['-C', process.cwd(), ...args], { cwd: homedir(), stdio: 'pipe', encoding: 'utf8' }).trim();
}

/** 驗證引用和摘要，分支已移動時不推斷舊記憶的歸屬。 */
function classify(row, target, tips) {
  if (!row || Object.keys(row).some(key => !['branch', 'head', 'completed', 'rule', 'notes'].includes(key)) ||
      typeof row.notes !== 'string' || !row.notes.trim() || row.notes.includes('\0') ||
      [row.completed, row.rule].some(value => value !== undefined && typeof value !== 'boolean') ||
      sensitiveRecord({ notes: row.notes, snapshot: row })) throw new Error('無效或敏感的記憶');
  if (row.rule && row.branch === undefined && row.head === undefined && !row.completed) return 'rule';
  if (row.rule || typeof row.branch !== 'string' || !row.branch || row.branch.startsWith('-') || row.branch.includes('\0') ||
      (row.head !== undefined && (typeof row.head !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(row.head)))) throw new Error('無效分支或提交');
  git('check-ref-format', 'refs/heads/' + row.branch);
  const tip = tips.get(row.branch);
  if (tip && row.head && tip !== row.head) return 'unknown';
  const head = row.head ?? tip;
  if (!head) return 'unknown';
  if (!tip) {
    try { if (git('cat-file', '-t', head) !== 'commit') return 'unknown'; }
    catch { return 'unknown'; }
  }
  const { status } = spawnSync('git', ['-C', process.cwd(), 'merge-base', '--is-ancestor', head, target],
    { cwd: homedir(), stdio: 'ignore' });
  if (status === 0) return 'merged';
  if (status !== 1) return 'unknown';
  return row.completed ? 'completed' : tip ? 'ongoing' : 'unknown';
}

/** 依明示的整合目標分類，只輸出輸入序號及狀態。 */
export function batch(values, op) {
  const base = values.base;
  if (!base || !/^[\w#][\w#./-]*$/.test(base)) throw new Error('須指定 --base');
  const target = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}');
  const tips = new Map(git('for-each-ref', '--format=%(refname:strip=2) %(objectname)', 'refs/heads')
    .split('\n').map(line => line.trim().split(' ')));
  const rows = JSON.parse(readSummary());
  if (!Array.isArray(rows) || !rows.length || rows.length > 100) throw new Error('請提供 1 到 100 筆記憶');
  const items = rows.map((row, index) => ({ index: index + 1, state: classify(row, target, tips) }));
  if (op === 'classify') return { items };
  const dryRun = values['dry-run'] === true;
  if (dryRun === (values.apply !== undefined)) throw new Error('請先 --dry-run，再指定 --apply 指紋');
  const active = new Set(git('worktree', 'list', '--porcelain').split(/\r?\n/)
    .filter(line => line.startsWith('branch refs/heads/')).map(line => line.slice(18)));
  const selected = items.filter(({ index, state }) => {
    const row = rows[index - 1];
    return (state === 'merged' || state === 'completed') && !active.has(row.branch) && (row.head || row.completed);
  }).map(item => item.index);
  const dir = git('rev-parse', '--path-format=absolute', '--git-common-dir');
  const archive = selected.map(index => {
    const row = rows[index - 1];
    return { ...items[index - 1], branch: row.branch, head: row.head ?? tips.get(row.branch), notes: row.notes.trim() };
  });
  const data = JSON.stringify({ version: 1, target, backup: selected.map(index => rows[index - 1]), archive });
  const digest = createHash('sha256').update(JSON.stringify([dir, base, rows, items, data])).digest('hex');
  const result = { items, selected, digest, dryRun };
  if (dryRun) return result;
  if (values.apply !== digest || !selected.length) throw new Error('無可封存項目或預覽已失效');
  const path = join(dir, 'memory-' + digest + '.json');
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) writeNew(path, data);
  else if (!stat.isFile() || stat.nlink !== 1 || stat.size !== Buffer.byteLength(data)) throw new Error('封存檔異常');
  if (readFileSync(path, 'utf8') !== data) throw new Error('封存驗證失敗');
  return { ...result, verified: true };
}
