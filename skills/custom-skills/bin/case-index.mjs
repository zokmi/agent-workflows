import { inventoryRows } from '../../agent-roster/lib/memory-index.mjs';
import { Invalid, read } from './source.mjs';

/** 僅以可信清單和案例索引核對，不讀取索引所指向的檔案。 */
export function caseCheck(file,{baseline,catalog,topic},preview=false) {
  if (!baseline || !catalog || !/^[a-z][a-z0-9-]{0,63}$/.test(topic ?? '')) throw new Invalid('請指定前次清單、案例索引及主題');
  const before = inventoryRows(JSON.parse(read(baseline)).records);
  const current = inventoryRows(JSON.parse(read(file)).records);
  const previous = new Map(before.map(row=>[row.identity,row]));
  const result = {action:'case-check',total:0,matched:0,unindexed:[],staleLines:[],ambiguousLines:[],
    duplicateLines:[],changed:[],archivedChanged:[],unverified:[],unclassified:[]};
  const edits = [];
  const byName = new Map();
  const rows = [];
  for (const [i,row] of current.entries()) {
    const old = previous.get(row.identity);
    const category = row.topic ?? old?.topic;
    if (!category && !row.missing) result.unclassified.push(i+1);
    if (category!==topic) continue;
    const name = row.file.normalize('NFC').toLowerCase();
    if (!byName.has(name)) byName.set(name,[]);
    byName.get(name).push(i+1);
    if (row.missing) continue;
    rows.push(i+1);
    if (!row.sha256 || (old && !old.sha256)) result.unverified.push(i+1);
    else if (old && (old.sha256!==row.sha256 || old.missing || old.file!==row.file)) {
      result.changed.push(i+1);
      if (old.status==='已封存' || old.archivedCopy) result.archivedChanged.push(i+1);
    }
  }
  const renamed = new Map();
  for (const n of rows) {
    const row = current[n-1], old = previous.get(row.identity);
    if (!old || (old.file===row.file && old.project===row.project)) continue;
    const key = JSON.stringify([old.project,old.file.normalize('NFC').toLowerCase()]);
    if (!renamed.has(key)) renamed.set(key,[]);
    renamed.get(key).push(n);
  }
  const indexed = new Set(), uncertain = new Set();
  for (const [i,line] of read(catalog).split(/\r?\n/).entries()) {
    if (!/^\s*[-*]\s+/.test(line)) continue;
    const fields = line.trim().split(/\s+/u);
    const position = fields.findIndex((value,j)=>j>=2 && /^[^/\\]+\.md$/i.test(value));
    if (position<0) {
      result.staleLines.push(i+1);
      continue;
    }
    const project = fields.slice(1,position).join(' ');
    const candidates = byName.get(fields[position].normalize('NFC').toLowerCase()) ?? [];
    const exact = candidates.filter(n=>current[n-1].project===project);
    const moves = preview ? renamed.get(JSON.stringify([project,fields[position].normalize('NFC').toLowerCase()])) : null;
    // 舊路徑若被另一個身分重新使用，索引行歸屬須由人工確認。
    const hits = moves ? [...new Set([...exact,...moves])] : exact.length ? exact : candidates;
    if (hits.length>1) {
      result.ambiguousLines.push(i+1);
      for (const n of hits) uncertain.add(n);
    } else if (!hits.length || current[hits[0]-1].missing) result.staleLines.push(i+1);
    else if (indexed.has(hits[0])) result.duplicateLines.push(i+1);
    else {
      const record = hits[0];
      indexed.add(record);
      if (moves && !exact.length) edits.push({action:'rename',record,line:i+1});
      else if (result.changed.includes(record)) edits.push({action:'review',record,line:i+1});
    }
  }
  result.total = rows.length;
  result.matched = indexed.size;
  result.unindexed = rows.filter(n=>!indexed.has(n) && !uncertain.has(n));
  if (preview) {
    result.action = 'case-preview';
    result.edits = [...edits,...result.unindexed.map(record=>({action:'add',record})),
      ...result.staleLines.map(line=>({action:'review-stale',line})),
      ...result.duplicateLines.map(line=>({action:'review-duplicate',line})),
      ...result.ambiguousLines.map(line=>({action:'resolve',line}))];
  }
  return result;
}
