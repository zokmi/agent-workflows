import { join } from 'node:path';
import { createReader } from './fs-guard.mjs';
import { detect } from './inventory.mjs';
import { audit, discoverFiles } from './workflow-audit.mjs';

/** 只認明確插件表和布林值。遇到多行字串停止解析，避免將內容當作設定。 */
function codexStates(text = '') {
  const states = new Map();
  let id;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.includes('"""') || line.includes("'''")) break;
    if (line.startsWith('[')) {
      id = /^\[plugins\.(["'])([\w-]+@[\w-]+)\1\]\s*(?:#.*)?$/.exec(line)?.[2];
      if (id) states.set(id, undefined);
    }
    const value = /^enabled\s*=\s*(true|false)\s*(?:#.*)?$/.exec(line);
    if (id && value) states.set(id, value[1] === 'true');
  }
  return states;
}

/** 只列設定明確啟用且 manifest 名稱吻合的快取候選版本。 */
function cachedVersions(reader, home, id) {
  const [name, market] = id.split('@');
  const root = join(home, '.codex', 'plugins', 'cache', market, name);
  const versions = new Set();
  for (const dir of reader.list(root)) {
    const manifest = reader.readJson(join(root, dir, '.codex-plugin', 'plugin.json'));
    if (manifest?.name === name && typeof manifest.version === 'string') versions.add(manifest.version);
  }
  return [...versions].sort();
}

/** 保留啟用、停用與未知三種狀態。 */
function state(value) {
  return value === true ? 'enabled' : value === false ? 'disabled' : 'unknown';
}

/** 只回傳 Hook 事件名稱及技能引用，省略命令、路徑與文件原文。 */
function summarize(options, inventory, settings, available) {
  const report = audit(inventory, discoverFiles(options), available);
  const events = settings.flatMap(setting => Object.entries(setting?.hooks ?? {})
    .filter(([, handlers]) => Array.isArray(handlers) && handlers.length)
    .map(([event]) => event));
  return {
    hooks: [...new Set(events)].sort(),
    documents: report.files.length,
    findings: report.findings.map(({ ref, status, line }) => ({ ref, status, line })),
    duplicates: inventory.duplicates,
  };
}

/** 合併相同插件 ID，比較兩端的設定與工作流覆蓋。 */
export function compare({ home, project, available }) {
  const user = createReader(home);
  const local = project && createReader(project);
  const claude = { home, project, agent: 'claude' };
  const codex = { home, project, agent: 'codex' };
  const inventory = detect(claude);
  const configs = [user.readJson(join(home, '.claude', 'settings.json'))];
  if (local) {
    for (const file of ['settings.json', 'settings.local.json']) configs.push(local.readJson(join(project, '.claude', file)));
  }
  const flags = Object.assign(Object.create(null), ...configs.map(config => config?.enabledPlugins));
  const states = codexStates(user.readText(join(home, '.codex', 'config.toml')));
  const installed = new Map(inventory.plugins.map(plugin => [plugin.id, plugin]));
  const ids = new Set([...installed.keys(), ...Object.keys(flags), ...states.keys()]);
  const plugins = Object.fromEntries([...ids].sort().map(id => {
    const plugin = installed.get(id);
    const candidates = states.get(id) ? cachedVersions(user, home, id) : [];
    return [id, {
      claude: { state: state(flags[id]), version: plugin?.version || null, hasHooks: plugin?.hasHooks ?? null },
      codex: { state: state(states.get(id)), candidates },
      stateMismatch: state(flags[id]) !== state(states.get(id)),
      versionMismatch: flags[id] === true && plugin?.version && candidates.length ? !candidates.includes(plugin.version) : null,
    }];
  }));
  const hooks = [user.readJson(join(home, '.codex', 'hooks.json'))];
  if (local) hooks.push(local.readJson(join(project, '.codex', 'hooks.json')));
  const a = summarize(claude, inventory, configs, []);
  const b = summarize(codex, detect(codex), hooks, available);
  return {
    plugins, claude: a, codex: b,
    hookDifferences: {
      claudeOnly: a.hooks.filter(event => !b.hooks.includes(event)),
      codexOnly: b.hooks.filter(event => !a.hooks.includes(event)),
    },
  };
}
