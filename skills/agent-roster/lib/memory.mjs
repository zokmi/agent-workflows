import { createHash } from 'node:crypto';
import { nameIndex } from './names.mjs';

/** 只比對已讀取的記憶和盤點資料，不存取記憶中的路徑或執行工具。 */
export function memoryScanner(inventory, codex, available, disabled, plugins, runtime, claudeAvailable) {
  const names = { claude:nameIndex(inventory, claudeAvailable, disabled), codex:nameIndex(codex, available) };

  /** 僅回報檔案參數序號、行號及分類，避免輸出私有識別字。 */
  return function scan(text, memory, observe) {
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
      if (fence) continue;
      const historical = /曾使用|曾經|歷史(?:紀錄|路徑|案例)|過去使用|已移除|已棄用|previously used|deprecated/i.test(raw) &&
          !/目前|改用|現在|仍須|仍需|now use/i.test(raw);
      /** 舊版提示排除歷史行，分類預覽則保留所有疑似引用。 */
      function record(finding) {
        if (!historical) findings.push(finding);
        observe?.(finding,historical);
      }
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
            record({ memory, line, agent, kind: 'reference', status });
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
        if (status) record({ memory, line, agent, kind: 'pluginPath', status });
      }
    }
    return findings;
  };
}

/** 狀態只採用核准欄位。歷史記錄保留供追溯，未知會話不推論引用失效。 */
export function memoryReview(finding,status,historical) {
  const context = status==='已封存' ? 'archived' : status==='過期' ? 'expired' :
    historical ? 'historical' : status==='待確認' ? 'pending' : status==='有效' ? 'current' : 'unspecified';
  const action = ['historical','archived'].includes(context) ? 'retain-history' :
    context==='expired' ? 'review-expiry' : finding.status==='unknown' ? 'verify-session' :
    finding.status==='disabled' ? 'respect-policy' : 'check-reference';
  return {...finding,context,action};
}

/** 只保留段落摘要與位置，不回傳內容、主題、檔名或內部比對鍵。 */
export function paragraphIndex() {
  const groups = new Map();
  /** 忽略前置資料、標題、註解及程式碼，只在空行或區塊邊界分段。 */
  function collect(text,memory,row) {
    let lines = [], start = 0, fence = '', comment = false, front = false;
    const status = ['有效','待確認','已封存','過期'].includes(row?.status) ? row.status : 'unknown';
    /** 正規化水平空白，保留換行及大小寫，避免只因片段相似就建議整併。 */
    function flush() {
      const body = lines.join('\n');
      if (body.length>=20) {
        const key = createHash('sha256').update(body).digest('hex');
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push({memory,start,end:start+lines.length-1,status,
          ...(row ? {memoryId:row.identity} : {})});
      }
      lines=[];
    }
    for (const [i,raw] of text.split(/\r?\n/).entries()) {
      const line = raw.trim().replace(/[ \t]+/g,' ');
      if (i===0 && line==='---') { front=true; continue; }
      if (front) { if (line==='---' || line==='...') front=false; continue; }
      if (fence) {
        if (line.startsWith(fence) && [...line].every(ch=>ch===fence[0])) fence='';
        continue;
      }
      if (comment || line.includes('<!--')) {
        flush();
        comment=line.lastIndexOf('<!--')>line.lastIndexOf('-->') || !line.includes('-->');
        continue;
      }
      const marker = /^(\x60{3,}|~{3,})/.exec(line)?.[1];
      if (marker) { flush(); fence=marker; continue; }
      if (!line || /^#|^---$/.test(line) || /^(?: {4}|\t)/.test(raw)) { flush(); continue; }
      if (!lines.length) start=i+1;
      lines.push(line);
    }
    flush();
  }
  /** 不自動決定正本，涉及舊紀錄時優先保留歷史。 */
  function preview() {
    const result=[];
    for (const locations of groups.values()) {
      if (new Set(locations.map(l=>l.memory)).size<2) continue;
      const historical=locations.some(l=>['已封存','過期'].includes(l.status));
      result.push({action:historical?'retain-history':'review-merge',locations});
    }
    return result;
  }
  return {collect,preview};
}
