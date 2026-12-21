import { doctor } from './doctor.mjs';
import { Invalid, read } from './source.mjs';

/** 日期僅接受真實存在的 UTC 日，避免日期溢位而延後提醒。 */
function day(value) {
  if (typeof value!=='string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10)===value ? ms : NaN;
}

/** 核對版本、到期日及兩端健康狀態。每筆僅提供建議，不執行異動。 */
export function lifecycle({home,data,core,policy,now=Date.now()}) {
  const rows = policy===undefined ? [] : JSON.parse(read(policy));
  const invalid = new Invalid('請核對生命週期清單的序號、版本、到期日及封存狀態');
  if (!Array.isArray(rows)) throw invalid;
  const policies = new Map();
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.index) || row.index<1 || row.index>data.sources.length ||
        policies.has(row.index) || typeof row.digest!=='string' || !/^[a-f0-9]{64}$/.test(row.digest) ||
        !Number.isFinite(day(row.expires)) || (row.archived!==undefined && typeof row.archived!=='boolean') ||
        Object.keys(row).some(k=>!['index','digest','expires','archived'].includes(k))) throw invalid;
    policies.set(row.index,row);
  }
  const {findings} = doctor({home,data,core,available:{}});
  const today = new Date(now).toISOString().slice(0,10);
  const items = data.sources.map((source,i)=>{
    const index = i+1;
    const row = policies.get(index);
    const enabled = source.enabled;
    const issues = findings.filter(r=>r.index===index).map(r=>r.code);
    if (!row || row.digest!==source.digest) {
      issues.push(row?'version-changed':'policy-missing');
      return {index,enabled,issues,advice:'review'};
    }
    const daysLeft = (day(row.expires)-day(today))/86400000;
    const state = daysLeft<=0?'expired':daysLeft<=30?'due-soon':'current';
    let advice = 'keep';
    if (issues.length) advice = 'review';
    else if (row.archived) advice = enabled.length?'disable':state==='current'?'restore':'keep-archived';
    else if (state==='expired') advice = enabled.length?'disable':'archive';
    else if (state==='due-soon') advice = 'review';
    return {index,enabled,issues,state,daysLeft,advice};
  });
  return {action:'lifecycle',today,items};
}
