import { positiveLines } from './infer-refs.mjs';

/** 只核對第三方技能，清單無法確認的版本和市場衝突留給人工檢查。 */
function problem({ agent, plugin, skill, market, version }, { active, skipped, inventory }) {
  const sources = inventory.filter(row => row.agent === agent && row.id.startsWith(plugin + '@'));
  const current = active.find(item => item.agent === agent && item.plugin === plugin);
  const skip = skipped.find(item => item.agent === agent && item.plugin === plugin);
  if (!current) {
    if (skip) return skip.reason;
    if (sources.some(row => row.enabled)) return;
    return sources.length ? 'plugin-disabled' : 'plugin-missing';
  }
  if (market && current.market && market !== current.market) return 'market-mismatch';
  if (sources.some(row => row.enabled && row.overrides?.[plugin + ':' + skill] === 'off')) return 'skill-disabled';
  if (!current.skills.some(item => item.name === skill)) return 'skill-missing';
  if (version && version !== current.version) return 'outdated';
}

/** 彙整明確分端的版本標記，避免在另一端的技能副本新增或更新引用。 */
export function referenceScope(text) {
  const markers = new Map();
  for (const [, plugin, agent] of text.matchAll(/^[ \t]*<!-- plugin-ref ([\w-]+)(?: agent=(claude|codex))? version=[\w.+-]+ -->[ \t]*$/gm)) {
    if (!markers.has(plugin)) markers.set(plugin, new Set());
    markers.get(plugin).add(agent);
  }
  return markers;
}

/** 回報原稿行號與引用識別字，不輸出文件段落。 */
export function checkRefs(text, target, hosts, catalog) {
  const markers = referenceScope(text);
  const issues = [];
  const positions = [];
  const lines = positiveLines(text, positions);
  for (const [i, raw] of lines.entries()) {
    const line = positions[i];
    /** 指定平台的快取路徑只查該端，共用文件分端核對。 */
    function inspect(ref, owner) {
      if (ref.plugin === 'agent-workflows') return;
      for (const agent of hosts) {
        if (owner ? owner !== agent : target.owner && target.owner !== agent) continue;
        const scope = markers.get(ref.plugin);
        if (!ref.market && scope && !scope.has(undefined) && !scope.has(agent)) continue;
        const reason = problem({ ...ref, agent }, catalog);
        if (reason) issues.push({ line, agent, ...ref, reason });
      }
    }
    for (const [, owner, market, plugin, version, skill] of raw.replaceAll('\\', '/').matchAll(
      /(?<![\w.-])(?:\.(claude|codex)\/)?plugins\/cache\/([\w.-]+)\/([\w-]+)\/([\w.+-]+)\/skills\/([\w-]+)/g)) {
      inspect({ plugin, skill, market, version }, owner);
    }
    for (const match of raw.matchAll(/(?<![\w.:/-])\/?([a-zA-Z][\w-]*):([a-zA-Z][\w-]*)(?![\w:-])/g)) {
      const [id, plugin, skill] = match;
      if (/(?:key|token|pass(?:wd|word)?|pwd|secret|auth(?:orization)?|credentials?|cookie|bearer|signature|sessionid)$/i.test(plugin.replace(/[-_]/g, ''))) continue;
      const known = markers.has(plugin) || catalog.active.some(row => row.plugin === plugin) ||
        catalog.inventory.some(row => row.id.startsWith(plugin + '@'));
      if (!known) {
        if (/[A-Z]/.test(id) || /^(node|https?|mailto|urn|data|npm|tel|file|git|ssh|build|test|lint|dev|start)$/.test(plugin)) continue;
        const prefix = raw.slice(0, match.index);
        if (/(?:npm|yarn|pnpm|bun)(?: run)?\s+$/i.test(prefix)) continue;
        if (!id.startsWith('/') && !prefix.endsWith('`') && raw.trim() !== id &&
            !/(?:使用|呼叫|叫用|執行|invoke|use|run)\s*$/i.test(prefix)) continue;
      }
      inspect({ plugin, skill }, id.startsWith('/') ? 'claude' : undefined);
    }
  }
  return issues;
}
