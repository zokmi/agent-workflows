import { closeSync, lstatSync, openSync, readFileSync, readdirSync, readSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const filename = 'agent-workflows-handoff.json';
const digest = /^[a-f0-9]{64}$/;
const limit = 64 * 1024;
const reviewNames = new Set(['code-review', 'security-review', 'iso27001-secure-code-review',
  'bdd-skills:bdd-scenario-audit', 'sql-migration-review']);

/** 攔截常見機密格式，不列出命中的內容。 */
function sensitive(text) {
  return /(?:password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie|connectionstring)["']?\s*[:=]\s*\S|-----BEGIN [\w ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-)[\w-]{16,}/i.test(text);
}

/** 限量讀取明確提供的 UTF-8 摘要，拒絕無效位元組及常見機密。 */
export function readSummary() {
  if (process.stdin.isTTY) throw new Error('請由標準輸入提供已去識別化摘要');
  const bytes = Buffer.alloc(limit + 1);
  let size = 0;
  while (size < bytes.length) {
    const count = readSync(0, bytes, size, bytes.length - size, null);
    if (!count) break;
    size += count;
  }
  const notes = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)).trim();
  if (!notes || size > limit || notes.includes('\0') || sensitive(notes)) throw new Error('請提供 64 KiB 內的非空白去識別化摘要');
  return notes;
}

/** 在目前 worktree 的 Git 私有目錄讀取交接，拒絕連結及無法辨識的資料。 */
export function readRecord(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024) throw new Error('交接檔類型或大小異常');
  const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)));
  const snap = record?.snapshot;
  if (record?.version !== 1 || !['repository', 'worktree', 'branch', 'fingerprint'].every(k =>
    typeof snap?.[k] === 'string' && snap[k]) || !digest.test(snap.fingerprint) ||
    typeof record.notes !== 'string' || !record.notes.trim() || Buffer.byteLength(record.notes) > limit ||
    typeof record.savedAt !== 'string' || new Date(record.savedAt).toJSON() !== record.savedAt) {
    throw new Error('交接檔格式不符');
  }
  // 保留現行與舊版快照的既有欄位，不讓額外屬性經由 resume 進入對話。
  const { repository, worktree, branch, fingerprint, head, target, mergeBase, reviews, branchPolicy } = snap;
  const snapshot = { repository, worktree, branch, fingerprint };
  for (const [name, value] of Object.entries({ head, target, mergeBase })) {
    if (typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) snapshot[name] = value;
  }
  if (Array.isArray(reviews)) snapshot.reviews = reviews.filter(name => reviewNames.has(name));
  if (branchPolicy && (branchPolicy.issue === null || (typeof branchPolicy.issue === 'string' && /^\d{1,6}$/.test(branchPolicy.issue))) &&
      typeof branchPolicy.feature === 'boolean' && typeof branchPolicy.hotfix === 'boolean') {
    const { issue, feature, hotfix } = branchPolicy;
    snapshot.branchPolicy = { issue, feature, hotfix };
  }
  return { version: 1, savedAt: record.savedAt, notes: record.notes, snapshot };
}

/** 檢查可能進入會話的摘要及識別資料。 */
export function sensitiveRecord({ notes, snapshot }) {
  return [notes, snapshot.repository, snapshot.worktree, snapshot.branch].some(sensitive);
}

/** 只寫新檔，失敗時清除本次建立的半成品。 */
export function writeNew(path, data) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    try { writeFileSync(fd, data); }
    finally { closeSync(fd); }
  } catch (error) {
    unlinkSync(path);
    throw error;
  }
}

/** 列出現行及歷史交接，不輸出原文、路徑或分支名。只比對現行交接的候選。 */
export function inventory(dir, current) {
  const records = [];
  const prefix = filename + '.archive-';
  for (const name of readdirSync(dir).sort()) {
    if (name !== filename && !name.startsWith(prefix)) continue;
    const active = name === filename;
    const id = active ? 'current' : name.slice(prefix.length);
    const valid = active || /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
    try {
      if (!valid) throw new Error('未知封存格式');
      const { savedAt, snapshot, notes } = readRecord(join(dir, name));
      const issues = [];
      if (current) {
        if (sensitiveRecord({ notes, snapshot })) issues.push('sensitive');
        if (snapshot.repository !== current.repository || snapshot.worktree !== current.worktree) issues.push('foreign');
        if (active && snapshot.branch !== current.branch) issues.push('branch');
        if (active && snapshot.fingerprint !== current.fingerprint) issues.push('changed');
      }
      records.push({ id, savedAt, issues });
    } catch {
      records.push({ id: valid ? id : null, issues: ['invalid'] });
    }
  }
  return { records };
}
