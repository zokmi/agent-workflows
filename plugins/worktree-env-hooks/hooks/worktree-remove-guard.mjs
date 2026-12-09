// @ts-check
/**
 * Claude Code PreToolUse hook：移除 worktree 前的防護。
 * - 觸發點：ExitWorktree（action=remove）、Bash／PowerShell 指令含 `git worktree remove`。
 * - 先檢查被 git 忽略的 .bdd/、.superpowers/ 工作檔：主 checkout 不存在或大小不同時以 exit 2 擋下，連結保持不動。
 * - 放行時才拆除 worktree 內的 node_modules 連結（只移除連結），避免移除時順著連結刪掉主 checkout 的套件。
 *   拆除前把原目標記入 session 的待還原清單，移除被拒或失敗時由 link-node-modules.mjs --restore-pending 補回。
 * - 檢查本身出錯時一律放行（只在 stderr 留訊息），不阻擋正常作業。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readlinkSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mentionsWorktreeRemove, removalTargets } from './lib/command.mjs';
import { SEARCH_SKIP, git, isEntryPoint, lstatOrNull, mainFromCommonDir, readHookInput, samePath } from './lib/common.mjs';
import { recordPending } from './lib/pending.mjs';

export { normalizePathArg, parseWorktreeRemove } from './lib/command.mjs';

/** 需要保護、被 git 忽略的工作檔目錄。 */
export const PROTECTED_DIRS = ['.bdd', '.superpowers'];
/** 尋找 node_modules 連結的最大深度。 */
const MAX_DEPTH = 6;
/**
 * 取得路徑所屬 linked worktree 的根目錄與主 checkout。路徑可以是 worktree 內的子目錄；
 * 不是 linked worktree、bare repo 或無法判斷時回傳 null。
 * @param {string} path worktree 或其子目錄
 * @returns {{ root: string, main: string } | null}
 */
export function resolveWorktree(path) {
  if (!existsSync(path)) return null;
  const root = git(path, ['rev-parse', '--show-toplevel']);
  const commonDir = git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!root || !commonDir) return null;
  const main = mainFromCommonDir(commonDir);
  return !main || samePath(main, root) ? null : { root: resolve(root), main };
}

/**
 * 取得 linked worktree 對應的主 checkout；不是 linked worktree、bare repo 或無法判斷時回傳 null。
 * @param {string} worktree worktree 或其子目錄
 */
export function mainCheckoutOf(worktree) {
  return resolveWorktree(worktree)?.main ?? null;
}

/**
 * 拆除 worktree 內所有 node_modules 連結（只移除連結本身，不動目標）。
 * 拆除前先把連結與原目標寫入待還原清單。
 * @param {string} worktree worktree 路徑
 * @param {string} [sessionId] hook 輸入的 session_id，用來分開各 session 的待還原清單
 * @returns {string[]} 已拆除的連結
 */
export function unlinkNodeModulesLinks(worktree, sessionId) {
  /** @type {import('./lib/pending.mjs').UnlinkedLink[]} */
  const links = [];
  /** @param {string} dir @param {number} depth */
  const walk = (dir, depth) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.name === 'node_modules') {
        if (lstatOrNull(p)?.isSymbolicLink()) {
          try {
            links.push({ link: p, target: resolve(dir, readlinkSync(p)) });
          } catch (err) {
            process.stderr.write(`讀取連結失敗 ${p}：${err instanceof Error ? err.message : err}
`);
          }
        }
        continue; // 實體 node_modules 不往下走
      }
      if (e.isDirectory() && !SEARCH_SKIP.has(e.name) && depth < MAX_DEPTH) walk(p, depth + 1);
    }
  };
  walk(worktree, 0);
  recordPending(sessionId, worktree, links);
  /** @type {string[]} */
  const removed = [];
  for (const { link } of links) {
    try {
      unlinkSync(link);
      removed.push(link);
    } catch (err) {
      process.stderr.write(`拆除連結失敗 ${link}：${err instanceof Error ? err.message : err}
`);
    }
  }
  return removed;
}

/**
 * 找出 worktree 內被忽略、且主 checkout 沒有相同檔案的工作檔（相對路徑）。
 * 使用 `-z` 輸出，非 ASCII 檔名不會被轉成八進位跳脫字元。
 * @param {string} worktree worktree 路徑
 * @param {string} main 主 checkout 路徑
 * @returns {string[] | null} 無法判斷時回傳 null
 */
export function findUnsavedIgnored(worktree, main) {
  let out;
  try {
    out = execFileSync(
      'git',
      // 目標路徑來自指令（尚未經使用者核准），停用 fsmonitor 等會執行 repo 設定指令的功能
      [
        '-c', 'core.fsmonitor=false',
        '-c', 'core.untrackedCache=false',
        '-C', worktree, 'status', '--porcelain', '-z', '--ignored', '-uall', '--', ...PROTECTED_DIRS,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 },
    );
  } catch {
    return null;
  }
  return out
    .split('\0')
    .filter((entry) => entry.startsWith('!! '))
    .map((entry) => entry.slice(3))
    .filter((rel) => {
      const src = join(worktree, rel);
      const dst = join(main, rel);
      try {
        if (!statSync(src).isFile()) return false;
        return !existsSync(dst) || statSync(dst).size !== statSync(src).size;
      } catch {
        return false;
      }
    });
}

/**
 * 輸出 PreToolUse 的 ask 決定，交由使用者確認。
 * @param {string} reason 說明
 */
function askUser(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason },
    }),
  );
}

/**
 * 依 hook 輸入執行防護，回傳 exit code（0 放行、2 擋下）。
 * 指令中的移除目標無法解析成既有路徑時，輸出 ask 請使用者確認，不靜默放行。
 * @param {Record<string, any>} input hook 輸入
 */
export function runGuard(input) {
  const targets = removalTargets(input);
  const command = input.tool_input?.command;
  // 指令看得出要移除 worktree、卻解析不出目標（例如 git 全路徑含空白、帶空白的 -c 值）時交由使用者確認
  if (targets.length === 0 && typeof command === 'string' && mentionsWorktreeRemove(command, input.tool_name)) {
    askUser(
      'worktree-remove-guard 看得出指令要移除 worktree，但解析不出目標，未能檢查 .bdd／.superpowers 工作檔與 node_modules 連結。' +
        '請確認後再執行，或改寫成 git worktree remove <路徑>。',
    );
    return 0;
  }
  /** @type {{ target: string, main: string }[]} */
  const worktrees = [];
  /** @type {string[]} */
  const unresolved = [];
  for (const path of targets) {
    if (!existsSync(path)) {
      unresolved.push(path);
      continue;
    }
    const wt = resolveWorktree(path);
    // 以 worktree 根目錄為準，cwd 落在子目錄時也能完整檢查；不是 linked worktree 的目標不處理
    if (wt && !worktrees.some((w) => samePath(w.target, wt.root))) worktrees.push({ target: wt.root, main: wt.main });
  }

  // 先檢查工作檔；任一 worktree 需擋下時，全部連結都保持不動
  for (const { target, main } of worktrees) {
    const missing = findUnsavedIgnored(target, main);
    if (!missing || missing.length === 0) continue;
    const list = missing.slice(0, 30).map((f) => `  - ${f}`).join('\n');
    const more = missing.length > 30 ? `\n  …另有 ${missing.length - 30} 個檔案` : '';
    process.stderr.write(
      `已擋下移除 worktree：${target}\n` +
        `以下被 git 忽略的工作檔在主 checkout（${main}）不存在或內容不同，移除後會永久遺失：\n` +
        `${list}${more}\n` +
        '請先把需要保留的檔案複製到主 checkout 對應路徑（或確認可丟棄後刪除它們），再重新移除。',
    );
    return 2;
  }

  if (unresolved.length) {
    // 使用者可能拒絕，此時不先拆連結，避免拒絕後同一輪的測試找不到套件
    askUser(
      `worktree-remove-guard 無法解析移除目標（${unresolved.join('、')}），未能檢查 .bdd／.superpowers 工作檔，也未拆除 node_modules 連結。` +
        '請確認目標正確，必要時改用絕對路徑後重試。',
    );
    return 0;
  }

  for (const { target } of worktrees) {
    const unlinked = unlinkNodeModulesLinks(target, input.session_id);
    if (unlinked.length) {
      process.stderr.write(
        `已先拆除 ${target} 內 ${unlinked.length} 個 node_modules 連結（主 checkout 套件不受影響；移除未成功時會自動還原）\n`,
      );
    }
  }
  return 0;
}

if (isEntryPoint(import.meta.url)) {
  try {
    process.exit(runGuard(readHookInput()));
  } catch (e) {
    process.stderr.write(`worktree-remove-guard 檢查失敗，略過：${e instanceof Error ? e.message : e}\n`);
    process.exit(0);
  }
}
