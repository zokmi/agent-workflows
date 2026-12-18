import { join, resolve } from 'node:path';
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
    if (!enabled || !version) continue;
    for (const entry of cache.get(id) ?? []) {
      if (entry.version !== version) continue;
      items.push(...scanSkills(entry.reader, join(entry.path, 'skills'), 'plugin:' + id, true, id.split('@')[0]));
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

/** 只比對同事件、同 matcher、同類型且命令逐字相同的註冊。 */
export function duplicateHooks(configs, plugins = []) {
  const all = [...configs];
  for (const plugin of plugins) {
    if (!plugin.enabled || !plugin.hasHooks) continue;
    const root = plugin.installPath;
    const reader = createReader(root);
    all.push(reader.readJson(join(root, 'hooks', 'hooks.json')));
    const inline = reader.readJson(join(root, '.claude-plugin', 'plugin.json'))?.hooks;
    if (inline && typeof inline === 'object') all.push(inline);
  }
  const handlers = [];
  for (const config of all) {
    for (const [event, rules] of Object.entries(config?.hooks ?? {})) {
      if (!Array.isArray(rules)) continue;
      for (const rule of rules) {
        for (const hook of Array.isArray(rule?.hooks) ? rule.hooks : [rule]) {
          if (typeof hook?.command !== 'string' || !hook.command.trim()) continue;
          handlers.push({ event, key: JSON.stringify([event, rule.matcher ?? '', hook.type ?? 'command', hook.command]) });
        }
      }
    }
  }
  return groups(handlers, handler => handler.key).map(group => ({ event: group[0].event, count: group.length }));
}

/** 限定明示的本機 Markdown，僅輸出跨文件重複的長行數。 */
export function ruleOverlap(home, project, memory, files) {
  // discoverFiles 回傳實際路徑，指定記憶可能仍經過家目錄或專案別名。
  const logical = project ? [home, project] : [home];
  const roots = [...new Set([...logical, ...logical.map(realRoot)])];
  const rules = new Map();
  const visited = new Set();
  let memoryFiles = 0;
  for (const [paths, remembered] of [[files, false], [memory, true]]) {
    for (const file of paths) {
      const path = safeRealPath(resolve(file), roots);
      if (!path || !/\.md$/i.test(path)) {
        if (remembered) throw new Error('記憶須為家目錄或專案下的 Markdown');
        continue;
      }
      if (visited.has(pathKey(path))) continue;
      const reader = createReader();
      const text = reader.kind(path) === 'file' ? reader.readText(path) : undefined;
      if (text === undefined) {
        if (remembered) throw new Error('無法讀取指定記憶');
        continue;
      }
      visited.add(pathKey(path));
      if (remembered) memoryFiles++;
      for (const line of new Set(text.split(/\r?\n/).map(line => line.trim().replace(/\s+/g, ' ')))) {
        if (line.length < 20 || /^(#|<!--|\x60{3})/.test(line)) continue;
        const counts = rules.get(line) ?? { docs: 0, memories: 0 };
        counts[remembered ? 'memories' : 'docs']++;
        rules.set(line, counts);
      }
    }
  }
  const counts = [...rules.values()];
  return { memoryFiles, duplicateRuleLines: counts.filter(c => c.docs > 1).length,
    memoryRuleLines: counts.filter(c => c.docs && c.memories).length,
    duplicateMemoryLines: counts.filter(c => c.memories > 1).length };
}
