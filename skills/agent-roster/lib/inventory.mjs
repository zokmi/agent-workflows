// @ts-check
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { createReader, userEntries } from './fs-guard.mjs';
import { agentName, inspect } from './marker.mjs';
import { isWithin, pathKey } from './paths.mjs';

/**
 * @typedef {object} Item
 * @property {'skill' | 'agent' | 'command'} type 項目類型
 * @property {string} name 叫用名稱；插件項目為 `插件:名稱`
 * @property {string} source 來源：user、project 或 plugin:<插件 ID>
 * @property {string} path 定義檔的絕對路徑
 * @property {string} description frontmatter 的單行說明，沒有時為空字串
 * @property {boolean} enabled 目前是否可用；插件停用時為 false
 * @property {string} [managed] 子代理的管理狀態（unmanaged、modified、pristine）
 */

/**
 * @typedef {object} Plugin
 * @property {string} id 插件 ID（名稱@marketplace）
 * @property {string} name 插件名稱
 * @property {boolean} enabled 合併 user、project、local 設定後是否啟用
 * @property {string} scope 安裝範圍
 * @property {string} version 安裝版本
 * @property {string} installPath 安裝目錄
 * @property {boolean} hasHooks 是否提供 hooks
 */

/** @typedef {{ plugins: Plugin[], items: Item[], duplicates: { name: string, type: string, sources: string[] }[] }} Inventory */
/** @typedef {'claude' | 'codex'} AuditAgent 健檢的執行環境 */
/** @typedef {import('./fs-guard.mjs').Reader} Reader */

/** 取得 frontmatter 單行欄位值，忽略多行純量。 @param {string} text @param {string} key */
function field(text, key) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const value = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(block)?.[1].trim() ?? '';
  return /^[>|]/.test(value) ? '' : value.replace(/^(["'])(.*)\1$/, '$2');
}

/** 比較兩個路徑是否指向同一位置；Windows 不分大小寫。 @param {string} a @param {string} b */
function samePath(a, b) {
  return pathKey(a) === pathKey(b);
}

/**
 * 掃描技能：路徑本身含 SKILL.md 時視為單一技能，否則每個子目錄（含連結）一個技能。
 * @param {Reader} reader 檔案讀取器；不可信來源須使用有 guard 的讀取器
 * @param {string} dir 技能根目錄或單一技能目錄
 * @param {string} source 來源標籤
 * @param {boolean} enabled 是否可用
 * @param {string} [prefix] 插件名稱前綴
 * @returns {Item[]}
 */
export function scanSkills(reader, dir, source, enabled, prefix, single = false) {
  const dirs = single || reader.kind(join(dir, 'SKILL.md')) === 'file'
    ? [dir]
    : reader.list(dir).map((name) => join(dir, name)).filter((path) => reader.kind(path) === 'dir');
  return dirs.flatMap((skillDir) => {
    const path = join(skillDir, 'SKILL.md');
    const text = reader.readText(path);
    if (text === undefined) return [];
    const name = field(text, 'name') || basename(skillDir);
    const item = { type: /** @type {const} */ ('skill'), name: prefix ? `${prefix}:${name}` : name, source, path, description: field(text, 'description'), enabled };
    Object.defineProperty(item, 'contentHash', { value: createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex') });
    return [item];
  });
}

/**
 * 掃描子代理或指令：路徑為 .md 檔時視為單一項目，為目錄時遞迴掃描（最多三層，含連結）。
 * @param {Reader} reader 檔案讀取器；不可信來源須使用有 guard 的讀取器
 * @param {string} target 目錄或單一 .md 檔
 * @param {'agent' | 'command'} type 項目類型
 * @param {string} source 來源標籤
 * @param {boolean} enabled 是否可用
 * @param {string} [prefix] 插件名稱前綴
 * @param {number} [depth] 剩餘遞迴層數
 * @returns {Item[]}
 */
function scanFiles(reader, target, type, source, enabled, prefix, depth = 3) {
  const targetKind = reader.kind(target);
  if (targetKind === 'dir') {
    return depth > 0 ? reader.list(target).flatMap((name) => scanFiles(reader, join(target, name), type, source, enabled, prefix, depth - 1)) : [];
  }
  if (targetKind !== 'file' || !target.endsWith('.md')) return [];
  const text = reader.readText(target);
  if (text === undefined) return [];
  const name = (type === 'agent' && agentName(text)) || basename(target, '.md');
  /** @type {Item} */
  const item = { type, name: prefix ? `${prefix}:${name}` : name, source, path: target, description: field(text, 'description'), enabled };
  if (type === 'agent' && !prefix) item.managed = inspect(text);
  return [item];
}

/**
 * 取得插件 manifest 指定的額外目錄或檔案，與預設目錄合併並以絕對路徑去重，避免 `./skills/` 與 `skills` 重複掃描；
 * 跳出安裝目錄或指向遠端共享的路徑一律略過。
 * @param {string} root 插件安裝目錄 @param {unknown} value manifest 欄位值 @param {string} fallback 預設子目錄
 */
function manifestPaths(root, value, fallback) {
  const extra = typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
  /** @type {Map<string, string>} */
  const unique = new Map();
  for (const dir of [fallback, ...extra]) {
    const path = resolve(root, dir);
    if (isWithin(path, [root])) unique.set(pathKey(path), path);
  }
  return [...unique.values()];
}

/**
 * 依執行環境偵測已安裝的項目。Codex 模式只掃描使用者與專案的技能目錄。
 * 使用者自己的目錄直接讀取；專案與第三方插件的內容不可信，透過有 guard 的讀取器存取。
 * @param {{ home: string, project?: string, agent?: AuditAgent }} options 家目錄、Git 根目錄與執行環境
 * @returns {Inventory}
 */
export function detect({ home, project, agent = 'claude' }) {
  const projectReader = project ? createReader(project) : undefined;
  /** @type {Plugin[]} */
  const plugins = [];
  /** @type {Item[]} */
  const items = [];
  if (agent === 'codex') {
    for (const { path, reader } of userEntries(join(home, '.agents', 'skills'))) {
      items.push(...scanSkills(reader, path, 'user', true, undefined, true));
    }
    if (project && projectReader) items.push(...scanSkills(projectReader, join(project, '.agents', 'skills'), 'project', true));
    return summarizeInventory(plugins, items);
  }

  const claude = join(home, '.claude');
  const user = createReader();
  const settings = [user.readJson(join(claude, 'settings.json')),
    ...(project && projectReader ? [projectReader.readJson(join(project, '.claude', 'settings.json')), projectReader.readJson(join(project, '.claude', 'settings.local.json'))] : [])];
  /** @type {Record<string, boolean>} */
  const enabledMap = Object.assign(Object.create(null), ...settings.map((json) => json?.enabledPlugins ?? {}));
  const overrides = Object.assign(Object.create(null), ...settings.map(json => json?.skillOverrides));
  const installed = user.readJson(join(claude, 'plugins', 'installed_plugins.json'))?.plugins ?? {};

  for (const [id, entries] of Object.entries(installed)) {
    if (!Array.isArray(entries)) continue;
    // 專案或 local 範圍的安裝會覆蓋使用者範圍，優先採用。
    const entry = entries.find((candidate) => project && typeof candidate.projectPath === 'string' && samePath(candidate.projectPath, project))
      ?? entries.find((candidate) => candidate.scope === 'user');
    if (typeof entry?.installPath !== 'string') continue;
    const name = id.split('@')[0];
    const enabled = enabledMap[id] === true;
    const root = entry.installPath;
    const reader = createReader(root);
    const manifest = reader.readJson(join(root, '.claude-plugin', 'plugin.json')) ?? {};
    const source = `plugin:${id}`;
    plugins.push({ id, name, enabled, scope: entry.scope, version: String(entry.version ?? ''), installPath: root,
      hasHooks: reader.list(join(root, 'hooks')).length > 0 || manifest.hooks !== undefined });
    for (const dir of manifestPaths(root, manifest.skills, 'skills')) items.push(...scanSkills(reader, dir, source, enabled, name));
    for (const dir of manifestPaths(root, manifest.agents, 'agents')) items.push(...scanFiles(reader, dir, 'agent', source, enabled, name));
    for (const dir of manifestPaths(root, manifest.commands, 'commands')) items.push(...scanFiles(reader, dir, 'command', source, enabled, name));
  }

  // 使用者層級目錄裡的項目可能來自第三方，逐項以各自的實際位置為 guard 根讀取。
  for (const { path, reader } of userEntries(join(claude, 'skills'))) items.push(...scanSkills(reader, path, 'user', true, undefined, true));
  for (const { path, reader } of userEntries(join(claude, 'agents'))) items.push(...scanFiles(reader, path, 'agent', 'user', true, undefined, 2));
  for (const { path, reader } of userEntries(join(claude, 'commands'))) items.push(...scanFiles(reader, path, 'command', 'user', true, undefined, 2));
  if (project && projectReader) {
    items.push(...scanSkills(projectReader, join(project, '.claude', 'skills'), 'project', true));
    items.push(...scanFiles(projectReader, join(project, '.claude', 'agents'), 'agent', 'project', true));
    items.push(...scanFiles(projectReader, join(project, '.claude', 'commands'), 'command', 'project', true));
  }
  for (const item of items) {
    if (item.type === 'skill' && overrides[item.name] === 'off') item.enabled = false;
  }
  return summarizeInventory(plugins, items);
}

/** 計算同一執行環境內啟用項目的重複定義。 @param {Plugin[]} plugins @param {Item[]} items */
function summarizeInventory(plugins, items) {
  /** @type {Map<string, string[]>} */
  const seen = new Map();
  for (const item of items.filter((candidate) => candidate.enabled)) {
    const key = `${item.type}\u0000${item.name}`;
    seen.set(key, [...(seen.get(key) ?? []), item.source]);
  }
  const duplicates = [...seen].filter(([, sources]) => sources.length > 1).map(([key, sources]) => {
    const [type, name] = key.split('\u0000');
    return { type, name, sources };
  });
  return { plugins, items, duplicates };
}
