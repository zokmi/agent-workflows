import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, join, parse } from 'node:path';
import { Invalid, local, read } from './local-file.mjs';
import { isWithin, pathKey } from './paths.mjs';

/** 雜湊記憶內容或正規化識別字，不帶出原文及路徑。 */
export function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** 限定專案代碼與單一 Markdown 檔名，兩端使用相同的初始識別字。 */
export function memoryKey({project,file}) {
  const valid = name=>typeof name==='string' && /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(name) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) && !name.endsWith('.');
  if (!valid(project) || !valid(file) || !/\.md$/i.test(file)) throw new Invalid('專案代碼或檔名不合法');
  return hash((project+'/memory/'+file).normalize('NFC').toLowerCase());
}

/** 拒絕路徑或身份碰撞。舊清單若無身份欄位才依路徑補上。 */
export function inventoryRows(records) {
  const invalid = new Invalid('請核對清單格式、路徑和唯一識別碼');
  const digest = value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
  if (!Array.isArray(records)) throw invalid;
  const paths = new Set();
  const ids = new Set();
  return records.map(row=>{
    const key = memoryKey(row);
    const identity = row.identity===undefined ? key : row.identity;
    if (!digest(identity) || paths.has(key) || ids.has(identity) ||
        (row.sha256!==undefined && !digest(row.sha256)) ||
        (row.missing!==undefined && typeof row.missing!=='boolean')) throw invalid;
    paths.add(key);
    ids.add(identity);
    return {...row,identity};
  });
}

/** 僅讀明示根目錄內、已列入清單的檔案，使用同一份位元組核對摘要及掃描。 */
export function indexedMemories(file,root,home,project) {
  try {
    if (!isAbsolute(root)) throw new Error();
    const base = local(root);
    if (base===parse(base).root || !isWithin(base,[home,project].filter(Boolean)) ||
        !lstatSync(base).isDirectory()) throw new Error();
    const records = inventoryRows(JSON.parse(read(file)).records);
    const selected = records.filter(row=>!row.missing);
    const paths = selected.map(row=>local(join(base,row.project,'memory',row.file)));
    const scope = hash(JSON.stringify([pathKey(home),project && pathKey(project),pathKey(base),
      [...new Set(records.map(row=>row.project))].sort()]));
    return {scope,paths,selected};
  } catch {
    throw new Error('請核對記憶清單及授權根目錄');
  }
}

/** 避免清單過期時錯配記憶身份。 */
export function verifiedText(path,row) {
  try {
    const text = read(path);
    if (hash(text)===row.sha256) return text.replace(/^\uFEFF/,'');
  } catch { /* 不回顯私人內容。 */ }
  throw new Error('請重新核對記憶檔案與清單摘要');
}
