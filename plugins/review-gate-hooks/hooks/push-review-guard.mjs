// @ts-check
/**
 * Claude Code PreToolUse hook：git push 前確認本次對話已跑過 code-review（hotfix 另需 security-review）。
 * - 依據：主對話 transcript 中最後一次 Edit/Write/MultiEdit/NotebookEdit 之後，是否有對應的 Skill 呼叫或 /指令
 * - 缺少時回 ask，讓使用者決定是否仍要推送（例如只是推送已審過的 develop／release）
 * - 派出可寫檔的子代理（Agent）或 Workflow 視為改檔（子代理編輯不在主 transcript）；審查技能自己派出的子代理（審查呼叫到下一則真人訊息之間）不算
 * - 限制：Bash 直接改檔（sed、重新導向）看不到；刪除遠端分支、只推 tag、--dry-run 不檢查
 * - 有交付紀錄時，優先核對候選及明確的單一來源。其餘情況沿用對話檢查。
 */
import {
  gitCommands, isEntryPoint, resolveGitDir,
} from './lib/common.mjs';
import { reviewsAfterLastEdit } from './lib/review-scan.mjs';
import { branchPolicy } from './lib/branch.mjs';
import { verified } from './lib/evidence.mjs';
import { runReviewGate } from './lib/review-runner.mjs';
import { reviewBranch } from './lib/verification.mjs';

/** 交給監督程序核對後輸出決策。 */
function decision(decision,message){return {decision,message};}

/**
 * 解析 git push 指令；刪除、只推 tag、dry-run 等不需檢查的形式回傳 null。
 * @param {string} command Bash 指令
 * @returns {{dir: string|null}|null} dir：git -C 原始參數
 */
export function parsePush(command) {
  return pushesToCheck(command)[0] ?? null;
}

/**
 * 篩出每一段需要審查的推送。
 * @param {string} command 工具指令
 * @param {string} [toolName] 來源工具
 */
function pushesToCheck(command,toolName='Bash') {
  return gitCommands(command, 'push',toolName)
    .filter(({ args }) => needsPushReview(args))
    .map(({ dir }) => ({ dir }));
}

/**
 * 依分支與審查掃描結果決定缺少哪些審查。
 * @param {string} branch 分支名稱
 * @param {import('./lib/review-scan.mjs').ReviewScan} reviews 審查掃描結果
 * @returns {string[]} 缺少的審查技能名稱
 */
export function missingPushReviews(branch, reviews) {
  const missing = [];
  if (!reviews.codeReview) missing.push('code-review');
  if (branchPolicy(branch).hotfix && !reviews.securityReview) missing.push('security-review');
  return missing;
}

/**
 * 只接受明確推送已審 HEAD 的單一指令。複合命令、隱含 refspec 或額外選項須人工確認。
 * @param {string} command 原始推送指令
 * @param {{head: string, branch: string}} candidate 已通過指紋核對的候選
 * @param {string} [toolName] PowerShell 僅正規化明確的 Git 呼叫前綴
 */
function pushesReviewedHead(command, candidate, toolName='Bash') {
  if (toolName === 'PowerShell') command = command.trim().replace(/^(?:&[ \t]*)?git(?:\.exe)?(?=[ \t])/i,'git');
  const match = /^git[ \t]+push[ \t]+(?:-u[ \t]+)?[\w.][\w.-]*[ \t]+([\w./-]+)(?::[\w./-]+)?$/.exec(command.trim());
  if (!match) return false;
  const source = match[1];
  return source === 'HEAD' || source === candidate.head || source === 'refs/heads/' + candidate.branch;
}

/** 核對工作程序輸入、掃描 transcript 並在缺審查時 ask。 */
export function evaluatePush(input) {
  const command = (input.tool_input && input.tool_input.command) || '';
  const pushes = pushesToCheck(command,input.tool_name);
  if (!pushes.length) return;
  const reviews = reviewsAfterLastEdit(input.transcript_path);
  for (const push of pushes) {
    if (push.dir === undefined) return decision('ask','無法確認目標倉庫的推送審查，請使用明確的 git -C 路徑。');
    const cwd = resolveGitDir(push.dir, input.cwd || process.cwd());
    const evidence = verified(cwd);
    if (evidence === false) return decision('deny', 'delivery-review 紀錄過期、缺項或無法核對。完整提交先用 --check-equivalence，符合條件才可 --reuse 並重新 --verify。');
    if (evidence && evidence.pushReady === false) return decision('deny', '目前 HEAD 未包含完整已審交付樹。');
    if (evidence && !pushesReviewedHead(command, evidence,input.tool_name)) {
      return decision('ask', '無法將推送來源限定為已審 HEAD。請核對帳號、目的地及所有 refspec，或分開使用完整來源 SHA 推送。');
    }
    // Codex 無 Claude 對話時不可將缺少實測視為已完成審查。
    if (input.codex && !evidence) return decision('deny','推送前請以 delivery-review 保存最新 HEAD 的審查紀錄。');
    if (evidence || !reviews) continue;
    const branch = reviewBranch(cwd);
    const missing = missingPushReviews(branch, reviews);
    if (missing.length === 0) continue;
    const scope = reviews.sawEdit ? '本次對話最後一次修改檔案後' : '本次對話中';
    return decision(
      'ask',
      `${scope}尚未執行 ${missing.join('、')}（分支 ${branch || '未知'}）。交付前必審：確認已審過（例如在別的對話或由子代理完成）再推送。`
    );
  }
}

// 讓入口先完成模組初始化，避免核對工作程序相依時循環等待。
if (isEntryPoint(import.meta.url)) void runReviewGate('push');

/**
 * 只排除試跑、純刪除與純標籤推送，混合 refspec 仍須審查。
 * @param {string|{value:string,dynamic:boolean}[]} args Bash 原文或 PowerShell 參數
 */
function needsPushReview(args) {
  // 引號或跳脫字元內的空白屬於同一參數。
  if (Array.isArray(args) && args.some(w => w.dynamic || (w.value.startsWith('-') &&
    !['--dry-run','-n','--delete','-d','--tags','-u','--set-upstream','--force','-f','--verbose','-v',
      '--quiet','-q','--porcelain','--no-verify','--atomic','--progress'].includes(w.value)))) return true;
  const words = Array.isArray(args) ? args.map(w => w.value) :
    args.match(/(?:[^\s"'\\]|\\.|"[^"\\]*(?:\\.[^"\\]*)*"|'[^']*')+/g) ?? [];
  if (words.some(word => ['--dry-run', '-n', '--delete', '-d'].includes(word))) return false;
  const positional = words.filter(word => !word.startsWith('-'));
  const refs = positional.slice(words.some(word => word.startsWith('--repo=')) ? 0 : 1);
  if (refs.length) return !refs.every(ref => /^:.+/.test(ref));
  return !words.includes('--tags');
}
