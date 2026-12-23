import { createHash } from 'node:crypto';
import { readFileSync, readSync } from 'node:fs';
import { read } from './local-file.mjs';
import { parseArgs } from 'node:util';

const kinds = ['missing','ambiguous','disabled','disabledSkills','duplicates','duplicatePlugins','identicalSkills','duplicateHooks','similarHooks',
  'hookOnly','hookCoverage','stateMismatch','versionMismatch','cacheMismatch','memory','health','skillHealth',
  'duplicateRuleLines','memoryRuleLines','duplicateMemoryLines','reviewChecks','execution','impact','policyDrift','pluginReview'];

/** 不回顯路徑與私人識別字，僅保留同範圍內可重複比對的短碼。 */
function key(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,16);
}

/** 將 compare 的不同來源統一為同一類別、平台及識別碼的數量。 */
function snapshot(raw) {
  if (!['installed','config'].includes(raw.codex.pluginSource) ||
      !Number.isSafeInteger(raw.overlap.memoryFiles) || raw.overlap.memoryFiles < 0 ||
      !Array.isArray(raw.claude.disabledSkills)) throw new Error();
  const counts = new Map();
  /** 統計同一項目，缺少必要數量時拒絕不完整報告。 */
  function add(agent, kind, ref, n = 1) {
    if (!Number.isSafeInteger(n) || n < 0 || ref === undefined || !kinds.includes(kind)) throw new Error();
    if (!n) return;
    const id = [agent, kind, key(ref)].join('/');
    counts.set(id, (counts.get(id) ?? 0) + n);
  }
  for (const agent of ['claude','codex']) {
    const side = raw[agent];
    if (raw.workflowConfig) {
      const state = raw.workflowConfig[agent].state;
      if (!['current','embedded','imported'].includes(state)) add(agent,'policyDrift',state);
    }
    if (side.reviewChecksApplied) {
      for (const row of side.reviewPlan) {
        if (row.route==='pending') add(agent,'reviewChecks',[row.review,row.reason]);
      }
    }
    for (const row of side.skillHealth ?? []) {
      for (const issue of row.issues) add(agent,'skillHealth',[row.name,issue]);
    }
    for (const { status, ref } of side.findings) add(agent, status, ref);
    for (const kind of ['duplicates','duplicatePlugins']) {
      for (const row of side[kind]) {
        if (!Array.isArray(row.sources) || row.sources.length < 2 || !row.name) throw new Error();
        add(agent, kind, [row.type,row.name], row.sources.length);
      }
    }
    for (const group of side.identicalSkills) add(agent, 'identicalSkills', group.map(r => [r.source,r.name]).sort());
    for (const kind of ['duplicateHooks','similarHooks']) {
      for (const row of side[kind]) {
        if (!Number.isSafeInteger(row.count) || row.count < 2 || !row.event) throw new Error();
        add(agent, kind, row.event, row.count);
      }
    }
    for (const event of raw.hookDifferences[agent + 'Only']) add(agent, 'hookOnly', event);
    for (const [id, health] of Object.entries(raw.health ?? {})) {
      for (const issue of health[agent].issues) add(agent, 'health', [id, issue]);
    }
  }
  for (const name of raw.claude.disabledSkills) add('claude','disabledSkills',name);
  for (const [id, item] of Object.entries(raw.plugins)) {
    for (const kind of ['stateMismatch','versionMismatch']) if (item[kind]) add('both', kind, id);
    if (item.codex.cacheMismatch) add('codex', 'cacheMismatch', id);
  }
  for (const row of raw.hookCoverage?.purposes ?? []) {
    if (row.parity && row.parity!=='matched' && (row.claude.evidence || row.codex.evidence)) {
      add('both','hookCoverage',[row.purpose,row.parity]);
    }
    for (const agent of ['claude','codex']) {
      if (row[agent].script==='failed') add(agent,'hookCoverage',[row.purpose,'script-failed']);
      if (row[agent].observed==='failed') add(agent,'hookCoverage',[row.purpose,'failed']);
      if (row.configuredOnly && row.configuredOnly!==agent && row[agent].observed!=='passed') {
        add(agent,'hookCoverage',[row.purpose,'unconfirmed']);
      }
    }
  }
  for (const row of raw.memoryFindings) add(row.agent, 'memory', [row.memoryId ?? row.memory,row.line,row.kind,row.status]);
  for (const kind of ['duplicateRuleLines','memoryRuleLines','duplicateMemoryLines']) {
    if (!Object.hasOwn(raw.overlap,kind)) throw new Error();
    add('both', kind, kind, raw.overlap[kind]);
  }
  for (const row of raw.execution ?? []) {
    if (row.outcome!=='passed' || row.prerequisite!=='unknown') {
      add(row.agent,'execution',[row.name,row.mode,row.outcome,row.prerequisite]);
    }
  }
  for (const row of raw.pluginReviews ?? []) {
    if (row.action !== 'none') add('both','pluginReview',[row.sources,row.action]);
  }
  for (const group of raw.resourceGroups ?? []) {
    for (const kind of group.impact ?? []) add('both','impact',[group.sources.map(s=>[s.agent,s.source,s.name]).sort(),kind]);
  }
  const inputs = [raw.codex.pluginSource,raw.overlap.memoryScope ?? raw.overlap.memoryFiles,Object.keys(raw.health ?? {}).sort()];
  // 避免省略實測時把先前的待審項目誤報為已消失，同時保留既有快照的範圍碼。
  const verifiedAgents = ['claude','codex'].filter(agent=>raw[agent].reviewChecksApplied);
  if (verifiedAgents.length) inputs.push(verifiedAgents);
  if (raw.baseline!==undefined) {
    const {analyzer,scope,cacheAligned} = raw.baseline;
    if (analyzer!==2 || !/^[a-f0-9]{64}$/.test(scope) || typeof cacheAligned!=='boolean') throw new Error();
    inputs.push([analyzer,scope,cacheAligned]);
  }
  if (raw.workflowConfig) inputs.push('policy-v1');
  if (raw.pluginReviews) inputs.push('plugin-review-v1');
  const scope = key(inputs);
  return { scope, counts: Object.fromEntries([...counts].sort()) };
}

/** 僅解析原始 JSON 或本工具 Markdown 末尾的資料區，拒絕不明欄位進入輸出。 */
function load(file,budget) {
  const raw = budget ? trendInput(file,budget) : readFileSync(file === '-' ? 0 : file,'utf8');
  const text = raw.replace(/^\uFEFF/,'').trim();
  const data = JSON.parse(/<!-- roster-v1 -->\r?\n```json\r?\n([^\r\n]+)\r?\n```$/.exec(text)?.[1] ?? text);
  const { scope, counts } = data.version === 1 ? data.snapshot : snapshot(data);
  if (typeof scope !== 'string' || !/^[a-f0-9]{16}$/.test(scope) || !counts || typeof counts !== 'object' ||
      Array.isArray(counts)) throw new Error();
  for (const [id,n] of Object.entries(counts)) {
    if (!/^(claude|codex|both)\/[a-zA-Z]+\/[a-f0-9]{16}$/.test(id) ||
        !kinds.includes(id.split('/')[1]) || !Number.isSafeInteger(n) || n < 1) throw new Error();
  }
  return { scope, counts };
}

/** 比對快照並產生可再匯入的 JSON 或 Markdown。 */
export function report(args) {
  try {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
      before: { type: 'string' }, format: { type: 'string', default: 'json' },
    } });
    if (positionals.length !== 1 || !['json','markdown'].includes(values.format) ||
        (values.before === '-' && positionals[0] === '-')) throw new Error();
    const current = load(positionals[0]);
    const old = values.before !== undefined ? load(values.before) : null;
    if (old && old.scope !== current.scope) throw new Error();
    const ids = new Set([...Object.keys(old?.counts ?? {}), ...Object.keys(current.counts)]);
    const delta = [...ids].sort().map(id => {
      const before = old?.counts[id] ?? 0, after = current.counts[id] ?? 0;
      const state = !old ? 'current' : !before ? 'added' : !after ? 'removed' : before === after ? 'unchanged' : 'changed';
      return { id, before, after, state };
    });
    const output = { version: 1, snapshot: current };
    if (values.format === 'json') return JSON.stringify({ ...output, delta },null,2);
    const labels = { current:'目前', added:'新增', removed:'未再出現', unchanged:'持續', changed:'數量變化' };
    return ['# 雙端健檢','', '| 平台／類別／識別碼 | 前次 | 本次 | 狀態 |','|---|---:|---:|---|',
      ...delta.map(row => '| ' + row.id + ' | ' + (old ? row.before : '—') + ' | ' + row.after + ' | ' + labels[row.state] + ' |'),
      '', '<!-- roster-v1 -->','```json', JSON.stringify(output), '```'].join('\n');
  } catch {
    throw new Error('請核對健檢報告格式、比對範圍及輸入檔案');
  }
}

/** 限制趨勢輸入的單檔及總量，標準輸入只讀至上限外一個位元組。 */
function trendInput(file,budget) {
  const limit = Math.min(4*1024*1024,budget.remaining);
  let text;
  if (file==='-') {
    const buffer = Buffer.alloc(limit+1);
    let offset = 0;
    while (offset<=limit) {
      const n = readSync(0,buffer,offset,buffer.length-offset,null);
      if (!n) break;
      offset += n;
    }
    if (offset>limit) throw new Error();
    text = new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,offset));
  } else text = read(file,limit);
  budget.remaining -= Buffer.byteLength(text);
  if (budget.remaining<0) throw new Error();
  return text;
}

/** 依輸入順序統計各輪持續、消失及再次出現的識別碼。 */
export function trend(args) {
  try {
    const {values,positionals} = parseArgs({args,allowPositionals:true,options:{format:{type:'string',default:'json'}}});
    if (positionals.length<2 || positionals.length>100 || !['json','markdown'].includes(values.format) ||
        positionals.filter(s=>s==='-').length>1) throw new Error();
    const budget = {remaining:16*1024*1024};
    const history = positionals.map(file=>load(file,budget));
    if (history.some(r=>r.scope!==history[0].scope)) throw new Error();
    const ids = new Set(history.flatMap(r=>Object.keys(r.counts)));
    if (ids.size*history.length>1000000) throw new Error();
    const rounds = history.map((_,i)=>({round:i+1,open:0,added:0,resolved:0,returned:0,persistent:0}));
    const items = [...ids].sort().map(id=>{
      const counts = history.map(r=>r.counts[id] ?? 0);
      let recurrences = 0, streak = 0, lastSeen = 0;
      for (const [i,n] of counts.entries()) {
        const round = rounds[i];
        if (!n) {
          if (streak) round.resolved++;
          streak = 0;
          continue;
        }
        round.open++;
        if (streak) round.persistent++;
        else if (lastSeen) {
          round.returned++;
          recurrences++;
        } else if (i) round.added++;
        lastSeen = i+1;
        streak++;
      }
      return {id,counts,recurrences,streak,lastSeen};
    });
    if (values.format==='json') return JSON.stringify({scope:history[0].scope,rounds,items},null,2);
    return ['# 健檢趨勢','','| 輪次 | 存在 | 新增 | 持續 | 消失 | 復發 |','|---|---|---|---|---|---|',
      ...rounds.map(r=>'| '+[r.round,r.open,r.added,r.persistent,r.resolved,r.returned].join(' | ')+' |'),
      '','| 識別碼 | 各輪數量 | 連續存在 | 復發次數 |','|---|---|---|---|',
      ...items.map(r=>'| '+[r.id,r.counts.join(' → '),r.streak,r.recurrences].join(' | ')+' |')].join('\n');
  } catch { throw new Error('請按時間順序提供 2 至 100 份相同範圍的健檢報告'); }
}
