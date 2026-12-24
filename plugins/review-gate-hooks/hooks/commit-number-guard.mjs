// @ts-check
/**
 * Claude Code PreToolUse hook：git commit 前檢查訊息開頭的單號是否與分支編號一致。
 * - 分支編號：分支名稱最後一段為 1～6 位數字（可帶 # 及 - 或 _ 說明），例如 `93471`、`feature/#93471`、`hotfix/6584`；
 *   release/20261008 這類日期（8 位數）不視為單號
 * - 分支有編號、訊息開頭單號不同或沒有單號 → ask，請使用者確認（例如 feature/6271 上刻意用 #6290）
 * - 分支沒有編號（release/*、main、detached HEAD）：訊息有單號就放行並提醒確認；沒有單號 → ask
 * - 解析不到訊息（-F、--no-edit、合併時開編輯器等）一律放行；hook 本身出錯也放行
 */
import { branchPolicy } from './lib/branch.mjs';
import {
  currentBranch, emitPreToolUse, gitCommands, isEntryPoint, readHookInput, resolveGitDir, runSafely,
} from './lib/common.mjs';

/**
 * 從分支名稱取出單號，沿用交付審查的解析規則。
 * @param {string|null} branch 分支名稱
 * @returns {string|null} 單號；沒有回傳 null
 */
export function branchNumber(branch) {
  return branchPolicy(branch).issue;
}

/**
 * 從 git commit 指令取出訊息第一行；支援 -m "…"、-am "…"、--message=…、-m "$(cat <<'EOF' … EOF)"。
 * @param {string} command Bash 指令
 * @returns {string|null} 訊息第一行；解析不到回傳 null
 */
export function commitSubject(command) {
  return subjectFromArgs(gitCommands(command, 'commit')[0]?.args || '');
}

/**
 * 解析單一 commit 的訊息首行。
 * @param {string|{value:string,dynamic:boolean}[]} args Bash 原文或 PowerShell 參數
 */
function subjectFromArgs(args) {
  if (Array.isArray(args)) {
    for (const [i,arg] of args.entries()) {
      if (arg.value === '--') break;
      const flag = /^(?:-[a-zA-Z]*?m(.*)|--message(?:=(.*))?)$/s.exec(arg.value);
      if (!flag) continue;
      const inline = flag[2] ?? (flag[1] || undefined);
      const message = inline === undefined ? args[i+1] : arg;
      if (!message || message.dynamic) return null;
      return (inline ?? message.value).split(/\r?\n/)[0].trim() || null;
    }
    return null;
  }
  const m = /(?:^|\s)(?:-[a-zA-Z]*m|--message(?:=|\s))\s*([\s\S]*)/.exec(args);
  if (!m) return null;
  let text = m[1];
  const heredoc = /^"?\$\(cat\s+<<-?\s*['"]?(\w+)['"]?\s*\r?\n([\s\S]*)/.exec(text);
  if (heredoc) text = heredoc[2];
  else text = text.replace(/^["']/, '');
  const first = text.split(/\r?\n/)[0].trim().replace(/["']\s*$/, '').trim();
  return first || null;
}

/**
 * 取出 git -C 的原始參數；沒有回傳 null。
 * @param {string} command Bash 指令
 * @returns {string|null}
 */
export function gitDirArg(command) {
  return gitCommands(command, 'commit')[0]?.dir ?? null;
}

/**
 * 依分支與訊息判定結果。
 * @param {string|null} branch 分支名稱
 * @param {string|null} subject 訊息第一行
 * @returns {{decision: 'ask'|null, message: string}|null} null 表示放行不提示
 */
export function judge(branch, subject) {
  if (!subject) return null;
  const want = branchNumber(branch);
  const got = (/^#(\d+)/.exec(subject) || [])[1] || null;
  if (want) {
    if (got === want) return null;
    return {
      decision: 'ask',
      message: got
        ? `commit 單號 #${got} 與分支 ${branch} 的編號 #${want} 不同，確認是刻意的嗎？`
        : `commit 訊息開頭缺少單號，分支 ${branch} 應使用 #${want}。`,
    };
  }
  if (got) {
    return { decision: null, message: `分支 ${branch || '(未知)'} 名稱沒有單號，本次 commit 使用 #${got}；若尚未與使用者確認過編號，請先確認。` };
  }
  return { decision: 'ask', message: `分支 ${branch || '(未知)'} 名稱沒有單號，commit 訊息也沒有單號，請確認要用哪個編號。` };
}

/** hook 主程式：讀 stdin、判定並輸出決策。 */
function main() {
  const input = readHookInput();
  if (!input) return;
  const command = (input.tool_input && input.tool_input.command) || '';
  let result = null;
  for (const { args, dir } of gitCommands(command, 'commit',input.tool_name)) {
    if (dir === undefined) return emitPreToolUse('ask','無法確認目標倉庫的分支單號，請使用明確的 git -C 路徑。');
    const subject = subjectFromArgs(args);
    if (!subject) continue;
    const branch = currentBranch(resolveGitDir(dir, input.cwd || process.cwd()));
    result = judge(branch, subject) || result;
    if (result?.decision) break;
  }
  if (result) emitPreToolUse(result.decision, result.message);
}

if (isEntryPoint(import.meta.url)) runSafely('commit-number-guard', main);
