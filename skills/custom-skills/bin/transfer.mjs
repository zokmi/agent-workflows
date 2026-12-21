import { createHash } from 'node:crypto';
import { lstatSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { pathKey, isWithin } from '../../agent-roster/lib/paths.mjs';
import { checkName, Conflict, Invalid, local, read, snapshot, validateFiles } from './source.mjs';
import { restore, versions } from './versions.mjs';
import { agents, conflicts, commitRows } from './publish.mjs';

const limit = 32*1024*1024;

/** 取得原始備份內容的 SHA-256，供使用者在獨立位置保存。 */
function hash(text) {
  return createHash('sha256').update(text).digest('hex');
}

/** 僅允許明確欄位，禁止從外部備份匯入主機路徑、控制欄位或額外設定。 */
function fields(obj,allowed) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).some(k=>!allowed.includes(k))) {
    throw new Invalid('備份欄位不合法');
  }
}

/** 設定、來源與已啟用副本必須一致。刻意回復到不同版本的兩端可各自保留。 */
function collect(home,project,data,scope) {
  const sources = [];
  const snapshots = new Map();
  let size = 0;
  for (const item of data.sources) {
    if ((item.project && pathKey(item.project)) !== (project && pathKey(project))) continue;
    const {name,agents:allowed,enabled,digest} = item;
    if (snapshot(item.path,name).digest !== digest) throw new Conflict('來源已變動，請先核對及同步');
    const installed = {};
    for (const side of enabled) {
      const target = join(project ?? home,agents[side],'skills',name);
      if (snapshot(target,name).digest !== item.installed[side]) throw new Conflict('已啟用副本已變動');
      installed[side] = item.installed[side];
    }
    const history = versions(item);
    for (const row of history) {
      if (snapshots.has(row.digest)) continue;
      const bundle = restore(home,item,row.digest);
      const entry = {name,digest:row.digest,files:Object.fromEntries(bundle.files)};
      size += Buffer.byteLength(JSON.stringify(entry));
      if (size > limit) throw new Invalid('備份超過 32 MiB');
      snapshots.set(row.digest,entry);
    }
    sources.push({name,agents:allowed,enabled,digest,installed,versions:history});
  }
  if (!sources.length) throw new Invalid('指定範圍沒有自訂技能');
  const raw = JSON.stringify({format:1,scope,sources,snapshots:[...snapshots.values()]})+'\n';
  if (Buffer.byteLength(raw) > limit) throw new Invalid('備份超過 32 MiB');
  return raw;
}

/** 僅接受合法的代理與可追溯至同一技能的版本。 */
function verifyItem(item,bundles,used,core) {
  fields(item,['name','agents','enabled','installed','versions','digest']);
  const {name,agents:allowed,enabled,installed,digest} = item;
  checkName(name);
  if (core.has(name)) throw new Conflict('名稱與正式技能衝突');
  if (![allowed,enabled].every(a=>Array.isArray(a) && a.length===new Set(a).size &&
      a.every(side=>typeof side === 'string' && Object.hasOwn(agents,side))) ||
      !allowed.length || enabled.some(a=>!allowed.includes(a))) throw new Invalid('備份代理不合法');
  fields(installed,enabled);
  const history = versions(item);
  const ids = new Set();
  for (const [i,row] of history.entries()) {
    fields(item.versions[i],['digest','commit']);
    if (bundles.get(row.digest)?.name !== name) throw new Conflict('備份歷史缺少對應文件');
    used.add(row.digest);
    ids.add(row.digest);
  }
  if (!ids.has(digest) || enabled.some(side=>!ids.has(installed[side]))) throw new Conflict('缺少已登記的版本');
}

/** 復原前在記憶體內重驗所有文件，不把外來路徑當成檔案系統目的地。 */
function inspect(raw,scope,core) {
  const doc = JSON.parse(raw);
  fields(doc,['format','scope','sources','snapshots']);
  if (doc.format !== 1 || doc.scope !== scope || !Array.isArray(doc.sources) || !doc.sources.length ||
      !Array.isArray(doc.snapshots)) throw new Invalid('備份格式或範圍不符');
  const bundles = new Map();
  for (const entry of doc.snapshots) {
    fields(entry,['name','digest','files']);
    if (!entry.files || Array.isArray(entry.files) || typeof entry.files !== 'object') throw new Invalid('缺少文件');
    const bundle = validateFiles(entry.name,Object.entries(entry.files));
    if (bundle.digest !== entry.digest || bundles.has(bundle.digest)) throw new Conflict('快照重複或內容不符');
    bundles.set(bundle.digest,bundle);
  }
  const names = new Set(), used = new Set();
  for (const item of doc.sources) {
    verifyItem(item,bundles,used,core);
    if (names.has(item.name)) throw new Conflict('備份中有重複名稱');
    names.add(item.name);
  }
  if (used.size !== bundles.size) throw new Invalid('備份含未登記文件');
  return {items:doc.sources,bundles};
}

/** 每個來源、歷史與啟用副本都以目前裝置的指定根目錄定位。只可共用相符的歷史快照。 */
function plan(home,project,data,available,items,bundles) {
  const root = join(home,'.agent-workflows');
  const scope = project ? hash(pathKey(project)) : 'user';
  const rows = [];
  for (const source of bundles.values()) {
    const target = join(root,'versions',source.digest);
    if (lstatSync(local(target),{throwIfNoEntry:false})) {
      if (snapshot(target,source.name).digest !== source.digest) throw new Conflict('既有版本已變動');
    } else append(target,source);
  }
  for (const item of items) {
    const {name,enabled,installed} = item;
    if (data.sources.some(other=>other.name===name &&
        (other.project && pathKey(other.project)) === (project && pathKey(project)))) {
      throw new Conflict('指定範圍已有同名登記');
    }
    const path = join(root,'restored',scope,name);
    append(path,bundles.get(item.digest));
    const registration = {...item,path,project};
    for (const side of enabled) {
      if (conflicts(home,registration,side,data,available[side])) throw new Conflict('其他範圍或會話有同名技能');
      append(join(project ?? home,agents[side],'skills',name),bundles.get(installed[side]));
    }
    data.sources.push(registration);
  }
  if (Buffer.byteLength(JSON.stringify(data,null,2)+'\n') > 512*1024) throw new Invalid('還原後設定過大');
  return rows;

  /** 既有資料一律保留，重疊的目標也不能合併。 */
  function append(target,source) {
    if (lstatSync(local(target),{throwIfNoEntry:false}) ||
        rows.some(r=>isWithin(target,[r.target]) || isWithin(r.target,[target]))) {
      throw new Conflict('還原目標已有資料或路徑重疊');
    }
    rows.push({name:source.name,source,target,present:false,written:[]});
  }
}

/** 備份與回復預設只預覽。寫入前要求相同的文件雜湊和明確的目的範圍。 */
export function transfer({action,file,home,project,data,core,available,apply,expect,save}) {
  if (!isAbsolute(file) || !file.endsWith('.json')) throw new Invalid('請指定本機 JSON 絕對路徑');
  const path = local(file);
  const scope = project ? 'project' : 'user';
  const backup = action === 'backup';
  if (backup) {
    if (lstatSync(path,{throwIfNoEntry:false})) throw new Conflict('備份目的檔已存在');
    // 所有專案的載入目錄都拒寫，包含未登記的工作區及大小寫變體。
    const inSkills = /[\\/]\.(?:agents|claude|codex)[\\/]skills[\\/]/i.test(path);
    if (inSkills || !lstatSync(dirname(path)).isDirectory() || isWithin(path,[
        ...data.sources.map(item=>item.path),join(home,'.agent-workflows/versions')])) {
      throw new Invalid('請將備份存於技能及版本目錄外');
    }
  }
  const raw = backup ? collect(home,project,data,scope) : read(path,limit);
  const digest = hash(raw);
  if (apply && expect !== digest) throw new Conflict('請核對備份後提供相符的 --expect 雜湊');
  const {items,bundles} = inspect(raw,scope,core);
  const rows = backup ? [] : plan(home,project,data,available,items,bundles);
  const result = {action,preview:!apply,scope,project,digest,snapshots:bundles.size,
    skills:items.map(({name,agents,enabled,digest,installed})=>({name,agents,enabled,digest,installed})),
    targets:backup ? [path] : rows.map(r=>r.target)};
  if (!apply) return result;
  if (backup) {
    writeFileSync(path,raw,{mode:0o600,flag:'wx'});
    if (hash(read(path,limit)) !== digest) throw new Conflict('備份寫入驗證失敗');
  } else commitRows(rows,save);
  return result;
}
