import { lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hash, inventoryRows, memoryKey } from '../../agent-roster/lib/memory-index.mjs';
import { pathKey } from '../../agent-roster/lib/paths.mjs';
import { Conflict, Invalid, local, read } from './source.mjs';
import { groupSuggestions } from './suggest.mjs';

/** 只列舉已登記專案內的記憶。拒絕連結及正規化後相同的路徑。 */
function currentFiles(root,records) {
  const files = new Map();
  for (const project of new Set(records.map(row=>row.project))) {
    const dir = local(join(root,project,'memory'));
    if (!lstatSync(dir,{throwIfNoEntry:false})) continue;
    for (const file of readdirSync(dir).sort()) {
      if (!/\.md$/i.test(file)) continue;
      const key = memoryKey({project,file});
      if (files.has(key)) throw new Invalid('記憶路徑有歧義');
      files.set(key,{project,file,sha256:hash(read(join(dir,file)))});
    }
  }
  return files;
}

/** 僅同專案、新舊清單各出現一次的內容可用於推斷改名。 */
function uniqueContents(rows) {
  const result = new Map();
  for (const row of rows) {
    const key = row.project+'/'+row.sha256;
    result.set(key,result.has(key) ? null : row);
  }
  return result;
}

/** 沿用未變動的人工決策，異動時丟棄已過期的封存與分類依據。 */
function reconcile(previous,files) {
  const old = uniqueContents(previous);
  const now = uniqueContents(files.values());
  const registered = new Set(previous.map(memoryKey));
  const ids = new Set(previous.map(row=>row.identity));
  const changes = {added:[],changed:[],missing:[],renamed:[],reopened:[]};
  const records = previous.map(row=>{
    const {identity} = row;
    const key = memoryKey(row);
    const content = row.project+'/'+row.sha256;
    let current = files.get(key);
    if (!current && old.get(content)===row) {
      const match = now.get(content);
      if (match && !registered.has(memoryKey(match))) current = match;
    }
    if (!current) {
      if (!row.missing) changes.missing.push(identity);
      return {...row,missing:true};
    }
    files.delete(memoryKey(current));
    const renamed = current.file!==row.file || current.project!==row.project;
    const changed = current.sha256!==row.sha256;
    if (!renamed && !changed && !row.missing) return row;
    if (renamed) changes.renamed.push(identity);
    if (changed) changes.changed.push(identity);
    if (row.missing || (changed && row.status!=='待確認')) changes.reopened.push(identity);
    return {...current,identity,status:'待確認',skillsMatching:[]};
  });
  for (const current of files.values()) {
    let identity = memoryKey(current);
    // 改名後原路徑被重用，保留舊身份並為新檔分配另一識別碼。
    while (ids.has(identity)) identity = hash(identity+'/'+current.sha256);
    ids.add(identity);
    changes.added.push(identity);
    records.push({...current,identity,status:'待確認',skillsMatching:[]});
  }
  return {records,changes};
}

/** 用預覽摘要綁定輸入、目的地與結果，只建立新版清單，不覆寫原始檔。 */
export function memoryUpdate({home,file,root,apply,expect}) {
  if (!!apply!==(expect!==undefined) || (apply && !/^[a-f0-9]{64}$/.test(expect))) {
    throw new Invalid('寫入須同時提供 --apply 與預覽摘要 --expect');
  }
  const raw = read(file);
  const previous = inventoryRows(JSON.parse(raw).records);
  groupSuggestions(previous);
  const {records,changes} = reconcile(previous,currentFiles(root,previous));
  const text = JSON.stringify({previous:hash(raw),records})+'\n';
  if (Buffer.byteLength(text)>512*1024) throw new Invalid('新版記憶清單過大');
  const digest = hash(JSON.stringify([pathKey(home),pathKey(file),pathKey(root),hash(text)]));
  const output = '.agent-workflows/inventories/'+digest+'.json';
  if (apply) {
    if (digest!==expect) throw new Conflict('來源或結果已變更，請重新預覽');
    const dir = local(join(home,'.agent-workflows/inventories'));
    mkdirSync(dir,{recursive:true,mode:0o700});
    writeFileSync(local(join(home,output)),text,{flag:'wx',mode:0o600});
  }
  return {action:'memory-update',digest,output,written:!!apply,total:records.length,...changes};
}
