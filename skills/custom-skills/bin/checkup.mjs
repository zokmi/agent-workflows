import { hash, memoryKey } from '../../agent-roster/lib/memory-index.mjs';
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathKey } from '../../agent-roster/lib/paths.mjs';
import { Invalid, local, read } from './source.mjs';
import { groupSuggestions } from './suggest.mjs';
import { currentBaseline } from './baseline.mjs';

const day = 86400000;

/** 只檢查清單列出的專案，未登記文件只計數、不讀取內容。 */
function compareFiles(records,root) {
  if (!lstatSync(local(root)).isDirectory()) throw new Invalid('請提供有效的記憶根目錄');
  const projects = new Map();
  const result = {changed:[],missing:[],unverified:[],added:0};
  for (const [index,row] of records.entries()) {
    memoryKey(row);
    const dir = local(join(root,row.project,'memory'));
    const id = pathKey(dir);
    if (!projects.has(id)) {
      const files = lstatSync(dir,{throwIfNoEntry:false}) ? readdirSync(dir,{withFileTypes:true}) : [];
      projects.set(id,new Set(files.filter(f=>f.isFile() && /\.md$/i.test(f.name)).map(f=>pathKey(join(dir,f.name)))));
    }
    const path = local(join(dir,row.file));
    projects.get(id).delete(pathKey(path));
    const present = lstatSync(path,{throwIfNoEntry:false});
    if (row.missing===true) {
      result.reopened ??= [];
      if (present) result.reopened.push(index+1);
    } else if (!present) result.missing.push(index+1);
    else if (typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)) result.unverified.push(index+1);
    else if (hash(read(path)) !== row.sha256) result.changed.push(index+1);
  }
  for (const extra of projects.values()) result.added += extra.size;
  return result;
}

/** 上次寫入若中斷或內容不符，不能只憑檔名延後本期檢查。 */
function verifyReport(dir,id,file) {
  try {
    const prior = JSON.parse(read(join(dir,file),2*1024*1024));
    if (prior.action==='memory-check' && prior.written===true && prior.report===id+'/'+file &&
        /^[a-f0-9]{64}$/.test(prior.inventory) && Number.isInteger(prior.total) &&
        Number.isInteger(prior.pending) && Array.isArray(prior.suggestions)) return;
  } catch { /* 讀取及解析錯誤都不帶出私人路徑或內容。 */ }
  throw new Invalid('請核對歷史報告的完整性');
}

/** 依 UTC 日期判定到期日，兩端共用同一個本機報告目錄及防重複檔名。 */
export function checkup({home,file,root,days,apply,now=Date.now()}) {
  if (!Number.isInteger(days) || days<1 || days>365) throw new Invalid('間隔必須為 1 到 365 天');
  const {raw,active} = currentBaseline({home,file,root});
  // 核准新基準後當天即可重跑，原排程及舊版報告均保留。
  const scope = [pathKey(local(file)),root ? pathKey(local(root)) : null];
  if (active) scope.push(active);
  const id = hash(JSON.stringify(scope));
  const dir = local(join(home,'.agent-workflows/checkups',id));
  const entries = lstatSync(dir,{throwIfNoEntry:false}) ? readdirSync(dir) : [];
  const last = entries.filter(s=>/^\d{4}-\d{2}-\d{2}\.json$/.test(s)).sort().at(-1);
  const today = new Date(now).toISOString().slice(0,10);
  const dueAt = last ? Date.parse(last.slice(0,10))+days*day : Date.parse(today);
  if (last) {
    const date = last.slice(0,10);
    if (!Number.isFinite(dueAt) || date>today || new Date(date).toISOString().slice(0,10)!==date) {
      throw new Invalid('請核對日期及歷史報告');
    }
    verifyReport(dir,id,last);
  }
  const due = now>=dueAt;
  const written = !!apply && due;
  const next = new Date(written ? Date.parse(today)+days*day : dueAt).toISOString();
  const result = {action:'memory-check',days,due,next,written,active,report:id+'/'+today+'.json'};
  if (apply && !due) return {...result,report:id+'/'+last};
  const {records} = JSON.parse(raw);
  const {total,pending,skipped,suggestions} = groupSuggestions(records);
  const drift = root ? compareFiles(records,root) : null;
  const report = {...result,inventory:hash(raw),total,pending,drift,skipped,suggestions};
  if (written) {
    mkdirSync(dir,{recursive:true,mode:0o700});
    const name = today+'.json';
    try {
      writeFileSync(local(join(dir,name)),JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      verifyReport(dir,id,name);
      return {...result,due:false,written:false};
    }
  }
  return report;
}

/** 前景模式不安裝系統服務，長期等待期間每天重新核對兩端共同的到期狀態。 */
export function watchCheckups(options,initial,onError) {
  const wait = Math.min(day,Math.max(1000,Date.parse(initial.next)-Date.now()));
  setTimeout(()=>{
    try {
      const result = checkup(options);
      if (result.written) console.log(JSON.stringify(result));
      watchCheckups(options,result,onError);
    } catch (error) { onError(error); }
  },wait);
}
