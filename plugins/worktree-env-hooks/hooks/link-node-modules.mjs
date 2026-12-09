// @ts-check
/**
 * 讓 git worktree 內的前端專案共用主 checkout 的 node_modules（Windows 用 junction，其他平台用目錄符號連結）。
 *
 * 規則：
 * - 在主 checkout 往下最多 MAX_DEPTH 層找含 package.json 且有實體 node_modules 的目錄。
 * - repo 根目錄預設不處理（--include-root 才處理）：在 worktree 根目錄執行 npm install 時，
 *   若根目錄是連結，會直接改寫主 checkout 的 node_modules。
 * - 對每個 linked worktree 的相同相對路徑：
 *   - lock 檔與主 checkout 相同、worktree 沒有 node_modules → 建立連結。
 *   - 已連到主 checkout → 不動；斷掉的連結且 lock 相同 → 改指向主 checkout。
 *   - 實體 node_modules 且 lock 相同 → 回報可替換；--replace 才刪除並改為連結。
 *   - lock 不同 → 略過；--force 可無視差異（僅限確認分支只少套件、共同套件版本相同時使用）。
 *
 * 用法：node link-node-modules.mjs [專案路徑...] [--replace] [--force] [--include-root] [--dry-run] [--hook]
 *       --hook：從 stdin 讀 hook JSON 的 cwd，只在有建立或修改連結時輸出，失敗不阻擋。
 *       --restore-pending：只依 worktree-remove-guard 記下的清單還原移除前拆掉的連結（移除被拒或失敗時）。
 *         hook 輸入是工具事件時，只在該呼叫是移除 worktree 時處理，避免並行的其他呼叫提前還原。
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { SEARCH_SKIP as SKIP, git, isEntryPoint, lstatOrNull, readHookInput, resolveRepo, samePath } from './lib/common.mjs';
import { removalTargets } from './lib/command.mjs';
import { restorePending } from './lib/pending.mjs';

/** 往下搜尋 package.json 的最大深度。 */
export const MAX_DEPTH = 6;
/** 依序採用的 lock 檔名稱。 */
const LOCK_FILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml'];

/**
 * @typedef {object} LinkOptions
 * @property {boolean} [replace] 允許刪除 lock 相同的實體 node_modules 並改為連結
 * @property {boolean} [force] 無視 lock 差異
 * @property {boolean} [includeRoot] 也處理 repo 根目錄的 node_modules
 * @property {boolean} [dryRun] 只回報不變更
 */

/**
 * @typedef {object} LinkResult
 * @property {string} main 主 checkout 路徑
 * @property {string[]} linked 新建立的連結
 * @property {string[]} relinked 由斷掉改指向主 checkout 的連結
 * @property {string[]} replaced 由實體目錄改成的連結
 * @property {string[]} replaceable 可用 --replace 替換的實體目錄
 * @property {string[]} lockDiff lock 不同而略過的目錄
 * @property {string[]} other 其他需人工確認的狀況
 */

/**
 * 找出主 checkout 中含 package.json 與實體 node_modules 的目錄（相對路徑，根目錄為空字串）。
 * @param {string} main 主 checkout
 */
export function findPackageDirs(main) {
  /** @type {string[]} */
  const found = [];
  /** @param {string} dir @param {number} depth */
  const walk = (dir, depth) => {
    const nm = lstatOrNull(join(dir, 'node_modules'));
    if (existsSync(join(dir, 'package.json')) && nm?.isDirectory() && !nm.isSymbolicLink()) {
      found.push(relative(main, dir));
    }
    if (depth >= MAX_DEPTH) return;
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory() && !SKIP.has(e.name)) walk(join(dir, e.name), depth + 1);
    }
  };
  walk(main, 0);
  return found;
}

/**
 * 計算目錄內 lock 檔的雜湊（忽略 CRLF／LF 差異）；沒有 lock 檔回傳 null。
 * @param {string} dir 目錄
 */
export function lockHash(dir) {
  for (const name of LOCK_FILES) {
    const p = join(dir, name);
    if (existsSync(p)) {
      const text = readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
      return `${name}:${createHash('sha1').update(text).digest('hex')}`;
    }
  }
  return null;
}

/**
 * 判斷兩個目錄的 lock 檔是否相同（主 checkout 沒有 lock 檔時視為不同）。
 * @param {string} mainDir 主 checkout 目錄
 * @param {string} wtDir worktree 目錄
 */
function sameLock(mainDir, wtDir) {
  const mainLock = lockHash(mainDir);
  return mainLock !== null && mainLock === lockHash(wtDir);
}

/**
 * 建立指向目錄的連結（Windows 為 junction，不需要管理員權限），並確保 git 會忽略它。
 * @param {string} target 目標目錄
 * @param {string} link 連結路徑
 * @param {string} worktree 連結所在的 worktree
 * @param {string} commonDir git common dir
 * @param {string[]} warnings 無法確保忽略時加入警告
 */
function createLink(target, link, worktree, commonDir, warnings) {
  symlinkSync(target, link, 'junction');
  const problem = ensureIgnored(worktree, link, commonDir);
  if (problem) warnings.push(`${link} 可能未被 git 忽略，請勿提交：${problem}`);
}

/**
 * 確保連結被 git 忽略。非 Windows 平台的符號連結不符合 `node_modules/`（結尾斜線只比對目錄）規則，
 * 會變成未追蹤檔案而被誤提交；此時把該路徑寫入共用的 `info/exclude`。
 * @param {string} worktree worktree 路徑
 * @param {string} link 連結路徑
 * @param {string} commonDir git common dir
 * @returns {string | null} 無法確保忽略時回傳原因，成功或已忽略回傳 null
 */
export function ensureIgnored(worktree, link, commonDir) {
  /** 連結目前是否已被 git 忽略。 */
  const ignored = () => git(worktree, ['check-ignore', '-q', '--', link]) !== null;
  try {
    if (ignored()) return null;
    const pattern = '/' + escapeGitignore(relative(worktree, link).split(sep).join('/'));
    const exclude = join(commonDir, 'info', 'exclude');
    const current = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    if (!current.split(/\r?\n/).includes(pattern)) {
      mkdirSync(join(commonDir, 'info'), { recursive: true });
      appendFileSync(exclude, `${current && !current.endsWith('\n') ? '\n' : ''}${pattern}\n`);
    }
    return ignored() ? null : `寫入 ${exclude} 後仍未被忽略`;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * 跳脫 gitignore 規則中的特殊字元（`\ * ? [ ]` 與結尾空白），讓路徑以字面比對。
 * @param {string} path 以 / 分隔的相對路徑
 */
export function escapeGitignore(path) {
  return path.replace(/[\\*?[\]]/g, '\\$&').replace(/ +$/, (spaces) => spaces.replace(/ /g, '\\ '));
}

/**
 * 處理專案所屬 repo 的所有 worktree；非 git 專案或沒有 worktree 時回傳 null。
 * @param {string} start 專案路徑（主 checkout 或任一 worktree）
 * @param {LinkOptions} [options] 選項
 * @returns {LinkResult | null}
 */
export function linkWorktreeNodeModules(start, options = {}) {
  const { replace = false, force = false, includeRoot = false, dryRun = false } = options;
  const repo = resolveRepo(start);
  if (!repo || repo.worktrees.length === 0) return null;
  const { main, worktrees, commonDir } = repo;
  /** @type {LinkResult} */
  const result = { main, linked: [], relinked: [], replaced: [], replaceable: [], lockDiff: [], other: [] };
  const pkgDirs = findPackageDirs(main).filter((rel) => includeRoot || rel !== '');

  for (const wt of worktrees) {
    for (const rel of pkgDirs) {
      const wtDir = join(wt, rel);
      if (!existsSync(join(wtDir, 'package.json'))) continue;
      const mainDir = join(main, rel);
      const target = join(mainDir, 'node_modules');
      const link = join(wtDir, 'node_modules');
      const label = relative(main, link);
      const st = lstatOrNull(link);

      if (st?.isSymbolicLink()) {
        let dest = '';
        try {
          dest = resolve(wtDir, readlinkSync(link));
        } catch {
          // 無法讀取連結目標時視為斷掉
        }
        if (dest && samePath(dest, target)) continue;
        if (dest && existsSync(dest)) {
          result.other.push(`${label} 已是連結，但指向 ${dest}`);
          continue;
        }
        if (!force && !sameLock(mainDir, wtDir)) {
          result.other.push(`${label} 是斷掉的連結（${dest || '未知位置'}），lock 與主 checkout 不同，未修復`);
          continue;
        }
        if (!dryRun) {
          unlinkSync(link);
          createLink(target, link, wt, commonDir, result.other);
        }
        result.relinked.push(label);
        continue;
      }

      if (!force && !sameLock(mainDir, wtDir)) {
        result.lockDiff.push(label);
        continue;
      }

      if (st) {
        if (!replace) {
          result.replaceable.push(label);
          continue;
        }
        if (!dryRun) {
          rmSync(link, { recursive: true, force: true });
          createLink(target, link, wt, commonDir, result.other);
        }
        result.replaced.push(label);
        continue;
      }

      if (!dryRun) createLink(target, link, wt, commonDir, result.other);
      result.linked.push(label);
    }
  }
  return result;
}

/**
 * 將處理結果整理成文字；沒有任何項目時回傳空字串。
 * @param {LinkResult} r 處理結果
 * @param {boolean} dryRun 是否為預覽
 */
export function formatResult(r, dryRun) {
  const prefix = dryRun ? '[dry-run] ' : '';
  /** @type {string[]} */
  const lines = [];
  /** @param {string} title @param {string[]} items */
  const add = (title, items) => {
    if (items.length) lines.push(`${prefix}${title}：\n${items.map((i) => `  - ${i}`).join('\n')}`);
  };
  add('已建立連結', r.linked);
  add('斷掉的連結已改指向主 checkout', r.relinked);
  add('實體目錄已改為連結', r.replaced);
  add('實體 node_modules、lock 相同，可加 --replace 改為連結', r.replaceable);
  add('lock 與主 checkout 不同，未連結（需自行 npm ci，或確認只少套件後加 --force）', r.lockDiff);
  add('其他', r.other);
  return lines.length ? `[${r.main}]\n${lines.join('\n')}` : '';
}

/**
 * 判斷 hook 輸入是否為移除 worktree 的工具呼叫（ExitWorktree remove，或指令含 git worktree remove）。
 * @param {Record<string, any>} input hook 輸入
 */
export function isWorktreeRemoval(input) {
  return removalTargets(input).length > 0;
}

/**
 * 命令列進入點。
 * @param {string[]} argv 參數
 */
function main(argv) {
  const hook = argv.includes('--hook');
  /** @type {LinkOptions} */
  const options = {
    replace: argv.includes('--replace'),
    force: argv.includes('--force'),
    includeRoot: argv.includes('--include-root'),
    dryRun: argv.includes('--dry-run'),
  };
  const input = hook ? readHookInput() : {};
  if (argv.includes('--restore-pending')) {
    // 工具事件只處理移除 worktree 的呼叫；UserPromptSubmit 等非工具事件沒有 tool_name，一律處理
    const targets = input.tool_name ? removalTargets(input) : null;
    if (targets && targets.length === 0) return;
    const restored = restorePending(input.session_id, targets);
    if (restored.length) console.log(['已還原移除前拆除的 node_modules 連結：', ...restored.map((l) => '  - ' + l)].join('\n'));
    return;
  }
  const positional = argv.filter((a) => !a.startsWith('--'));
  // hook 的 cwd 可能是剛被移除的 worktree，已不存在時改用專案目錄
  const hookCwd = input.cwd && existsSync(input.cwd) ? input.cwd : null;
  const starts = positional.length ? positional : [hookCwd || process.env.CLAUDE_PROJECT_DIR || process.cwd()];
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const outputs = [];
  for (const start of starts) {
    const r = linkWorktreeNodeModules(start, options);
    if (!r || seen.has(r.main.toLowerCase())) continue;
    seen.add(r.main.toLowerCase());
    // hook 模式只在真的建立或修改連結時輸出，避免每次開 session 都洗版
    if (hook && r.linked.length + r.relinked.length + r.replaced.length === 0) continue;
    const text = formatResult(r, Boolean(options.dryRun));
    if (text) outputs.push(text);
  }
  if (outputs.length) console.log(outputs.join('\n\n'));
  else if (!hook) console.log('沒有需要處理的 worktree node_modules。');
}

if (isEntryPoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  try {
    main(argv);
  } catch (e) {
    console.error(`link-node-modules 執行失敗：${e instanceof Error ? e.message : e}`);
    process.exit(argv.includes('--hook') ? 0 : 1);
  }
}
