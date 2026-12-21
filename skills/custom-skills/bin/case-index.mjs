import { inventoryRows } from '../../agent-roster/lib/memory-index.mjs';
import { Invalid, read } from './source.mjs';

/** 僅以可信清單和案例索引核對，不讀取索引所指向的檔案。 */
export function caseCheck(file,{baseline,catalog,topic}) {
  if (!baseline || !catalog || !/^[a-z][a-z0-9-]{0,63}$/.test(topic ?? '')) throw new Invalid('請指定前次清單、案例索引及主題');
  const before = inventoryRows(JSON.parse(read(baseline)).records);
  const current = inventoryRows(JSON.parse(read(file)).records);
  const previous = new Map(before.map(row=>[row.identity,row]));
  const result = {action:'case-check',total:0,matched:0,unindexed:[],staleLines:[],ambiguousLines:[],
    duplicateLines:[],changed:[],archivedChanged:[],unverified:[],unclassified:[]};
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
    const hits = exact.length ? exact : candidates;
    if (hits.length>1) {
      result.ambiguousLines.push(i+1);
      for (const n of hits) uncertain.add(n);
    } else if (!hits.length || current[hits[0]-1].missing) result.staleLines.push(i+1);
    else if (indexed.has(hits[0])) result.duplicateLines.push(i+1);
    else indexed.add(hits[0]);
  }
  result.total = rows.length;
  result.matched = indexed.size;
  result.unindexed = rows.filter(n=>!indexed.has(n) && !uncertain.has(n));
  return result;
}
