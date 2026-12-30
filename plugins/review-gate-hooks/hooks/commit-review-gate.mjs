// @ts-check
/**
 * Claude Code PreToolUse hook：新功能分支 git commit 前，要求先跑完 code-review、security-review、ISO 27001 檢核。
 * - 適用分支：feature/*、以數字開頭的分支（例如 7268、6587-grid）；hotfix/develop/main/release 等不檢查（hotfix 由 push-review-guard 把關）
 * - 判定：本對話第一次改檔之後，三項審查是否都出現過（審查後的修正 commit 不會再被擋；push 前仍由 push-review-guard 檢查最後一次改檔後的 code-review）
 * - 缺少時回 deny，把原因回給 Claude，讓它在同一則回覆平行跑完缺少的審查、處理發現後再 commit
 * - 放行：子代理內的 commit（subagent-driven-development 逐任務 commit）、本對話沒改過檔、讀不到 transcript、git 指令前綴環境變數 SKIP_REVIEW_GATE=1
 * - 限制：審查狀態以「整個對話」計，不分 repo／分支；cd 到別的 repo 再 commit 時以 hook 的 cwd 判斷分支
 * - 審查程序發生異常或逾時時拒絕操作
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
 * 在指令中找出「位於指令開頭位置」的 git commit（排除 commit-tree、commit-graph 與訊息／echo 內提到的文字）。
 * @param {string} command Bash 指令
 * @returns {{dir: string|null, skip: boolean}|null} dir：git -C 原始參數；skip：該 git 指令前綴有 SKIP_REVIEW_GATE=1；找不到 commit 回傳 null
 */
export function parseCommit(command) {
  const commit = gitCommands(command, 'commit')[0];
  return commit ? { dir: commit.dir, skip: commit.skip } : null;
}

/**
 * 判斷分支是否為新功能分支（feature/* 或以數字開頭後接結尾、- 或 _）。
 * @param {string} branch 分支名稱
 * @returns {boolean} 是新功能分支回傳 true
 */
export function isFeatureBranch(branch) {
  return branchPolicy(branch).feature;
}

/**
 * 依審查結果決定缺少哪些審查。
 * @param {string} branch 分支名稱
 * @param {import('./lib/review-scan.mjs').ReviewScan|null} reviews 審查掃描結果
 * @returns {string[]} 缺少的審查技能名稱；空陣列表示放行
 */
export function missingReviews(branch, reviews) {
  if (!isFeatureBranch(branch) || !reviews || !reviews.sawEdit) return [];
  const missing = [];
  if (!reviews.codeReview) missing.push('code-review');
  if (!reviews.securityReview) missing.push('security-review');
  if (!reviews.isoReview) missing.push('iso27001-secure-code-review');
  return missing;
}

/** 核對工作程序輸入、掃描 transcript 並在缺審查時 deny。 */
export function evaluateCommit(input) {
  const command = (input.tool_input && input.tool_input.command) || '';
  const commits = gitCommands(command, 'commit',input.tool_name).filter(commit => !commit.skip);
  const prefix = input.tool_name === 'PowerShell' ? "$env:SKIP_REVIEW_GATE='1';" : 'SKIP_REVIEW_GATE=1';
  if (!commits.length) return;
  const reviews = reviewsAfterLastEdit(input.transcript_path, { since: 'first' });
  for (const commit of commits) {
    if (commit.dir === undefined) return decision('ask','無法確認目標倉庫的提交審查，請使用明確的 git -C 路徑。');
    const cwd = resolveGitDir(commit.dir, input.cwd || process.cwd());
    const evidence = verified(cwd);
    if (evidence === false) return decision('deny', 'delivery-review 紀錄過期、缺項或無法核對。純暫存或完整提交先用 --check-equivalence，符合條件才可 --reuse 並重新 --verify。');
    if (evidence && evidence.commitReady !== undefined) {
      if (!evidence.commitReady) return decision('deny', '索引與已審交付樹不同，請核對完整提交範圍。');
      if (!plainCommit(command)) return decision('deny', '無法證明提交範圍，請單獨使用 git commit 或 git commit -m 加上靜態訊息。');
    }
    if (evidence || input.agent_id) continue;
    const branch = reviewBranch(cwd);
    // Codex 不提供 Claude 編輯紀錄。功能分支必須先有可核對的候選證據。
    if (input.codex && isFeatureBranch(branch)) {
      return decision('deny','功能分支提交前請完成 delivery-review 並保存當前候選的審查紀錄。');
    }
    const missing = missingReviews(branch, reviews);
    if (missing.length === 0) continue;
    return decision(
      'deny',
      `新功能分支 ${branch} commit 前必須先完成審查（本對話第一次改檔後跑過一次即可），目前缺少：${missing.join('、')}。` +
        `請在同一則回覆用 Skill 工具平行啟動上述審查（範圍：本分支相對整合分支 merge base 的 diff 加上未 commit 的變更），` +
        `處理或說明每一項發現後再重新 commit。若使用者明確要求略過，可在指令前加 ${prefix}。`
    );
  }
}

/** 新版證據只接受直接使用目前索引的單一命令，拒絕路徑、複合指令及展開式。 */
function plainCommit(command) {
  return /^(?:&[ \t]+)?git(?:\.exe)?[ \t]+commit(?:[ \t]+(?:-m|--message)[ \t]+(?:'[^'\r\n]*'|"[^"$`\\\r\n]*"|[\w.:-]+))*$/.test(command.trim());
}

// 讓入口先完成模組初始化，避免核對工作程序相依時循環等待。
if (isEntryPoint(import.meta.url)) void runReviewGate('commit');
