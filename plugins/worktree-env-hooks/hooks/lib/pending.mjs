// @ts-check
/**
 * guard 移除前拆掉的 node_modules 連結清單。移除被拒或失敗時，依清單把連結還原成原本的目標。
 * 每個 session 一個目錄、每個 worktree 一個檔案（以暫存檔加 rename 寫入），並行移除不同 worktree 時互不覆蓋。
 * 位置預設在使用者私有的 ~/.claude/worktree-env-hooks（權限 0700），避免共用暫存目錄被他人竄改；
 * 可用 `WORKTREE_ENV_HOOKS_STATE_DIR` 改位置（測試用）。還原前只接受 worktree 內、名為 node_modules 的連結。
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { lstatOrNull, samePath } from './common.mjs';

/**
 * 被拆除的連結。
 * @typedef {object} UnlinkedLink
 * @property {string} link 連結路徑
 * @property {string} target 連結原本指向的目錄
 */

/**
 * 取得 session 的待還原清單目錄。
 * @param {string | undefined} sessionId hook 輸入的 session_id
 */
export function pendingDir(sessionId) {
  const root = process.env.WORKTREE_ENV_HOOKS_STATE_DIR || join(homedir(), '.claude', 'worktree-env-hooks');
  return join(root, `pending-${String(sessionId || 'default').replace(/[^\w.-]/g, '_')}`);
}

/**
 * 取得 worktree 在清單目錄中的檔名。
 * @param {string} worktree worktree 根目錄
 */
function fileNameOf(worktree) {
  const key = process.platform === 'win32' ? worktree.toLowerCase() : worktree;
  return `${createHash('sha1').update(key).digest('hex').slice(0, 16)}.json`;
}

/**
 * 以暫存檔加 rename 原子寫入清單檔。
 * @param {string} file 清單檔
 * @param {{ worktree: string, links: UnlinkedLink[] }} data 內容
 */
function writeAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * 讀取清單檔；格式錯誤時回傳 null。
 * @param {string} file 清單檔
 * @returns {{ worktree: string, links: UnlinkedLink[] } | null}
 */
function readEntry(file) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof data?.worktree !== 'string' || !Array.isArray(data.links)) return null;
    const links = data.links.filter(
      /** @param {any} e */ (e) => typeof e?.link === 'string' && typeof e?.target === 'string',
    );
    return { worktree: data.worktree, links };
  } catch {
    return null;
  }
}

/**
 * 記下 worktree 即將拆除的連結，與同一 worktree 先前未還原的項目合併。
 * @param {string | undefined} sessionId hook 輸入的 session_id
 * @param {string} worktree worktree 根目錄
 * @param {UnlinkedLink[]} links 連結
 */
export function recordPending(sessionId, worktree, links) {
  if (!links.length) return;
  const file = join(pendingDir(sessionId), fileNameOf(worktree));
  const prev = existsSync(file) ? (readEntry(file)?.links ?? []) : [];
  writeAtomic(file, { worktree, links: [...prev, ...links] });
}

/**
 * 判斷路徑是否等於 worktree 根目錄或位於其下。
 * @param {string} path 路徑
 * @param {string} worktree worktree 根目錄
 */
function isWithin(path, worktree) {
  if (samePath(path, worktree)) return true;
  const prefix = worktree.endsWith(sep) ? worktree : worktree + sep;
  return process.platform === 'win32' ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix);
}

/**
 * 比對還原目標時展開路徑別名（如 Windows 8.3 短路徑）。目錄無法解析時回傳 null。
 * @param {string} path worktree 或其子目錄的路徑
 */
function canonicalRemovalPath(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/**
 * 依清單補回連結。指定 targets 時只處理這些路徑所屬 worktree 的清單，避免把並行移除中的其他 worktree 提前還原。
 * 連結所在目錄已不存在（worktree 已移除）、路徑已有東西或原目標不存在時略過；
 * 還原失敗的項目寫回清單，其餘清單檔刪除。
 * @param {string | undefined} sessionId hook 輸入的 session_id
 * @param {string[] | null} targets 本次移除的目標；null 表示處理全部清單
 * @returns {string[]} 已還原的連結
 */
export function restorePending(sessionId, targets) {
  const dir = pendingDir(sessionId);
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  /** @type {string[]} */
  const restored = [];
  const removalPaths = targets?.map((path) => ({ path, canonical: canonicalRemovalPath(path) }));
  for (const name of names) {
    const file = join(dir, name);
    const entry = readEntry(file);
    if (!entry) {
      rmSync(file, { force: true });
      continue;
    }
    if (removalPaths) {
      const canonicalWorktree = canonicalRemovalPath(entry.worktree);
      // 任一目錄已移除時，兩邊都保留原本的路徑表示，避免混用長短路徑。
      const matchesTarget = removalPaths.some(({ path, canonical }) => canonical && canonicalWorktree
        ? isWithin(canonical, canonicalWorktree)
        : isWithin(path, entry.worktree));
      if (!matchesTarget) continue;
    }
    /** @type {UnlinkedLink[]} */
    const failed = [];
    for (const item of entry.links) {
      // 只還原 worktree 內指向 node_modules 的連結，清單內容被竄改時不會建立任意連結
      const valid =
        basename(item.link) === 'node_modules' &&
        basename(item.target) === 'node_modules' &&
        isWithin(item.link, entry.worktree) &&
        !samePath(item.link, entry.worktree);
      if (!valid) continue;
      if (!existsSync(dirname(item.link)) || lstatOrNull(item.link) || !existsSync(item.target)) continue;
      try {
        symlinkSync(item.target, item.link, 'junction');
        restored.push(item.link);
      } catch (err) {
        failed.push(item);
        process.stderr.write(`還原連結失敗 ${item.link}：${err instanceof Error ? err.message : err}\n`);
      }
    }
    if (failed.length) writeAtomic(file, { worktree: entry.worktree, links: failed });
    else rmSync(file, { force: true });
  }
  return restored;
}
