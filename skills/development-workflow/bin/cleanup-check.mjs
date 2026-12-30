import { rejectDirectEntry } from '../../agent-roster/lib/cli-entry.mjs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { lstatSync, readdirSync, readFileSync, mkdirSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { local, read } from '../../agent-roster/lib/local-file.mjs';
import { pathKey, realRoot } from '../../agent-roster/lib/paths.mjs';
import { runtimePlugins } from '../../agent-roster/lib/overlap.mjs';

/** 只接受明確插件及遞增的穩定版號，避免誤指另一個快取。 */
function options() {
  const string = {type:'string'};
  const {values:v} = parseArgs({options:{
    home:string, project:string, agent:string, plugin:string, from:string, to:string,
    processes:string, quarantine:{type:'boolean'}, expect:string, tasks:string, 'codex-plugins':string, extra:{type:'string',multiple:true},
  }});
  if (!['claude','codex'].includes(v.agent) || !/^[\w-]+@[\w-]+$/.test(v.plugin)) throw new Error();
  if (!!v.quarantine!==(v.expect!==undefined) || (v.quarantine && (!v.processes || !/^[a-f0-9]{64}$/.test(v.expect)))) throw new Error();
  const versions = [v.from,v.to];
  if (versions.some(s=>!/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(s))) throw new Error();
  const next = v.to.split('.').map(Number);
  const delta = v.from.split('.').map((x,i)=>next[i]-Number(x)).find(n=>n!==0);
  if (!(delta>0)) throw new Error();
  if ([v.home,v.project].some(path=>path!==undefined && !isAbsolute(path))) throw new Error();
  const home = local(v.home ?? realRoot(homedir()));
  const project = local(v.project ?? realRoot(process.cwd()));
  if (![home,project].every(path=>lstatSync(path).isDirectory())) throw new Error();
  return {...v,home,project};
}

/** 拒絕舊目錄下的連結、特殊檔和過大的樹，檢查期間不執行任何內容。 */
function checkTree(root,digest) {
  let bytes=0;
  let count = 0;
  /** 限制遞迴層數，並在往下走之前檢查檔案類型。 */
  function visit(dir,depth) {
    if (depth>32) throw new Error();
    for (const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)) {
      if (++count>20000 || entry.isSymbolicLink()) throw new Error();
      const path=join(dir,entry.name);
      const info=lstatSync(path);
      if (info.isSymbolicLink()) throw new Error();
      digest.update(JSON.stringify([path,info.mode,info.size,info.mtimeMs]));
      if (info.isDirectory()) visit(path,depth+1);
      else {
        bytes+=info.size;
        if (!info.isFile() || info.nlink!==1 || bytes>128*1024*1024) throw new Error();
        digest.update(createHash('sha256').update(readFileSync(path)).digest());
      }
    }
  }
  visit(local(root),0);
}

/** PID 只做存活查詢。權限不足、非一般檔或無效標記都視為無法判定。 */
function usage(root) {
  const dir=local(join(root,'.in_use'));
  const counts={active:0,stale:0};
  if (!lstatSync(dir,{throwIfNoEntry:false})) return counts;
  const markers=readdirSync(dir,{withFileTypes:true});
  if (markers.length>4096) throw new Error();
  for (const marker of markers) {
    const pid=Number(marker.name);
    if (!marker.isFile() || !/^[1-9]\d{0,9}$/.test(marker.name) || pid>2147483647) throw new Error();
    try {
      process.kill(pid,0);
      counts.active++;
    } catch (error) {
      if (error.code!=='ESRCH') throw error;
      counts.stale++;
    }
  }
  return counts;
}

/** 以單一來源檢查全部安裝作用域，不接受快取資料夾代替安裝證據。 */
function installed(v,target,snapshot) {
  const same = path=>typeof path==='string' && isAbsolute(path) && pathKey(local(path))===pathKey(target);
  if (v.agent==='claude') {
    const data = snapshot(join(v.home,'.claude/plugins/installed_plugins.json'));
    const rows = data.plugins[v.plugin];
    return Array.isArray(rows) && rows.length>0 && rows.every(row=>row.version===v.to && same(row.installPath));
  }
  const {installed:rows} = snapshot(v['codex-plugins'],4*1024*1024);
  if (!Array.isArray(rows)) return false;
  const active = runtimePlugins(rows).get(v.plugin);
  const row = rows.find(r=>r.installed!==false && r.name+'@'+r.marketplaceName===v.plugin);
  return active?.enabled && active.version===v.to && (row.installedPath===undefined ? row.installed===true : same(row.installedPath));
}

/** 掃描明示範圍的靜態舊版路徑，只輸出來源類別。 */
function check(v) {
  const [name,market] = v.plugin.split('@');
  const suffix = ['.'+v.agent,'plugins','cache',market,name];
  const base = join(v.home,...suffix);
  const target = join(base,v.to);
  const source=join(base,v.from);
  const hash=createHash('sha256').update(JSON.stringify([source,target,v.project,v.extra ?? []]));
  /** 將實際讀取的證據路徑與相同位元組納入確認摘要，換檔須重新預覽。 */
  function evidence(file,limit) {
    const path=local(file);
    const value=read(path,limit);
    hash.update(JSON.stringify([path,createHash('sha256').update(value).digest('hex')]));
    return value.replace(/^\uFEFF/,'');
  }
  /** 接受含 BOM 的 Windows PowerShell JSON 快照。 */
  function snapshot(file,limit) {
    return JSON.parse(evidence(file,limit));
  }
  const blockers = new Set();
  /** 任何讀取或解析錯誤都不能當作沒有參照。 */
  function requireCheck(kind,probe) {
    try { if (probe()) return; } catch { /* 不回顯路徑、命令或內容。 */ }
    blockers.add(kind);
  }
  requireCheck('installation',()=>installed(v,target,snapshot));
  for (const [kind,version] of [['source',v.from],['target',v.to]]) {
    requireCheck(kind,()=>{
      const root = join(base,version);
      const manifest = snapshot(join(root,'.'+v.agent+'-plugin','plugin.json'));
      if (kind==='source') checkTree(root,hash);
      return manifest.name===name && manifest.version===version;
    });
  }
  const needle = [...suffix.slice(1),v.from].join('/').toLowerCase();
  /** 統一 Windows、JSON 及 POSIX 分隔符，避免把 1.0.10 判為 1.0.1。 */
  function scan(text,kind) {
    const normalized = text.replaceAll('\\','/').replace(/\/+/g,'/').toLowerCase();
    let start = 0;
    while ((start=normalized.indexOf(needle,start))!==-1) {
      const end = start+needle.length;
      if (!/[\w.+-]/.test(normalized[end] ?? '')) blockers.add(kind);
      start=end;
    }
  }
  let markers;
  requireCheck('usage-unknown',()=>{
    markers=usage(source);
    if (markers.active) blockers.add('in-use');
    return true;
  });
  scan(fileURLToPath(import.meta.url),'in-use');
  scan(process.cwd(),'in-use');
  if (v.processes) requireCheck('processes-unknown',()=>{
    const data=snapshot(v.processes,4*1024*1024);
    const time=Date.parse(data.checkedAt);
    const age=Date.now()-time;
    if (data.complete!==true || !Array.isArray(data.commands) || !Number.isFinite(time) ||
        new Date(time).toISOString()!==data.checkedAt || age<0 || age>=300000) return false;
    for (const command of data.commands) {
      if (typeof command!=='string' || !command.trim()) return false;
      scan(command,'processes');
    }
    return true;
  });
  requireCheck('tasks-unknown',()=>{
    if (!v.tasks) return false;
    const data = snapshot(v.tasks,4*1024*1024);
    if (data.complete!==true || !Array.isArray(data.actions)) return false;
    for (const command of data.actions) {
      if (typeof command!=='string' || !command.trim()) return false;
      scan(command,'tasks');
    }
    return true;
  });
  /** 掃描設定中的 hooks 及一般欄位，分開記錄阻擋原因。 */
  function inspect(file,kind,optional=true) {
    requireCheck(kind+'-unknown',()=>{
      if (optional && !lstatSync(local(file),{throwIfNoEntry:false})) return true;
      const text = evidence(file,2*1024*1024);
      if (file.endsWith('.json') && kind!=='extra') {
        const data = JSON.parse(text);
        if (!data || typeof data!=='object' || Array.isArray(data)) return false;
        if (data.hooks) scan(JSON.stringify(data.hooks),'hooks');
        delete data.hooks;
        scan(JSON.stringify(data),kind);
      } else scan(text,kind);
      return true;
    });
  }
  for (const dir of new Set([v.home,v.project])) {
    for (const path of ['.claude/settings.json','.claude/settings.local.json','.codex/config.toml',
      '.claude/CLAUDE.md','.codex/AGENTS.md','CLAUDE.md','AGENTS.md']) inspect(join(dir,path),'config');
    inspect(join(dir,'.codex/hooks.json'),'hooks');
  }
  inspect(join(target,'hooks/hooks.json'),'hooks');
  inspect(join(target,'.'+v.agent+'-plugin','plugin.json'),'config');
  for (const path of v.extra ?? []) inspect(path,'extra',false);
  const digest=hash.digest('hex');
  const destination=join(v.home,'.'+v.agent,'plugins','quarantine',digest);
  if (v.processes) {
    if (v.agent==='claude') requireCheck('orphan-unconfirmed',()=>
      lstatSync(local(join(source,'.orphaned_at'))).isFile());
    requireCheck('destination',()=>!lstatSync(local(destination),{throwIfNoEntry:false}));
  }
  if (v.expect && digest!==v.expect) blockers.add('changed');
  const result={ready:!blockers.size,blockers:[...blockers].sort(),markers,
    scope:v.processes?'processes':'static'};
  if (result.ready && v.processes) result.digest=digest;
  return {result,source,destination};
}

/** 移動前重查全部條件，同檔案系統搬移至快取外，不覆蓋或刪除舊資料。 */
function execute(v) {
  const first=check(v);
  if (!v.quarantine || !first.result.ready) return first.result;
  try {
    mkdirSync(local(dirname(first.destination)),{recursive:true,mode:0o700});
    const {result,source,destination}=check(v);
    if (!result.ready) return result;
    renameSync(source,destination);
    return {...result,quarantined:true};
  } catch {
    return {ready:false,blockers:['quarantine-failed']};
  }
}

rejectDirectEntry(import.meta, 'cleanup-check');

/** 由統一 CLI 呼叫，保留工具原有的輸出和結束碼。 */
export function runCommand() {
  try {
    const result = execute(options());
    console.log(JSON.stringify(result));
    if (!result.ready) process.exitCode=1;
  } catch {
    console.error(JSON.stringify({ready:false,error:'invalid-input'}));
    process.exitCode=2;
  }
}
