// @ts-check
/**
 * 審查把關 hooks 共用的 stdin、git 與輸出工具。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { powerShellGit } from './powershell.mjs';

/**
 * git 與子命令之間可出現的全域選項（-C 目錄、-c 設定、--no-pager、--git-dir=… 等）的正規式片段。
 * 用於組合 commit／push 的比對，避免 `git -c x=y commit` 這類寫法繞過檢查。
 */
export const GIT_GLOBAL_OPTIONS = String.raw`(?:(?:-C|-c)\s+(?:"[^"]+"|'[^']+'|\S+)\s+|--[\w-]+(?:=(?:"[^"]+"|'[^']+'|\S+))?\s+)*`;

/**
 * 從 git 全域選項字串取出第一個 -C 的原始參數；沒有回傳 null。
 * @param {string|undefined|null} options 比對到的全域選項字串
 * @returns {string|null}
 */
export function gitDirFromOptions(options) {
  const m = /(?:^|\s)-C\s+("[^"]+"|'[^']+'|\S+)/.exec(options || '');
  return m ? m[1] : null;
}

/**
 * 讀取 stdin 全部內容；讀不到回傳空字串。
 * @returns {string}
 */
export function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/**
 * 解析 hook 的 stdin JSON；格式錯誤回傳 null。
 * @returns {Record<string, any>|null}
 */
export function readHookInput() {
  try {
    const value = JSON.parse(readStdin() || '{}');
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/**
 * 取得目前分支名稱；失敗回傳 null。用 branch --show-current，尚無 commit 的分支也能取得名稱。
 * @param {string} cwd 執行目錄
 * @returns {string|null}
 */
export function currentBranch(cwd) {
  // 從家目錄啟動，避免 Windows 優先執行待審專案內的 git.exe。
  const r = spawnSync('git', ['-C', resolve(cwd), 'branch', '--show-current'], {
    cwd: homedir(), windowsHide: true, encoding: 'utf8',
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * 把 git -C 的參數（可能含引號、相對路徑）解析成絕對目錄；沒有 -C 時回傳 cwd。
 * @param {string|string[]|undefined|null} raw Bash 原始目錄或 PowerShell 已解碼的逐層目錄
 * @param {string} cwd hook 輸入的工作目錄
 * @returns {string} 用來查分支的目錄
 */
export function resolveGitDir(raw, cwd) {
  if (Array.isArray(raw)) return resolve(cwd,...raw);
  if (!raw) return cwd;
  if (/^~(?:\/|$)/.test(raw)) return resolve(homedir(), '.' + raw.slice(1));
  return resolve(cwd, raw.replace(/^["']|["']$/g, ''));
}

/**
 * 輸出 PreToolUse 決策 JSON。
 * @param {'ask'|'deny'|null} decision 權限決策；null 表示不介入、只附加說明
 * @param {string} message 原因或提醒
 */
export function emitPreToolUse(decision, message) {
  /** @type {{hookEventName: 'PreToolUse', permissionDecision?: string, permissionDecisionReason?: string, additionalContext?: string}} */
  const out = { hookEventName: 'PreToolUse' };
  if (decision) {
    out.permissionDecision = decision;
    out.permissionDecisionReason = message;
  } else {
    out.additionalContext = message;
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: out }));
}

/**
 * 判斷模組是否為直接執行的入口（而非被測試 import）。
 * 兩邊都取 realpath 再比較：插件目錄經 junction／符號連結或 8.3 短路徑載入時，import.meta.url 已是實體路徑而 argv[1] 不是。
 * @param {string} moduleUrl import.meta.url
 * @returns {boolean}
 */
export function isEntryPoint(moduleUrl) {
  if (!process.argv[1]) return false;
  try {
    const self = realpathSync.native(fileURLToPath(moduleUrl));
    const entry = realpathSync.native(resolve(process.argv[1]));
    return process.platform === 'win32' ? self.toLowerCase() === entry.toLowerCase() : self === entry;
  } catch {
    return false;
  }
}

/**
 * 執行 hook 主程式；任何例外都只寫 stderr 並放行，避免 hook 故障擋住工作。
 * @param {string} name hook 名稱
 * @param {() => void} main 主程式
 */
export function runSafely(name, main) {
  try {
    main();
  } catch (e) {
    process.stderr.write(`[${name}] 檢查失敗，放行：${e instanceof Error ? e.message : String(e)}\n`);
  }
}

/**
 * 依工具逐段取出 Git 子命令，PowerShell 保留已解碼的參數邊界。
 * @param {string} command 工具指令
 * @param {'commit'|'push'} action 要尋找的子命令
 * @param {string} [toolName] 缺省時相容既有 Bash 事件
 */
export function gitCommands(command, action, toolName='Bash') {
  if (toolName === 'PowerShell') {
    return powerShellGit(command,action).map(({cwdParts,unknownRepo,skip,words}) =>
      ({dir:unknownRepo ? undefined : cwdParts,skip,args:words}));
  }
  const pattern = new RegExp('^\\s*((?:\\w+=\\S*\\s+)*)git\\s+(' + GIT_GLOBAL_OPTIONS + ')' + action + '(?=\\s|$)');
  const commands = [];
  let start = 0;
  let quote = '';
  for (let i = 0; i <= command.length; i++) {
    const ch = command[i];
    if (ch === '\\' && quote !== "'") {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    const comment = ch === '#' && (i === start || /\s/.test(command[i - 1]));
    if (!comment && ch && !';&|()\n'.includes(ch)) continue;
    const segment = command.slice(start, i);
    if (comment) {
      const newline = command.indexOf('\n', i);
      i = newline < 0 ? command.length : newline;
    }
    start = i + 1;
    const match = pattern.exec(segment);
    if (match) commands.push({
      dir: gitDirFromOptions(match[2]),
      skip: /(?:^|\s)SKIP_REVIEW_GATE=1\s/.test(match[1]),
      args: segment.slice(match[0].length),
    });
  }
  return commands;
}
