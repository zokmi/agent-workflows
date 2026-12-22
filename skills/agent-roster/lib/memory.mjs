import { nameIndex } from './names.mjs';

/** 只比對已讀取的記憶和盤點資料，不存取記憶中的路徑或執行工具。 */
export function memoryScanner(inventory, codex, available, disabled, plugins, runtime, claudeAvailable) {
  const names = { claude:nameIndex(inventory, claudeAvailable, disabled), codex:nameIndex(codex, available) };

  /** 僅回報檔案參數序號、行號及分類，避免輸出私有識別字。 */
  return function scan(text, memory) {
    const findings = [];
    let fence = '';
    for (const [index, raw] of text.split(/\r?\n/).entries()) {
      const line = index + 1;
      const marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = '';
        continue;
      }
      if (fence || (/曾使用|曾經|歷史(?:紀錄|路徑|案例)|過去使用|已移除|已棄用|previously used|deprecated/i.test(raw) &&
          !/目前|改用|現在|仍須|仍需|now use/i.test(raw))) continue;
      if (/工具|技能|子代理|叫用|tool|skill|agent|`[$/]/i.test(raw)) {
        for (const matchToken of raw.matchAll(/`([$/]?)([\w-]+(?::[\w-]+)?)`/g)) {
          const [,prefix,name] = matchToken;
          if (name.startsWith('-')) continue;
          // 明示叫用、前綴及已知名稱優先，避免同一行中的真實技能被元件名稱掩蓋。
          if (!prefix && !name.includes(':') && !names.claude.known.has(name) && !names.codex.known.has(name) &&
              /^(?:(?:nb|mat|ng|nz)-[\w-]+|imports|exports|providers|declarations|boolean|string|number|int|void|true|false|null|undefined|any)$/i.test(name) &&
              !/(?:叫用|呼叫|執行|使用技能|invoke|run)\s*$/i.test(raw.slice(0,matchToken.index))) continue;
          if (!prefix && !name.includes(':') &&
              (/^(Read|Write|Edit|Bash|Grep|Glob|Task|Agent|WebFetch|WebSearch|TodoWrite|exec_command|apply_patch|git|npm|node|npx|gh)$/.test(name) ||
               (/[a-z][A-Z]|_/.test(name) && !names.claude.known.has(name) && !names.codex.known.has(name)))) continue;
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
