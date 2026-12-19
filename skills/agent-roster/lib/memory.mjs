import { nameIndex } from './names.mjs';

/** 只比對已讀取的記憶和盤點資料，不存取記憶中的路徑或執行工具。 */
export function memoryScanner(inventory, codex, available, disabled, plugins, runtime, claudeAvailable) {
  const names = { claude:nameIndex(inventory, claudeAvailable, disabled), codex:nameIndex(codex, available) };

  /** 僅回報檔案參數序號、行號及分類，避免輸出私有識別字。 */
  return function scan(text, memory) {
    const findings = [];
    for (const [index, raw] of text.split(/\r?\n/).entries()) {
      const line = index + 1;
      if (/工具|技能|子代理|叫用|tool|skill|agent|`[$/]/i.test(raw)) {
        for (const [, prefix, name] of raw.matchAll(/`([$/]?)([\w-]+(?::[\w-]+)?)`/g)) {
          for (const agent of prefix === '$' ? ['codex'] : prefix === '/' ? ['claude'] : ['claude', 'codex']) {
            const { status: match } = names[agent].resolve(name);
            if (match === 'ok' || match === 'builtin') continue;
            const session = agent === 'codex' ? available : claudeAvailable;
            const status = match === 'missing' && !session?.length ? 'unknown' : match;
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
