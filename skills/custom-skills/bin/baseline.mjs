import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hash } from '../../agent-roster/lib/memory-index.mjs';
import { pathKey } from '../../agent-roster/lib/paths.mjs';
import { Conflict, Invalid, local, read } from './source.mjs';

/** 以原排程清單與根目錄識別範圍，核准檔名只從本機摘要推導。 */
function location(home,file,root) {
  const scope = hash(JSON.stringify([pathKey(local(file)),pathKey(local(root))]));
  const dir = local(join(home,'.agent-workflows/baselines',scope));
  return {scope,dir,pointer:local(join(dir,'active.json'))};
}

/** 無核准紀錄時沿用原清單。已核准時嚴格比對原檔及私人快照，不採用任意路徑。 */
export function currentBaseline({home,file,root}) {
  const original = read(file);
  const source = hash(original);
  if (!root) return {raw:original,source};
  const {scope,dir,pointer} = location(home,file,root);
  if (!lstatSync(pointer,{throwIfNoEntry:false})) {
    // 首次核准前可能只有寫入鎖。若留有快照或中斷的指標，禁止退回舊排程。
    if (lstatSync(dir,{throwIfNoEntry:false}) && readdirSync(dir).some(name=>name!=='update.lock')) {
      throw new Invalid('排程核准指標遺失，請核對備份及快照後還原');
    }
    return {raw:original,source};
  }
  const saved = JSON.parse(read(pointer,1024));
  if (saved?.scope!==scope || saved.source!==source || typeof saved.active!=='string' ||
      !/^[a-f0-9]{64}$/.test(saved.active)) throw new Invalid('排程來源或核准紀錄不符，請核對基準');
  const raw = read(join(dir,saved.active+'.json'));
  if (hash(raw)!==saved.active) throw new Invalid('核准清單已變動');
  return {raw,source,active:saved.active};
}

/** 同一範圍只允許一位寫入者。取得鎖後重新核對預覽，再以原子替換切換基準。 */
export function approveBaseline(options,prepare) {
  const {home,file,root,apply,expect} = options;
  const {scope,dir,pointer} = location(home,file,root);
  const lock = join(dir,'update.lock');
  if (apply) {
    mkdirSync(dir,{recursive:true,mode:0o700});
    writeFileSync(lock,'',{flag:'wx',mode:0o600});
  }
  try {
    const {source,raw,changes,total} = prepare();
    const active = hash(raw);
    const state = {scope,source,active};
    const digest = hash(JSON.stringify(['memory-baseline',pathKey(home),state]));
    const output = '.agent-workflows/baselines/'+scope+'/'+active+'.json';
    if (apply) {
      if (digest!==expect) throw new Conflict('清單或記憶已變更，請重新預覽');
      const path = local(join(home,output));
      if (!lstatSync(path,{throwIfNoEntry:false})) writeFileSync(path,raw,{flag:'wx',mode:0o600});
      if (read(path)!==raw) throw new Conflict('既有快照不符，停止切換');
      const temp = pointer+'.'+randomUUID();
      writeFileSync(temp,JSON.stringify(state)+'\n',{flag:'wx',mode:0o600});
      try { renameSync(temp,pointer); } catch (error) { unlinkSync(temp); throw error; }
    }
    return {action:'memory-baseline',digest,output,written:!!apply,total,...changes};
  } finally {
    if (apply) unlinkSync(lock);
  }
}
