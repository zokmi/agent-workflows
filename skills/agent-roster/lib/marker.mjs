// @ts-check
import { createHash } from 'node:crypto';

/** 管理標記必須獨占一行：`<!-- agent-roster: template=<名稱> template-version=<整數> sha256=<64 位十六進位或空白> -->`。 */
const markerPattern = /^<!-- agent-roster: template=([a-z0-9][a-z0-9-]*) template-version=(\d+) sha256=([0-9a-f]{64})? -->$/m;

/** 子代理名稱只允許小寫英數字，以單一連字號分隔。 */
const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 產生的子代理 frontmatter 只允許這些欄位，避免填值時夾帶換行插入額外設定。 */
const allowedKeys = new Set(['name', 'description', 'tools', 'model']);

/** 需要寫檔能力、不受唯讀工具檢查的範本。 */
const writableTemplates = new Set(['sdd-implementer']);

/** 唯讀範本可使用的內建工具。Bash 雖能改檔，但審查需要讀取 Git 差異與執行測試，改由子代理本文約束。 */
const readonlyBuiltins = new Set(['Read', 'Grep', 'Glob', 'Bash', 'LSP', 'WebFetch', 'WebSearch']);

/** MCP 工具名稱（去掉開頭的伺服器名稱片段後）必須以讀取動詞開頭。 */
const readVerbs = new Set(['get', 'list', 'search', 'read', 'find', 'fetch', 'explore', 'lint', 'inspect', 'describe']);

/** 出現在 MCP 工具名稱任何片段即拒絕的寫入或可能寫入的動詞與連接詞（`find_and_modify` 之類的複合動作）。 */
const writeVerbs = new Set(['create', 'update', 'delete', 'del', 'send', 'upload', 'download', 'add', 'write', 'trash', 'untrash',
  'forward', 'reply', 'share', 'unshare', 'batch', 'apply', 'label', 'unlabel', 'set', 'mark', 'unmark', 'copy', 'move', 'rename',
  'edit', 'insert', 'remove', 'post', 'publish', 'certify', 'uncertify', 'init', 'request', 'query', 'sql', 'execute', 'exec', 'run',
  'merge', 'push', 'commit', 'drop', 'put', 'patch', 'save', 'submit', 'replace', 'import', 'sync', 'archive', 'close', 'approve',
  'invoke', 'call', 'deploy', 'install', 'start', 'stop', 'kill', 'restart', 'transfer', 'pay', 'refund', 'grant', 'revoke',
  'modify', 'cancel', 'reset', 'clear', 'purge', 'destroy', 'restore', 'revert', 'enable', 'disable', 'assign', 'append', 'attach',
  'fork', 'clone', 'subscribe', 'unsubscribe', 'invite', 'schedule', 'trigger', 'lock', 'unlock', 'and', 'or', 'then', 'upsert',
  'increment', 'decrement', 'pop', 'expire', 'flush', 'rotate', 'generate', 'register', 'login', 'logout', 'auth', 'fix', 'format',
  'toggle', 'change', 'notify', 'pin', 'unpin', 'follow', 'unfollow', 'mutate', 'convert', 'migrate', 'upgrade', 'downgrade']);

/** 把工具或伺服器名稱拆成小寫片段；camelCase 邊界也視為分隔，避免 `list_createUser` 藏住寫入動詞。 @param {string} name */
function nameParts(name) {
  return name.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[-_]/).filter(Boolean);
}

/**
 * 檢查唯讀範本的 tools 清單，回傳不允許的工具。內建工具採白名單；MCP 工具名稱在去掉與伺服器名稱相同的開頭片段後，
 * 必須以讀取動詞開頭，且任何片段都不得是寫入動詞。這仍是依名稱推斷，名稱看似讀取但實際能寫入的工具須由人工排除。
 * @param {string} tools frontmatter 中 tools 欄位的原始值
 */
function disallowedReadonlyTools(tools) {
  return tools.split(',').map((tool) => tool.trim()).filter((tool) => {
    if (readonlyBuiltins.has(tool)) return false;
    const mcp = /^mcp__([A-Za-z0-9_-]+?)__([A-Za-z0-9_]+)$/.exec(tool);
    if (!mcp) return true;
    const serverTokens = new Set(nameParts(mcp[1]));
    const parts = nameParts(mcp[2]);
    if (parts.some((part) => writeVerbs.has(part))) return true;
    while (parts.length > 1 && serverTokens.has(parts[0])) parts.shift();
    return !readVerbs.has(parts[0]) || parts.some((part) => writeVerbs.has(part));
  });
}

/**
 * @typedef {object} Marker
 * @property {string} template 產生此檔的範本名稱
 * @property {number} templateVersion 產生時的範本版本
 * @property {string | undefined} sha256 寫入時記錄的內容雜湊；尚未蓋章時為 undefined
 */

/** @typedef {'WouldInstall' | 'Unchanged' | 'WouldUpdate' | 'Newer' | 'Conflict'} PlanStatus */

/** 統一換行，避免 Windows 與 POSIX 的換行差異讓同一份內容被判為已修改。 @param {string} text */
function normalize(text) {
  return text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

/** 解析檔案中的管理標記；沒有獨占一行的標記時回傳 undefined。 @param {string} text @returns {Marker | undefined} */
export function parseMarker(text) {
  const match = markerPattern.exec(normalize(text));
  if (!match) return undefined;
  return { template: match[1], templateVersion: Number(match[2]), sha256: match[3] };
}

/** 以清空雜湊欄位後的內容計算 SHA-256，讓雜湊可以寫回同一個標記。 @param {string} text */
export function contentHash(text) {
  const blank = normalize(text).replace(markerPattern, (_, template, version) =>
    `<!-- agent-roster: template=${template} template-version=${version} sha256= -->`);
  return createHash('sha256').update(blank, 'utf8').digest('hex');
}

/** 把內容雜湊寫入管理標記；沒有標記時丟出錯誤。 @param {string} text */
export function stamp(text) {
  if (!parseMarker(text)) throw new Error('找不到 agent-roster 管理標記');
  const hash = contentHash(text);
  return normalize(text).replace(markerPattern, (_, template, version) =>
    `<!-- agent-roster: template=${template} template-version=${version} sha256=${hash} -->`);
}

/**
 * 判斷既有檔案的管理狀態。
 * @param {string} text 檔案內容
 * @returns {'unmanaged' | 'modified' | 'pristine'} unmanaged＝沒有標記；modified＝雜湊不符或未蓋章；pristine＝與產生時相同
 */
export function inspect(text) {
  const marker = parseMarker(text);
  if (!marker) return 'unmanaged';
  if (!marker.sha256 || marker.sha256 !== contentHash(text)) return 'modified';
  return 'pristine';
}

/** 取出 frontmatter 區塊的各行；沒有 frontmatter 時回傳 undefined。 @param {string} text */
function frontmatterLines(text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(normalize(text));
  return match?.[1].split('\n');
}

/** 讀取 frontmatter 中單行純量欄位的原始值。 @param {string} text @param {string} key */
function frontmatterValue(text, key) {
  const line = frontmatterLines(text)?.find((item) => item.startsWith(`${key}:`));
  return line?.slice(key.length + 1).trim();
}

/** 取得子代理的 name；沒有時回傳 undefined。 @param {string} text */
export function agentName(text) {
  return frontmatterValue(text, 'name') || undefined;
}

/**
 * 檢查產生後的子代理能被正確載入，回傳問題清單；空陣列代表通過。
 * @param {string} text 子代理檔內容
 * @param {string} fileName 檔名（不含目錄），用來核對 name
 */
export function validate(text, fileName) {
  /** @type {string[]} */
  const problems = [];
  if (/{{[A-Z_]+}}/.test(text)) problems.push('殘留未填的佔位符');
  if (!frontmatterLines(text)) return [...problems, '缺少 frontmatter'];
  const name = agentName(text);
  if (!name || !namePattern.test(name)) problems.push(`name 不合法：${name ?? '(缺少)'}`);
  else if (`${name}.md` !== fileName) problems.push(`name「${name}」與檔名「${fileName}」不符`);
  const description = frontmatterValue(text, 'description');
  if (!description) problems.push('缺少 description');
  else if (!/^"(?:[^"\\]|\\.)*"$/.test(description) && (/: | #/.test(description) || /^[[\]{}"'&*!|>%@`#,?-]/.test(description))) {
    problems.push('description 含 YAML 特殊字元，請移除或以雙引號包住並跳脫');
  }
  /** @type {Set<string>} */
  const seenKeys = new Set();
  for (const line of frontmatterLines(text) ?? []) {
    const key = /^([A-Za-z]+):/.exec(line)?.[1];
    if (!key || !allowedKeys.has(key)) problems.push(`frontmatter 含不允許的行：${line.slice(0, 40)}`);
    else if (seenKeys.has(key)) problems.push(`frontmatter 欄位重複：${key}`);
    else seenKeys.add(key);
  }
  const model = frontmatterValue(text, 'model');
  if (model !== undefined && !/^[a-z0-9][a-z0-9.-]*$/.test(model)) problems.push(`model 不合法：${model}`);
  const tools = frontmatterValue(text, 'tools');
  if (tools !== undefined && /["'\\[\]{}]/.test(tools)) problems.push('tools 不得使用引號、反斜線或括號');
  // 只有名稱與範本都屬於可寫入範本時才略過唯讀檢查，避免以自稱的範本標記讓唯讀子代理取得寫入工具。
  const template = parseMarker(text)?.template;
  const writable = template !== undefined && writableTemplates.has(template) && name === template;
  if (!writable) {
    if (!tools) problems.push('唯讀範本缺少 tools 白名單');
    else {
      const denied = disallowedReadonlyTools(tools);
      if (denied.length) problems.push(`唯讀範本授予了不允許的工具：${denied.join(', ')}`);
    }
  }
  const state = inspect(text);
  if (state !== 'pristine') problems.push(state === 'unmanaged' ? '缺少管理標記' : '尚未蓋章或蓋章後被修改');
  return problems;
}

/**
 * 比對候選內容與目的地，回傳安裝狀態。
 * @param {string} candidate 已蓋章的候選內容
 * @param {string | undefined} existing 目的地現有內容；不存在時為 undefined
 * @returns {PlanStatus} Newer＝目的地由同範本的較新版本產生，不應以舊範本覆寫
 */
export function planStatus(candidate, existing) {
  if (inspect(candidate) !== 'pristine') throw new Error('候選內容尚未蓋章或已被修改');
  if (existing === undefined) return 'WouldInstall';
  if (normalize(existing) === normalize(candidate)) return 'Unchanged';
  const current = parseMarker(existing);
  const next = /** @type {Marker} */ (parseMarker(candidate));
  if (inspect(existing) !== 'pristine' || current?.template !== next.template) return 'Conflict';
  return current.templateVersion > next.templateVersion ? 'Newer' : 'WouldUpdate';
}
