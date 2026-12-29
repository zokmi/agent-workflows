import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { local, read } from './local-file.mjs';
import { pathKey } from './paths.mjs';
import { runtimePlugins } from './overlap.mjs';
import { skillCatalog } from './infer-refs.mjs';

/** 僅解析安裝清單，避免錯誤訊息帶出設定或 CLI 的私人內容。 */
function json(text) {
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('無法解析插件設定或清單'); }
}

/** 讀取可選的本機 JSON，已存在但損毀時停止。 */
function settings(path) {
  return existsSync(local(path)) ? json(read(path)) : {};
}

/** 在使用者家目錄執行固定命令，離線或隔離家目錄可直接提供安裝清單。 */
function codexRows(home, file) {
  let text;
  if (file !== undefined) text = file === '-' ? readFileSync(0, 'utf8') : read(file, 16 * 1024 ** 2);
  else {
    if (pathKey(home) !== pathKey(homedir()) ||
        (process.env.CODEX_HOME && pathKey(process.env.CODEX_HOME) !== pathKey(join(home, '.codex')))) {
      throw new Error('自訂家目錄請提供對應的 --codex-plugins 清單');
    }
    if (!existsSync(local(join(home, '.codex')))) return [];
    const result = spawnSync('codex', ['plugin', 'list', '--json'], {
      cwd: home, encoding: 'utf8', windowsHide: true, timeout: 300000, maxBuffer: 16 * 1024 ** 2,
    });
    if (result.status !== 0) {
      const reason = result.error?.code === 'ETIMEDOUT' ? '逾時' : '失敗';
      throw new Error('codex plugin list --json ' + reason + '，請用 --codex-plugins 或 --agent claude');
    }
    text = result.stdout;
  }
  const rows = json(text)?.installed;
  if (!Array.isArray(rows)) throw new Error('需要 codex plugin list --json 的 installed 清單');
  return [...runtimePlugins(rows)].map(([id, { version, enabled }]) => ({ id, version, enabled, agent: 'codex' }));
}

/** 合併各層啟用設定，只採用作用域相符的 Claude 安裝紀錄。 */
function claudeRows(home, project) {
  const base = join(home, '.claude');
  const configs = [settings(join(base, 'settings.json'))];
  if (project) for (const file of ['settings.json', 'settings.local.json']) {
    configs.push(settings(join(project, '.claude', file)));
  }
  const flags = Object.assign(Object.create(null), ...configs.map(c => c.enabledPlugins));
  const overrides = Object.assign(Object.create(null), ...configs.map(c => c.skillOverrides));
  const installed = settings(join(base, 'plugins', 'installed_plugins.json')).plugins ?? {};
  return [...new Set([...Object.keys(flags), ...Object.keys(installed)])].map(id => {
    const entries = Array.isArray(installed[id]) ? installed[id] : [];
    const scoped = entries.filter(e => project && typeof e?.projectPath === 'string' && pathKey(e.projectPath) === pathKey(project));
    const matches = scoped.length ? scoped : entries.filter(e => e?.scope === 'user');
    const entry = matches.length === 1 ? matches[0] : undefined;
    return { id, agent: 'claude', enabled: flags[id] === true, version: entry?.version, installPath: entry?.installPath, overrides };
  });
}

/** 每次命令只查詢一次 Codex，依各作用域建立獨立且可追溯的技能清單。 */
export function discovery(home, options) {
  const codex = options.agent === 'claude' ? [] : codexRows(home, options['codex-plugins']);
  const cache = new Map();
  return project => {
    const inventory = options.agent === 'codex' ? codex : [...claudeRows(home, project), ...codex];
    const rows = inventory.filter(row => row.enabled);
    const active = [];
    const skipped = [];
    for (const { id, agent, version: raw, installPath, overrides } of rows) {
      const [plugin, market] = id.split('@');
      if (plugin === 'agent-workflows' || market === 'zokmi-workflows' ||
          (agent === 'codex' && ['openai-bundled', 'openai-primary-runtime', 'openai-curated-remote'].includes(market))) continue;
      if (!/^[a-zA-Z0-9][\w-]*@[a-zA-Z0-9][\w.-]*$/.test(id)) throw new Error('插件識別碼不合法');
      const version = typeof raw === 'string' && /^[a-zA-Z0-9][\w.+-]*$/.test(raw) ? raw : null;
      const info = { agent, plugin, market, version };
      let reason;
      if (rows.some(row => row.agent === agent && row.id !== id && row.id.startsWith(plugin + '@'))) reason = 'ambiguous';
      else if (!version) reason = 'unknown-version';
      else if (agent === 'claude' && (typeof installPath !== 'string' ||
          pathKey(installPath) !== pathKey(join(home, '.claude/plugins/cache', market, plugin, version)))) reason = 'install-path';
      else {
        const key = JSON.stringify(info);
        if (!cache.has(key)) cache.set(key, skillCatalog({ home, ...info }));
        const catalog = cache.get(key);
        const skills = catalog.skills.filter(skill => overrides?.[plugin + ':' + skill.name] !== 'off');
        if (skills.length) active.push({ ...info, skills, hosts: catalog.hosts });
        else reason = catalog.status === 'ready' ? 'skills-disabled' : catalog.status;
      }
      if (reason) skipped.push({ ...info, reason });
    }
    return { active, skipped, inventory };
  };
}
