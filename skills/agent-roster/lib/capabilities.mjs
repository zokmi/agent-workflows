import { read } from './local-file.mjs';
import { validName } from './review-routes.mjs';

/** 只接納明確的本機觀測結果，不允許輸入或執行探測命令。 */
export function readChecks(path) {
  try {
    return JSON.parse(read(path).replace(/^\uFEFF/,''));
  } catch {
    throw new Error('無法讀取健檢證據');
  }
}

/** 保留設定及會話差異。清單可見、權限宣告均不得當成實際呼叫結果。 */
export function skillHealth(agent,items,session,checks,disabled=[],configs=[]) {
  const invalid = new Error('技能實測資料錯誤');
  if (!Array.isArray(checks)) throw invalid;
  const probes = new Map();
  const outcomes = ['allowed','blocked','unknown'];
  for (const row of checks) {
    if (!row || !['claude','codex'].includes(row.agent) || !validName(row.name) ||
        Object.keys(row).some(k=>!['agent','name','automatic','manual'].includes(k)) ||
        ['automatic','manual'].some(k=>Object.hasOwn(row,k) && !outcomes.includes(row[k]))) throw invalid;
    if (row.agent!==agent) continue;
    if (probes.has(row.name)) throw invalid;
    probes.set(row.name,row);
  }
  const denied = new Set();
  for (const config of configs) {
    const rules = config?.permissions?.deny;
    if (!Array.isArray(rules)) continue;
    for (const rule of rules) {
      const match = typeof rule==='string' && /^Skill\(([\w-]+(?::[\w-]+)?)\)$/.exec(rule);
      if (match) denied.add(match[1]);
    }
  }
  const inactive = items.filter(item=>item.type==='skill' && !item.enabled && validName(item.name));
  const names = new Set([...disabled,...denied,...probes.keys(),...inactive.map(item=>item.name)]);
  return [...names].sort().map(name=>{
    const matches = items.filter(item=>item.type==='skill' && item.name===name);
    const off = disabled.includes(name) || (matches.length>0 && matches.every(item=>!item.enabled));
    const listed = session?.includes(name) ?? null;
    const {automatic='unknown',manual='unknown'} = probes.get(name) ?? {};
    const issues = [];
    if (matches.length>1) issues.push('multiple-sources');
    if (off && listed) issues.push('off-listed');
    if (off || denied.has(name)) {
      if (automatic==='unknown') issues.push('automatic-unverified');
      if (automatic==='allowed') issues.push('automatic-allowed');
      if (manual==='allowed') issues.push('manual-allowed');
    } else if (automatic==='blocked') issues.push('automatic-blocked');
    if (listed===false && (automatic==='allowed' || manual==='allowed')) issues.push('unlisted-allowed');
    return {name,installed:matches.length>0,disabled:off,denied:denied.has(name),listed,automatic,manual,issues};
  });
}
