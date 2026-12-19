/** 只比對已讀取的記憶和盤點資料，不存取記憶中的路徑或執行工具。 */
export function memoryScanner(inventory, codex, available, disabled, plugins, runtime) {
  const names = { claude: new Map(), codex: new Map() };
  for (const [agent, items] of [['claude', inventory.items], ['codex', codex.items]]) {
    for (const item of items) {
      for (const key of [item.name, item.name.split(':').at(-1)]) {
        if (!names[agent].get(key)) names[agent].set(key, item.enabled);
      }
    }
  }
  for (const plugin of inventory.plugins) names.claude.set(plugin.id.replace('@', ':'), plugin.enabled);
  for (const name of disabled) names.claude.set(name, false);
  for (const name of available ?? []) {
    names.codex.set(name, true);
    names.codex.set(name.split(':').at(-1), true);
  }

  /** 僅回報檔案參數序號、行號及分類，避免輸出私有識別字。 */
  return function scan(text, memory) {
    const findings = [];
    for (const [index, raw] of text.split(/\r?\n/).entries()) {
      const line = index + 1;
      if (/工具|技能|子代理|叫用|tool|skill|agent|`[$/]/i.test(raw)) {
        for (const [, prefix, name] of raw.matchAll(/`([$/]?)([\w-]+(?::[\w-]+)?)`/g)) {
          for (const agent of prefix === '$' ? ['codex'] : prefix === '/' ? ['claude'] : ['claude', 'codex']) {
            const enabled = names[agent].get(name);
            if (enabled) continue;
            const status = enabled === false ? 'disabled' :
              agent === 'codex' && available?.length ? 'missing' : 'unknown';
            findings.push({ memory, line, agent, kind: 'reference', status });
          }
        }
      }
      const paths = /\.(claude|codex)\/plugins\/cache\/([\w-]+)\/([\w-]+)\/([\w.+-]+)(?=\/|\s|`|$)/g;
      for (const [, agent, market, name, version] of raw.replaceAll('\\', '/').matchAll(paths)) {
        const plugin = plugins[name + '@' + market]?.[agent];
        const actual = agent === 'codex' ? plugin?.runtime : plugin;
        const status = actual?.enabled === false || actual?.state === 'disabled' ||
          (!runtime && plugin?.state === 'disabled') ? 'disabled'
          : !actual?.version ? (agent === 'codex' && runtime && !actual ? 'unlisted' : 'unknown')
          : actual.version !== version ? 'outdated' : null;
        if (status) findings.push({ memory, line, agent, kind: 'pluginPath', status });
      }
    }
    return findings;
  };
}
