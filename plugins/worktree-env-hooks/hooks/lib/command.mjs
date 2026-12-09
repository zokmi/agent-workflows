// @ts-check
/**
 * 解析 Bash／PowerShell 指令中的 `git worktree remove`，供 guard 與 link hook 共用。
 * 兩種 shell 的跳脫字元不同：Bash 是反斜線，PowerShell 是反引號（反斜線只是路徑分隔字元）。
 */
import { resolve } from 'node:path';

/** @typedef {'bash' | 'powershell'} ShellKind */

/**
 * 依工具名稱判斷指令使用的 shell。
 * @param {string | undefined} toolName hook 輸入的 tool_name
 * @returns {ShellKind}
 */
export function shellOf(toolName) {
  return toolName === 'PowerShell' ? 'powershell' : 'bash';
}

/**
 * 取得 shell 的跳脫字元。
 * @param {ShellKind} shell shell 種類
 */
function escapeChar(shell) {
  return shell === 'powershell' ? '`' : '\\';
}

/**
 * 指令中路徑參數的 pattern：雙引號、單引號，或不含空白與 `;&|()<>`、可用跳脫字元接空白的字串。
 * @param {ShellKind} shell shell 種類
 */
function argPattern(shell) {
  const esc = shell === 'powershell' ? '`' : '\\\\';
  return String.raw`("[^"]+"|'[^']+'|(?:${esc}\s|[^\s;&|()<>])+)`;
}

/**
 * 去除路徑參數的引號與跳脫字元，展開 `~`／`$HOME`，並把 Git Bash 形式（/c/x）轉成 Windows 路徑（C:/x）。
 * @param {string} raw 原始參數
 * @param {ShellKind} [shell] shell 種類，預設 bash
 */
export function normalizePathArg(raw, shell = 'bash') {
  const esc = shell === 'powershell' ? /`(\s)/g : /\\(\s)/g;
  let p = /^["'].*["']$/.test(raw) ? raw.slice(1, -1) : raw.replace(esc, '$1');
  const home = process.env.HOME || process.env.USERPROFILE || '';
  if (home) p = p.replace(/^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE)(?=[\\/]|$)/i, home);
  if (process.platform === 'win32') {
    const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
    if (m) return `${m[1].toUpperCase()}:${m[2] ?? '/'}`;
  }
  return p;
}

/**
 * 判斷字串中指定位置是否落在引號內（略過以該 shell 跳脫字元跳脫的引號；單引號內不跳脫）。
 * @param {string} text 字串
 * @param {number} index 位置
 * @param {ShellKind} [shell] shell 種類，預設 bash
 */
export function isInsideQuotes(text, index, shell = 'bash') {
  const esc = escapeChar(shell);
  /** @type {string | null} */
  let quote = null;
  for (let i = 0; i < index; i++) {
    const ch = text[i];
    if (ch === esc && quote !== "'") {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    }
  }
  return quote !== null;
}

/**
 * 從指令取出所有 `git worktree remove` 的目標路徑；沒有時回傳空陣列。
 * 會處理 `git -C <dir>`（可串接多個）、`git -c k=v` 等全域選項、目標之前出現的
 * `cd`／`Set-Location [-Path]`／`pushd`，並略過出現在引號內的文字（例如 commit 訊息）。
 * @param {string} command Bash 或 PowerShell 指令
 * @param {string} cwd hook 傳入的工作目錄
 * @param {ShellKind} [shell] shell 種類，預設 bash
 * @returns {string[]}
 */
export function parseWorktreeRemove(command, cwd, shell = 'bash') {
  const ARG = argPattern(shell);
  /** @type {string[]} */
  const targets = [];
  const removeRe = new RegExp(
    String.raw`(?:^|[\s;&|(])(?:[^\s;&|()"']*[\\/])?git(?:\.exe)?((?:\s+(?:-C\s+${ARG}|-c\s+\S+|--?[\w-]+(?:=\S+)?))*)\s+worktree\s+remove((?:\s+-{1,2}[a-z-]+)*)\s+${ARG}`,
    'gi',
  );
  const cdRe = new RegExp(
    String.raw`(?:^|[;&|(\n])\s*(?:cd|Set-Location|sl|pushd)(?:\s+-(?:Path|LiteralPath))?\s+${ARG}`,
    'gi',
  );
  const dashCRe = new RegExp(String.raw`-C\s+${ARG}`, 'g');
  for (const m of command.matchAll(removeRe)) {
    // 取指令本身的 git（後接空白），略過路徑前綴中的 git 字樣（如 /opt/git-tools/bin/git）
    const gitIndex = (m.index ?? 0) + m[0].search(/git(?:\.exe)?(?=\s)/i);
    if (isInsideQuotes(command, gitIndex, shell)) continue;
    // 目標之前的 cd 依序決定基準目錄；引號內的 cd 字樣不算
    let base = cwd;
    for (const c of command.slice(0, gitIndex).matchAll(cdRe)) {
      if (!isInsideQuotes(command, c.index ?? 0, shell)) base = resolve(base, normalizePathArg(c[1], shell));
    }
    // git 的多個 -C 依序以前一個為基準
    for (const d of (m[1] ?? '').matchAll(dashCRe)) base = resolve(base, normalizePathArg(d[1], shell));
    targets.push(resolve(base, normalizePathArg(m[4], shell)));
  }
  return targets;
}

/**
 * 判斷指令在引號外是否出現 `worktree remove` 字樣，用來找出 parseWorktreeRemove 解析不了的移除寫法。
 * @param {string} command Bash 或 PowerShell 指令
 * @param {string | undefined} toolName hook 輸入的 tool_name
 */
export function mentionsWorktreeRemove(command, toolName) {
  const shell = shellOf(toolName);
  for (const m of command.matchAll(/\bworktree\s+remove\b/gi)) {
    if (!isInsideQuotes(command, m.index ?? 0, shell)) return true;
  }
  return false;
}

/**
 * 取得 hook 輸入要移除的 worktree 路徑：ExitWorktree remove 為 cwd，Bash／PowerShell 為指令中的目標。
 * 不是移除 worktree 的呼叫時回傳空陣列。
 * @param {Record<string, any>} input hook 輸入
 * @returns {string[]}
 */
export function removalTargets(input) {
  const cwd = input.cwd || process.cwd();
  if (input.tool_name === 'ExitWorktree') return input.tool_input?.action === 'remove' ? [cwd] : [];
  const command = input.tool_input?.command;
  if ((input.tool_name === 'Bash' || input.tool_name === 'PowerShell') && typeof command === 'string') {
    return parseWorktreeRemove(command, cwd, shellOf(input.tool_name));
  }
  return [];
}
