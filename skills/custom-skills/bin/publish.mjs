import { remember, restore, verifyGit, versions } from './versions.mjs';
import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Conflict, local, snapshot, subdirectories } from './source.mjs';
import { isWithin } from '../../agent-roster/lib/paths.mjs';

export const agents = {claude:'.claude',codex:'.agents'};

/** 所有目標僅由代理名稱及指定根目錄導出，含停用操作也不追蹤連結。 */
function exists(path) {
  return !!lstatSync(local(path),{throwIfNoEntry:false});
}

/** 診斷與實際安裝採用同一組跨範圍及會話衝突條件。 */
export function conflicts(home,existing,agent,data,available = [],present = false) {
  const {name,project} = existing;
  const shared = join(home,agents[agent],'skills',name);
  const collision = data.sources.some(item => item !== existing && item.name === name &&
    item.enabled.includes(agent) && (!project || !item.project));
  return collision || (project && exists(shared)) ||
    (agent === 'codex' && exists(join(home,'.codex/skills',name))) ||
    available.some(id => id.endsWith(':'+name) || (id === name && !present));
}

/** 只有已登記、內容未變且完整的副本可替換。 */
export function owned(path, name, expected) {
  if (!exists(path)) return false;
  if (expected) {
    try {
      if (snapshot(path,name).digest === expected) return true;
    } catch { /* 不回顯未知目標的內容。 */ }
  }
  throw new Conflict('目標已有同名項目或副本已被修改');
}

/** 在同一檔案系統的載入目錄外準備副本並保留原件，全部成功後才清除暫存。 */
function stage(row,source) {
  mkdirSync(dirname(row.target),{recursive:true,mode:0o700});
  row.temp = mkdtempSync(join(local(dirname(dirname(row.target))),'.custom-'));
  row.old = join(row.temp,'old');
  row.next = join(row.temp,'next');
  if (!source) return;
  for (const [file,text] of source.files) {
    const dest = join(row.next,file);
    mkdirSync(dirname(dest),{recursive:true,mode:0o700});
    writeFileSync(dest,text,{flag:'wx',mode:0o600});
    row.written.push(dest);
  }
  if (snapshot(row.next,source.name).digest !== source.digest) throw new Conflict('副本驗證失敗');
}

/** 只逐檔移除本次建立的暫存，或重新核對過的舊副本。 */
function cleanup(row,name) {
  if (!row.temp) return;
  if (exists(row.old)) {
    owned(row.old,name,row.expected);
    const old = snapshot(row.old,name);
    for (const file of old.files.keys()) unlinkSync(local(join(row.old,file)));
    for (const dir of subdirectories) if (exists(join(row.old,dir))) rmdirSync(join(row.old,dir));
    rmdirSync(row.old);
  }
  if (exists(row.next)) {
    for (const path of row.written) unlinkSync(local(path));
    for (const dir of subdirectories) if (exists(join(row.next,dir))) rmdirSync(join(row.next,dir));
    rmdirSync(row.next);
  }
  rmdirSync(row.temp);
}

/** 明確啟用才建立新副本，sync 只更新已啟用端，停用不依賴來源仍存在。 */
export function publish({commit,version,expect,action,home,project,selected,existing,data,apply,save,available}) {
  const {name,installed} = existing;
  const enabled = new Set(existing.enabled);
  const source = action === 'disable' ? null : action === 'rollback'
    ? restore(home,existing,version) : snapshot(local(existing.path),name);
  if (action === 'sync') {
    if (!commit && versions(existing).some(row => row.commit)) throw new Conflict('Git 來源同步須指定提交');
    verifyGit(existing.path,source,commit);
  }
  if (action === 'enable' && source.digest !== existing.digest) {
    throw new Conflict('來源已改動，請核對內容後明確同步新版本');
  }
  if (action === 'sync' && apply && source.digest !== expect) {
    throw new Conflict('請以 --expect 指定同步預覽中已審閱的 digest，來源異動須重新預覽');
  }
  const rows = [];
  for (const agent of selected) {
    if (action !== 'enable' && !enabled.has(agent)) continue;
    const target = join(project ?? home,agents[agent],'skills',name);
    const expected = enabled.has(agent) ? installed[agent] : null;
    const present = owned(target,name,expected);
    if (isWithin(existing.path,[target]) || isWithin(target,[existing.path])) throw new Conflict('來源及目標重疊');
    if (source) {
      if (conflicts(home,existing,agent,data,available[agent],present)) {
        throw new Conflict('其他範圍或會話已有同名技能');
      }
      enabled.add(agent);
      installed[agent] = source.digest;
      if (present && source.digest === expected) continue;
    } else {
      enabled.delete(agent);
      delete installed[agent];
      if (!present) continue;
    }
    rows.push({agent,target,expected,present,written:[]});
  }
  existing.enabled = [...enabled];
  if (source && action !== 'rollback') existing.digest = source.digest;
  const result = {action,name,preview:!apply,commit,digest:source?.digest ?? existing.digest,enabled:existing.enabled,
    project,agents:selected,targets:rows.map(({agent,target}) => ({agent,target})),
    changes:rows.map(row => row.agent)};
  if (!apply) return result;
  if (source) {
    for (const row of rows) {
      if (!row.present) continue;
      const previous = snapshot(row.target,name);
      if (previous.digest !== row.expected) throw new Conflict('原副本已變動');
      const prior = versions(existing).find(v => v.digest === row.expected);
      remember(home,existing,previous,prior?.commit);
    }
    if (action === 'sync' || (action === 'enable' && !versions(existing).some(v => v.digest === source.digest))) {
      remember(home,existing,source,commit);
    }
  }
  commitRows(rows.map(row=>({...row,name,source})),save);
  return result;
}

/** 先準備整批副本，最後才寫入登記檔。任何一項失敗均嘗試按反序還原。 */
export function commitRows(rows,save) {
  try {
    for (const row of rows) stage(row,row.source);
    for (const row of rows) {
      if (owned(row.target,row.name,row.expected) !== row.present) throw new Conflict('目標在同步期間變動');
      if (row.present) {
        renameSync(row.target,row.old);
        row.moved = true;
      }
      if (row.source) {
        renameSync(row.next,row.target);
        row.published = true;
      }
    }
    save();
  } catch (error) {
    try {
      for (const row of rows.reverse()) {
        if (row.published) renameSync(row.target,row.next);
        if (row.moved) renameSync(row.old,row.target);
        cleanup(row,row.name);
      }
    } catch { throw new Conflict('回復未完成，請保留代理目錄內 .custom- 暫存以供核對'); }
    throw error;
  }
  try {
    for (const row of rows) cleanup(row,row.name);
  } catch { throw new Conflict('設定已儲存，請核對 .custom- 暫存'); }
}
