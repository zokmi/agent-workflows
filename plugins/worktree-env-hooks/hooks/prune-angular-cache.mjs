// @ts-check
/**
 * 修剪 Angular `ng test`（Karma／webpack）留下的 angular-webpack 持久快取。
 *
 * Angular 的 webpack 快取名稱包含專案絕對路徑與 build options（含 --include），
 * 每個 worktree、每種測試範圍都會各自產生一組且不會自動清除；改指向共用資料夾也無法去重，
 * 因此定期刪除久未使用的快取組。
 *
 * 範圍：專案所屬 repo 的主 checkout 與所有 worktree，往下最多 MAX_DEPTH 層的
 *       `.angular/cache/{版本}/angular-webpack/{hash}`。
 * 判定：快取組內所有檔案的最新修改時間早於 N 天才刪除（預設 3 天）。
 *
 * 用法：node prune-angular-cache.mjs [專案路徑...] [--days N] [--dry-run]
 *       天數也可用環境變數 ANGULAR_WEBPACK_CACHE_MAX_AGE_DAYS 指定。
 */
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { isEntryPoint, listDirs, lstatOrNull, resolveRepo } from './lib/common.mjs';

/**
 * 判斷路徑是實體目錄（不是符號連結或 junction）。
 * @param {string} path 路徑
 */
function isRealDir(path) {
  const st = lstatOrNull(path);
  return Boolean(st && st.isDirectory() && !st.isSymbolicLink());
}

/** 在 checkout 內尋找 .angular 目錄的最大深度。 */
export const MAX_DEPTH = 6;
/** 搜尋時略過的目錄名稱（worktree 由 git 清單提供，不從 .claude 往下找）。 */
const SKIP = new Set(['node_modules', '.git', '.claude', 'bin', 'obj', 'dist', 'packages', '.vs', '.idea', 'coverage']);
/** 預設保留天數。 */
export const DEFAULT_DAYS = 3;

/**
 * 遞迴取得目錄內所有項目（含目錄本身）的最新修改時間（毫秒）；不跟隨連結。
 * @param {string} dir 目錄
 */
export function latestMtime(dir) {
  let latest = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = /** @type {string} */ (stack.pop());
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      continue;
    }
    latest = Math.max(latest, st.mtimeMs);
    if (st.isDirectory()) {
      try {
        for (const name of readdirSync(cur)) stack.push(join(cur, name));
      } catch {
        // 無法讀取就略過
      }
    }
  }
  return latest;
}

/**
 * 找出 checkout 內所有 angular-webpack 快取組目錄。
 * @param {string} checkout checkout 路徑
 */
export function findCacheGroups(checkout) {
  /** @type {string[]} */
  const groups = [];
  /** @param {string} dir @param {number} depth */
  const walk = (dir, depth) => {
    for (const sub of listDirs(dir)) {
      const name = basename(sub);
      if (name === '.angular') {
        // cache 與 angular-webpack 是直接組出的路徑，必須確認是實體目錄，避免順著 repo 內的連結刪到外部目錄
        const cache = join(sub, 'cache');
        if (!isRealDir(cache)) continue;
        for (const ver of listDirs(cache)) {
          const webpack = join(ver, 'angular-webpack');
          if (isRealDir(webpack)) groups.push(...listDirs(webpack));
        }
      } else if (depth < MAX_DEPTH && !SKIP.has(name)) {
        walk(sub, depth + 1);
      }
    }
  };
  walk(checkout, 1);
  return groups;
}

/**
 * 修剪指定專案（含其 worktree）中過期的快取組。
 * @param {string[]} roots 專案路徑
 * @param {{ days?: number, dryRun?: boolean, now?: number }} [options] 選項
 * @returns {{ removed: string[], kept: number, failed: string[] }}
 */
export function pruneAngularCache(roots, options = {}) {
  const { days = DEFAULT_DAYS, dryRun = false, now = Date.now() } = options;
  if (!Number.isFinite(days) || days <= 0) throw new Error(`無效的天數：${days}`);
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  /** @type {Set<string>} */
  const checkouts = new Set();
  for (const root of roots) {
    const repo = resolveRepo(root);
    if (repo) [repo.main, ...repo.worktrees].forEach((p) => checkouts.add(p));
    else checkouts.add(resolve(root));
  }
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const removed = [];
  /** @type {string[]} */
  const failed = [];
  let kept = 0;
  for (const checkout of checkouts) {
    for (const group of findCacheGroups(checkout)) {
      const key = group.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (latestMtime(group) >= cutoff) {
        kept++;
        continue;
      }
      if (!dryRun) {
        try {
          rmSync(group, { recursive: true, force: true });
        } catch (e) {
          failed.push(`${group}：${e instanceof Error ? e.message : e}`);
          continue;
        }
      }
      removed.push(group);
    }
  }
  return { removed, kept, failed };
}

if (isEntryPoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const daysIdx = argv.indexOf('--days');
  const days = Number(daysIdx >= 0 ? argv[daysIdx + 1] : process.env.ANGULAR_WEBPACK_CACHE_MAX_AGE_DAYS || DEFAULT_DAYS);
  const dryRun = argv.includes('--dry-run');
  const roots = argv.filter((a, i) => !a.startsWith('--') && !(daysIdx >= 0 && i === daysIdx + 1));
  try {
    const r = pruneAngularCache(roots.length ? roots : [process.env.CLAUDE_PROJECT_DIR || process.cwd()], { days, dryRun });
    if (dryRun) r.removed.forEach((g) => console.log(`[dry-run] 會刪除 ${g}`));
    r.failed.forEach((f) => console.error(`刪除失敗 ${f}`));
    console.log(`angular-webpack 快取修剪：${dryRun ? '預計刪除' : '已刪除'} ${r.removed.length} 組，保留 ${r.kept} 組（門檻 ${days} 天）`);
  } catch (e) {
    console.error(`prune-angular-cache 執行失敗：${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
