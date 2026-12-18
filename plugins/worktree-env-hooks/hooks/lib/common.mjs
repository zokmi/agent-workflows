// @ts-check
/**
 * worktree-env-hooks 共用工具：Git 查詢、目錄列舉、路徑比較與 hook 輸入解析。
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 往下搜尋時略過的目錄名稱（建置輸出、套件與 IDE 目錄；.claude 底下是 worktree 本身）。 */
export const SEARCH_SKIP = new Set([
  'node_modules', '.git', '.claude', 'bin', 'obj', 'dist', 'packages', '.vs', '.idea', 'coverage', '.angular',
]);

/**
 * 由 git common dir 推得主 checkout；bare repo 或 submodule（common dir 不是 `.git`）時回傳 null。
 * @param {string} commonDir `git rev-parse --git-common-dir` 的絕對路徑
 */
export function mainFromCommonDir(commonDir) {
  return basename(commonDir).toLowerCase() === '.git' ? resolve(dirname(commonDir)) : null;
}

/**
 * 執行 git 並回傳去尾空白的 stdout；失敗或逾時回傳 null。
 * @param {string} cwd 執行目錄
 * @param {string[]} args git 參數
 * @returns {string | null}
 */
export function git(cwd, args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10000,
    }).trim();
  } catch {
    return null;
  }
}

/**
 * 安全列出子目錄的完整路徑；目錄不存在或無法讀取時回傳空陣列。不會跟隨連結進入。
 * @param {string} dir 目錄
 * @returns {string[]}
 */
export function listDirs(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => resolve(dir, d.name));
  } catch {
    return [];
  }
}

/**
 * 安全取得 lstat；路徑不存在時回傳 null。
 * @param {string} p 路徑
 */
export function lstatOrNull(p) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

/**
 * 比較兩個路徑是否相同（Windows 不分大小寫）。
 * @param {string} a 路徑一
 * @param {string} b 路徑二
 */
export function samePath(a, b) {
  const x = resolve(a);
  const y = resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/**
 * 取得路徑所屬 repo 的主 checkout 與所有 linked worktree；非 git 目錄、bare repo 或 submodule 回傳 null。
 * @param {string} start repo 內任一路徑（主 checkout 或 worktree）
 * @returns {{ main: string, worktrees: string[], commonDir: string } | null}
 */
export function resolveRepo(start) {
  const common = git(start, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common) return null;
  const main = mainFromCommonDir(common);
  if (!main) return null;
  const list = git(start, ['worktree', 'list', '--porcelain']) ?? '';
  const worktrees = list
    .split(/\r?\n/)
    .filter((line) => line.startsWith('worktree '))
    .map((line) => resolve(line.slice('worktree '.length).trim()))
    .filter((p) => !samePath(p, main) && lstatOrNull(p)?.isDirectory());
  return { main, worktrees, commonDir: resolve(common) };
}

/**
 * 讀取 hook 從 stdin 傳入的 JSON；解析失敗回傳空物件。
 * @returns {Record<string, any>}
 */
export function readHookInput() {
  try {
    return JSON.parse(readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

/**
 * 判斷模組是否為直接執行的進入點。經 junction 或符號連結啟動時，
 * argv 可能保留連結路徑，而模組 URL 已指向實體檔案，因此先解析兩邊的實體路徑。
 * @param {string} metaUrl 呼叫端的 import.meta.url
 */
export function isEntryPoint(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return samePath(realpathSync.native(process.argv[1]), realpathSync.native(fileURLToPath(metaUrl)));
  } catch {
    return false;
  }
}
