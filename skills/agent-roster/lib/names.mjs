// @ts-check
/** @typedef {import('./inventory.mjs').Inventory} Inventory */
/** @typedef {'ok'|'builtin'|'disabled'|'missing'|'ambiguous'} Status */

/**
 * 名稱以完整識別字去重。完整引用只查本名，短名須唯一。插件識別字不參與技能短名競爭。
 * @param {Inventory} inventory
 * @param {string[]} [available] 本輪能力清單
 * @param {string[]} [disabled] 停用的技能
 */
export function nameIndex(inventory, available = [], disabled = []) {
  /** @type {Map<string,Map<string,Status>>} */
  const entries = new Map();
  /** 先登記完整名稱，僅將最後一段作為短名。 @param {string} name @param {Status} state */
  function register(name, state) {
    for (const key of new Set([name, name.split(':').pop() || name])) {
      const group = entries.get(key) ?? new Map();
      const previous = group.get(name);
      if (!previous || state === 'ok' || previous === 'disabled') group.set(name, state);
      entries.set(key, group);
    }
  }
  for (const item of inventory.items) register(item.name, item.enabled ? 'ok' : 'disabled');
  // 盤點已套用停用覆寫，補列未安裝的停用名稱。明示會話可證明目前仍有同名能力。
  for (const name of disabled) register(name, 'disabled');
  for (const name of available) register(name, 'builtin');
  const known = new Set(entries.keys());
  /** @type {Map<string,{name:string,enabled:boolean}[]>} */
  const plugins = new Map();
  for (const plugin of inventory.plugins) {
    for (const key of [plugin.name, plugin.id.replace('@', ':')]) {
      known.add(key);
      plugins.set(key, [...(plugins.get(key) ?? []), { name: plugin.id, enabled: plugin.enabled }]);
    }
  }

  /**
   * 保留歧義候選供人工改用全名，不讓它們消除未使用警告。
   * @param {string} ref
   * @returns {{status:Status,resolved:string[],candidates?:string[]}}
   */
  function resolve(ref) {
    const group = entries.get(ref);
    if (group) {
      const active = [...group.keys()].filter(name => group.get(name) !== 'disabled');
      if (active.length > 1) return { status:'ambiguous', resolved:[], candidates:active.sort() };
      if (active.length) return { status:group.get(active[0]) ?? 'missing', resolved:active };
      return { status:'disabled', resolved:[...group.keys()] };
    }
    const matches = plugins.get(ref) ?? [];
    const enabled = matches.filter(item => item.enabled);
    return { status:enabled.length ? 'ok' : matches.length ? 'disabled' : 'missing',
      resolved:(enabled.length ? enabled : matches).map(item => item.name) };
  }
  return { known, resolve };
}
