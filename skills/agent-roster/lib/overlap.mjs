import { hookPurpose } from './hook-coverage.mjs';
import { basename, join, resolve, sep } from 'node:path';
import { createReader, userEntries } from './fs-guard.mjs';
import { scanSkills } from './inventory.mjs';
import { pathKey, realRoot, safeRealPath } from './paths.mjs';

/** 按相同鍵彙總，只留下有重複的群組。 */
function groups(items, key) {
  const map = new Map();
  for (const item of items) {
    const id = key(item);
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(item);
  }
  return [...map.values()].filter(group => group.length > 1);
}

/** 只採用安裝清單白名單欄位，不接受來源提供的路徑。 */
export function runtimePlugins(rows = []) {
  const plugins = new Map();
  for (const row of rows) {
    if (row?.installed === false) continue;
    if (![row?.name, row?.marketplaceName].every(part => typeof part === 'string' && /^[\w-]+$/.test(part))
        || typeof row.enabled !== 'boolean') throw new Error('Codex 插件欄位不完整');
    const id = row.name + '@' + row.marketplaceName;
    if (plugins.has(id)) throw new Error('Codex 清單重複列出相同來源');
    const version = typeof row.version === 'string' && /^[\w.+-]+$/.test(row.version) ? row.version : null;
    plugins.set(id, { enabled: row.enabled, version });
  }
  return plugins;
}

/** 拒絕快取路徑轉向，每個版本獨立限制讀取範圍。 */
export function cacheEntries(home, id) {
  const [name, market] = id.split('@');
  const base = realRoot(home);
  const root = join(base, '.codex', 'plugins', 'cache', market, name);
  const entries = [];
  /** 確認路徑及其祖先都沒有經由連結跳離預期位置。 */
  function direct(path) {
    const real = safeRealPath(path, [base]);
    return real && pathKey(real) === pathKey(path);
  }
  if (!direct(root)) return entries;
  for (const dir of createReader(root).list(root)) {
    const path = join(root, dir);
    if (!direct(path)) continue;
    const local = createReader(path);
    const manifest = local.readJson(join(path, '.codex-plugin', 'plugin.json'));
    if (manifest?.name === name && typeof manifest.version === 'string') {
      entries.push({ reader: local, path, version: manifest.version });
    }
  }
  return entries;
}

/** 僅用於重複盤點，不提升為可用技能。 */
export function codexCopies(home, cache, runtime) {
  const items = userEntries(join(home, '.codex', 'skills')).flatMap(entry =>
    scanSkills(entry.reader, entry.path, 'codex-user', true, undefined, true));
  for (const [id, { enabled, version }] of runtime) {
    if (!version) continue;
    for (const entry of cache.get(id) ?? []) {
      if (entry.version !== version) continue;
      items.push(...scanSkills(entry.reader, join(entry.path, 'skills'), 'plugin:' + id, enabled, id.split('@')[0]));
    }
  }
  return items;
}

/** 同名跨來源及相同說明檔分開列出，不輸出內容或指紋。 */
export function duplicates(ids, items) {
  const duplicatePlugins = groups(ids.sort(), id => id.split('@')[0])
    .map(sources => ({ name: sources[0].split('@')[0], sources }));
  const skills = items.filter(item => item.type === 'skill' && item.enabled);
  const identicalSkills = groups(skills, item => item.contentHash)
    .map(group => group.map(({ name, source }) => ({ name: /^[\w:-]+$/.test(name) ? name : 'unknown', source })));
  return { duplicatePlugins, identicalSkills };
}

/** 只拆分單純字面參數。遇到 Shell 展開、重導或不成對引號時不推測。 */
function invocation(command, args, root) {
  const words = [];
  const token = /(?:"([^"]*)"|'([^']*)'|([^\s"']+))(?:[ \t]+|$)/y;
  if (/[\r\n]/.test(command)) return null;
  const text = command.trim();
  while (token.lastIndex < text.length) {
    const match = token.exec(text);
    if (!match) return null;
    words.push(match[1] ?? match[2] ?? match[3]);
  }
  if (args.length && words.length !== 1) return null;
  const parts = [...words, ...args].map(word => root && word.startsWith('${CLAUDE_PLUGIN_ROOT}/')
    ? root.replaceAll('\\', '/') + word.slice('${CLAUDE_PLUGIN_ROOT}'.length) : word);
  // 插件的專案目錄參數只當成字面值，不展開路徑，也不能代替腳本。
  if (parts.some((word, index) => {
    if (root && args.length && index > 1 && word === '${CLAUDE_PROJECT_DIR}') return false;
    return /[\r\n$%;&|`<>*?()]/.test(word);
  })) return null;
  return parts.map(word => /^[a-z]:[\\/]/i.test(word) ? word.replaceAll('\\', '/') : word);
}

/** 統計完全相同與簡單正規化後相同的 Hook，不執行設定內容。 */
export function hookGroups(configs, plugins = [], purposes = []) {
  const all = configs.map(config => ({ config }));
  for (const plugin of plugins) {
    if (!plugin.enabled || !plugin.hasHooks) continue;
    const root = plugin.installPath;
    const reader = createReader(root);
    all.push({ config: reader.readJson(join(root, 'hooks', 'hooks.json')), root });
    const inline = reader.readJson(join(root, '.claude-plugin', 'plugin.json'))?.hooks;
    if (inline && typeof inline === 'object') all.push({ config: inline, root });
  }
  const handlers = [];
  for (const { config, root } of all) {
    for (const [event, rules] of Object.entries(config?.hooks ?? {})) {
      if (!Array.isArray(rules)) continue;
      for (const rule of rules) {
        for (const hook of Array.isArray(rule?.hooks) ? rule.hooks : [rule]) {
          if (typeof hook?.command !== 'string' || !hook.command.trim()) continue;
          const { command, args = [], type = 'command', matcher = rule.matcher ?? '', statusMessage, ...options } = hook;
          if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string') || typeof matcher !== 'string') continue;
          const scope = [event, type, Array.isArray(rule.hooks) ? rule.if : undefined, Object.entries(options).sort(([a], [b]) => a.localeCompare(b))];
          const key = JSON.stringify([scope, matcher, command, args]);
          const exact = key.includes('CLAUDE_PLUGIN_ROOT') ? JSON.stringify([key, root]) : key;
          const tools = /^\w+(?:\|\w+)+$/.test(matcher) ? matcher.split('|').sort().join('|') : matcher;
          const words = type === 'command' && invocation(command, args, root);
          const normalized = words ? JSON.stringify([scope, tools, words]) : exact;
          purposes.push(type==='command' ? hookPurpose(event,words,command,args) : null);
          handlers.push({ event, exact, normalized });
        }
      }
    }
  }
  /** 報告不含命令、參數、路徑或指紋。 */
  const summary = group => ({ event: group[0].event, count: group.length });
  return {
    duplicateHooks: groups(handlers, item => item.exact).map(summary),
    similarHooks: groups(handlers, item => item.normalized)
      .filter(group => group.some(item => item.exact !== group[0].exact)).map(summary),
  };
}

/** 限定明示的本機 Markdown，僅輸出跨文件重複的長行數。 */
export function ruleOverlap(home, project, memory, files, scanMemory, readMemory, pluginDocs=new Set()) {
  // discoverFiles 回傳實際路徑，指定記憶可能仍經過家目錄或專案別名。
  const logical = project ? [home, project] : [home];
  const roots = [...new Set([...logical, ...logical.map(realRoot)])];
  const projectPrefix = project && pathKey(realRoot(project))+sep;
  const rules = new Map();
  const visited = new Set();
  const scanned = new Set();
  for (const [paths, remembered] of [[files, false], [memory, true]]) {
    for (const [index, file] of paths.entries()) {
      const path = safeRealPath(resolve(file), roots);
      if (!path || !/\.md$/i.test(path)) {
        if (remembered) throw new Error('記憶須為家目錄或專案下的 Markdown');
        continue;
      }
      const id = pathKey(path);
      if ((remembered ? scanned : visited).has(id)) continue;
      const reader = createReader();
      const text = remembered && readMemory ? readMemory(path,index) :
        reader.kind(path) === 'file' ? reader.readText(path) : undefined;
      if (text === undefined) {
        if (remembered) throw new Error('無法讀取指定記憶');
        continue;
      }
      if (remembered) {
        scanned.add(id);
        scanMemory?.(text, index + 1);
        if (visited.has(id)) continue;
      }
      visited.add(id);
      const distinct = new Map();
      const skill = /[\\/]skills[\\/]/i.test(path);
      const plugin = pluginDocs.has(id);
      let managed = false, number = 0;
      for (const raw of text.split(/\r?\n/)) {
        number++;
        const line = raw.trim().replace(/\s+/g, ' ');
        if (/^<!-- workflow-config:begin sha256=[a-f0-9]{64} -->$/.test(line)) managed = true;
        if (line==='<!-- workflow-config:end -->') managed = false;
        if (line.length < 20 || /^(#|<!--|\x60{3})/.test(line)) continue;
        // 同檔只計一次，任一次位於管理區塊外便須核對手動來源。
        if (!distinct.has(line) || (distinct.get(line).managed && !managed)) distinct.set(line,{managed,number});
      }
      for (const [line,{managed:onlyManaged,number:lineNumber}] of distinct) {
        const counts = rules.get(line) ?? { docs: 0, memories: 0, managed: 0, skill: 0, plugin: 0 };
        if (!remembered && !plugin && !skill) {
          const scope = projectPrefix && id.startsWith(projectPrefix) ? 'project' :
            /[\\/]\.codex[\\/]/i.test(path) ? 'codex' : /[\\/]\.claude[\\/]/i.test(path) ? 'claude' : 'user';
          const file = /^(AGENTS|CLAUDE|RTK)\.md$/i.test(basename(path)) ? basename(path) : 'import';
          (counts.locations ??= []).push({scope,file,document:index+1,line:lineNumber,managed:onlyManaged});
        }
        if (!remembered && plugin) counts.plugin++;
        else if (!remembered && skill) counts.skill++;
        else if (!remembered && onlyManaged) counts.managed++;
        counts[remembered ? 'memories' : 'docs']++;
        rules.set(line, counts);
      }
    }
  }
  const counts = [...rules.values()];
  const repeated = counts.filter(c=>c.docs>1);
  const manualOrigins = [];
  const ruleSources = {managed:0,pluginDocs:0,skillDocs:0,manual:0};
  for (const row of repeated) {
    const key = row.plugin ? 'pluginDocs' : row.skill ? 'skillDocs' : row.managed===row.docs ? 'managed' : 'manual';
    ruleSources[key]++;
    if (key==='manual') manualOrigins.push(row.locations);
  }
  return { memoryFiles: scanned.size, ruleSources, manualOrigins, duplicateRuleLines: repeated.length,
    memoryRuleLines: counts.filter(c => c.docs && c.memories).length,
    duplicateMemoryLines: counts.filter(c => c.memories > 1).length };
}
