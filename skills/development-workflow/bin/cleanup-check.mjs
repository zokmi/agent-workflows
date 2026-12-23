import { lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { local, read } from '../../agent-roster/lib/local-file.mjs';
import { pathKey, realRoot } from '../../agent-roster/lib/paths.mjs';
import { runtimePlugins } from '../../agent-roster/lib/overlap.mjs';

/** 只接受明確插件及遞增的穩定版號，避免誤指另一個快取。 */
function options() {
  const string = {type:'string'};
  const {values:v} = parseArgs({options:{
    home:string, project:string, agent:string, plugin:string, from:string, to:string,
    tasks:string, 'codex-plugins':string, extra:{type:'string',multiple:true},
  }});
  if (!['claude','codex'].includes(v.agent) || !/^[\w-]+@[\w-]+$/.test(v.plugin)) throw new Error();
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
function checkTree(root) {
  let count = 0;
  /** 限制遞迴層數，並在往下走之前檢查檔案類型。 */
  function visit(dir,depth) {
    if (depth>32) throw new Error();
    for (const entry of readdirSync(dir,{withFileTypes:true})) {
      if (++count>20000 || entry.isSymbolicLink()) throw new Error();
      if (entry.isDirectory()) visit(join(dir,entry.name),depth+1);
      else if (!entry.isFile() || lstatSync(join(dir,entry.name)).nlink!==1) throw new Error();
    }
  }
  visit(local(root),0);
}

/** Windows PowerShell 的 UTF-8 快照可能包含 BOM。 */
function snapshot(file,limit) {
  return JSON.parse(read(file,limit).replace(/^\uFEFF/,''));
}

/** 以單一來源檢查全部安裝作用域，不接受快取資料夾代替安裝證據。 */
function installed(v,target) {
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
  const blockers = new Set();
  /** 任何讀取或解析錯誤都不能當作沒有參照。 */
  function requireCheck(kind,probe) {
    try { if (probe()) return; } catch { /* 不回顯路徑、命令或內容。 */ }
    blockers.add(kind);
  }
  requireCheck('installation',()=>installed(v,target));
  for (const [kind,version] of [['source',v.from],['target',v.to]]) {
    requireCheck(kind,()=>{
      const root = join(base,version);
      const manifest = snapshot(join(root,'.'+v.agent+'-plugin','plugin.json'));
      if (kind==='source') checkTree(root);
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
      const text = read(file,2*1024*1024).replace(/^\uFEFF/,'');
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
  return {ready:!blockers.size,blockers:[...blockers].sort()};
}

try {
  const result = check(options());
  console.log(JSON.stringify(result));
  if (!result.ready) process.exitCode=1;
} catch {
  console.error(JSON.stringify({ready:false,error:'invalid-input'}));
  process.exitCode=2;
}
