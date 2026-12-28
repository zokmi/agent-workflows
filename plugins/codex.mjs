import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));

/** 只執行插件內固定入口，不將工具命令插入 shell。 */
function invoke(script, input, ...args) {
  const child = spawnSync(process.execPath,[resolve(root,script+'.mjs'),...args],{
    input:JSON.stringify(input), encoding:'utf8', windowsHide:true, timeout:120000,
  });
  if (child.status!==0) throw new Error(child.stderr?.trim() || '工作流檢查未完成，請確認插件與專案目錄。');
  if (input.hook_event_name==='PreToolUse' && child.stderr.includes('檢查失敗，放行')) {
    throw new Error('未完成工作流把關，請核對插件輸入及執行環境。');
  }
  if (child.stderr) process.stderr.write(child.stderr);
  if (child.stdout.trim().startsWith('{')) return JSON.parse(child.stdout).hookSpecificOutput;
}

/** 將成功補丁中的新增、修改及搬移目標限制在實際工作目錄內。 */
function targets(command,cwd) {
  const files = new Set();
  const base = realpathSync(cwd);
  for (const [,name] of command.matchAll(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/gm)) {
    const file = resolve(cwd,name);
    try {
      const path = relative(base,realpathSync(file));
      if (path && !isAbsolute(path) && !/^\.\.(?:[\\/]|$)/.test(path)) files.add(file);
    } catch { /* 已搬移或刪除的來源不需檢查。 */ }
  }
  return files;
}

/** 轉換宿主事件。Codex 不支援 ask，需確認時拒絕並保留原因。 */
function dispatch({hook_event_name:event,cwd,session_id,tool_name,tool_input}) {
  if (!isAbsolute(cwd)) throw new Error('缺少絕對工作目錄。');
  const command = tool_input?.command;
  const input = {codex:true,cwd,session_id,hook_event_name:event,tool_name:tool_name==='Bash' && process.platform==='win32'?'PowerShell':tool_name,tool_input};
  const link = 'worktree-env-hooks/hooks/link-node-modules';
  const notes = [];
  if (event==='SessionStart') {
    invoke(link,input,'--hook');
    invoke('worktree-env-hooks/hooks/prune-angular-cache',input,cwd);
  } else if (event==='UserPromptSubmit' || (event==='PostToolUse' && tool_name==='Bash' && /worktree/i.test(command))) {
    invoke(link,input,'--hook','--restore-pending');
    if (event==='PostToolUse' && /worktree\s+add\b/i.test(command)) invoke(link,input,'--hook');
  } else if (event==='PostToolUse' && tool_name==='apply_patch') {
    for (const file_path of targets(command,cwd)) {
      const result = invoke('coding-style-hooks/hooks/post-edit',{...input,tool_name:'Edit',tool_input:{file_path}},cwd);
      if (result?.additionalContext) notes.push(result.additionalContext);
    }
  } else if (event==='PreToolUse' && tool_name==='Bash') {
    if (typeof command!=='string') throw new Error('缺少待檢查命令。');
    if (!/commit|push|worktree/i.test(command)) return;
    for (const name of ['commit-number-guard','commit-review-gate','push-review-guard','commit-gate','worktree-remove-guard']) {
      if (name==='worktree-remove-guard' && !/worktree/i.test(command)) continue;
      if (name==='push-review-guard' && !/push/i.test(command)) continue;
      if (name.startsWith('commit-') && !/commit/i.test(command)) continue;
      const group = name==='commit-gate'?'coding-style':name==='worktree-remove-guard'?'worktree-env':'review-gate';
      const result = invoke(group+'-hooks/hooks/'+name,input,cwd);
      if (result?.permissionDecision) return {...result,permissionDecision:'deny'};
      if (result?.additionalContext) notes.push(result.additionalContext);
    }
  }
  if (notes.length) return {hookEventName:event,additionalContext:notes.join('\n')};
}

try {
  const hookSpecificOutput = dispatch(JSON.parse(readFileSync(0,'utf8')));
  if (hookSpecificOutput) console.log(JSON.stringify({hookSpecificOutput}));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
