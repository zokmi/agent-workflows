// @ts-check
/**
 * 掃描 Claude Code 主對話 transcript，判斷改檔之後是否跑過必做審查。
 */
import { existsSync, readFileSync } from 'node:fs';

/** 會修改檔案的工具名稱 */
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** 唯讀子代理類型：派出這些不算改檔 */
const READONLY_AGENTS = new Set(['Explore', 'Plan', 'web-fetch', 'claude-code-guide', 'statusline-setup', 'readonly-auditor', 'sdd-reviewer', 'screenshot-verifier']);

/**
 * 判斷一個 tool_use 是否可能修改檔案（含派出可寫檔的子代理與 Workflow）。
 * @param {{name: string, input?: Record<string, any>}} item transcript 中的 tool_use 項目
 * @returns {boolean} 可能改檔回傳 true
 */
export function isEditLike(item) {
  if (EDIT_TOOLS.has(item.name)) return true;
  if (item.name === 'Workflow') return true;
  if (item.name === 'Agent' || item.name === 'Task') {
    const type = (item.input && item.input.subagent_type) || 'general-purpose';
    return !READONLY_AGENTS.has(type);
  }
  return false;
}

/**
 * 判斷 transcript 的 user 項目是否為真人輸入的新訊息（非工具結果、非系統注入、非指令展開）。
 * @param {Record<string, any>} entry transcript 項目
 * @param {{type: string, text?: string}} item 該項目的內容片段
 * @returns {boolean} 是真人新訊息回傳 true
 */
export function isHumanPrompt(entry, item) {
  return entry.type === 'user' && entry.isMeta !== true && item.type === 'text' && !!item.text && !item.text.trimStart().startsWith('<');
}

/**
 * @typedef {{codeReview: boolean, securityReview: boolean, isoReview: boolean, sawEdit: boolean}} ReviewScan
 * codeReview／securityReview／isoReview：對應審查是否出現；sawEdit：本對話是否改過檔
 */

/**
 * 掃描 transcript，回傳改檔之後是否出現指定審查。
 * @param {string|undefined} transcriptPath transcript JSONL 路徑
 * @param {{since?: 'last'|'first'}} [options] since='last'（預設）只算最後一次改檔之後的審查；'first' 算第一次改檔之後的審查（之後再改檔不清除，供審查後的修正 commit 使用）
 * @returns {ReviewScan|null} 讀不到 transcript 回傳 null
 */
export function reviewsAfterLastEdit(transcriptPath, options = {}) {
  if (!transcriptPath || !existsSync(transcriptPath)) return null;
  const sinceFirst = options.since === 'first';
  let codeReview = false;
  let securityReview = false;
  let isoReview = false;
  let sawEdit = false;
  // 審查進行中（審查技能派出的子代理不算改檔），遇到下一則真人訊息結束
  let inReview = false;
  for (const line of readFileSync(transcriptPath, 'utf8').split(/\r?\n/)) {
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry.message && entry.message.content;
    const items = Array.isArray(content) ? content : [{ type: 'text', text: typeof content === 'string' ? content : '' }];
    for (const item of items) {
      if (item.type === 'tool_use') {
        const subagent = item.name === 'Agent' || item.name === 'Task';
        if (isEditLike(item) && !(subagent && inReview)) {
          if (!sinceFirst || !sawEdit) {
            codeReview = false;
            securityReview = false;
            isoReview = false;
          }
          sawEdit = true;
          inReview = false;
        } else if (item.name === 'Skill') {
          const skill = (item.input && item.input.skill) || '';
          if (/(^|:)code-review$/.test(skill)) codeReview = inReview = true;
          if (/(^|:)security-review$/.test(skill)) securityReview = inReview = true;
          if (/(^|:)iso27001-secure-code-review$/.test(skill)) isoReview = inReview = true;
        }
      } else if (entry.type === 'user' && item.type === 'text' && item.text) {
        if (/<command-name>\/(?:[\w-]+:)?code-review<\/command-name>/.test(item.text)) codeReview = inReview = true;
        else if (/<command-name>\/(?:[\w-]+:)?security-review<\/command-name>/.test(item.text)) securityReview = inReview = true;
        else if (/<command-name>\/(?:[\w-]+:)?iso27001-secure-code-review<\/command-name>/.test(item.text)) isoReview = inReview = true;
        else if (isHumanPrompt(entry, item)) inReview = false;
      }
    }
  }
  return { codeReview, securityReview, isoReview, sawEdit };
}
