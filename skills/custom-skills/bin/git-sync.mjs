import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { isWithin, pathKey } from '../../agent-roster/lib/paths.mjs';
import { Conflict, Invalid, checkName, local, snapshot } from './source.mjs';
import { agents, conflicts, commitRows, owned } from './publish.mjs';
import { remember, versions } from './versions.mjs';
import { withStore } from './git-store.mjs';

/** 以範圍、倉庫識別、遠端 head 和本機版本固定預覽。 */
function fingerprint(...values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

/** 匯入到私有目錄，更新時與所有啟用副本一起提交，首次匯入一律停用。 */
function install({home,project,data,available,save},item,source,link,apply,previous) {
  const {name} = source;
  const root = join(home,'.agent-workflows');
  const rows = [];
  if (!item) {
    item = {name,project,path:join(root,'git',link.id,name),agents:Object.keys(agents),enabled:[],installed:{}};
    if (lstatSync(local(item.path),{throwIfNoEntry:false})) throw new Conflict('匯入位置已存在');
    data.sources.push(item);
  } else {
    const allowed = ['custom-skills','projects','git','restored'].map(d=>join(root,d));
    if (!isWithin(item.path,allowed) || versions(item).some(v=>v.commit) ||
        data.sources.some(other=>other!==item && pathKey(other.path)===pathKey(item.path))) {
      throw new Conflict('只可更新獨立的私人來源，請先核對原始來源與版本');
    }
  }
  rows.push({name,source,target:item.path,present:!!item.digest,expected:item.digest,written:[]});
  for (const side of item.enabled) {
    const target = local(join(project ?? home,agents[side],'skills',name));
    const expected = item.installed[side];
    if (conflicts(home,item,side,data,available[side],true) || expected !== item.digest ||
        !owned(target,name,expected)) {
      throw new Conflict('啟用端版本不同、遺失或名稱衝突，請先執行 doctor');
    }
    rows.push({name,source,target,expected,present:true,written:[]});
    item.installed[side] = source.digest;
  }
  if (!apply) return;
  if (previous) remember(home,item,previous);
  remember(home,item,source);
  item.digest = source.digest;
  item.remote = link;
  commitRows(rows,save);
}

/** 雙向同步只接受一份已核准技能，分歧時交給使用者處理。 */
export function gitSync(options) {
  const {action,name,home,project,repo,channel,existing,apply,expect,save} = options;
  const push = action === 'git-push';
  if (project) checkName(channel);
  else if (channel !== undefined) throw new Invalid('只有專案範圍能指定 channel');
  const ref = 'refs/heads/skills/'+(project?'project-'+channel:'user')+'/'+name;
  if (push && !existing) throw new Invalid('推送前請先登記');
  const source = existing && snapshot(local(existing.path),name);
  if (source && source.digest !== existing.digest) throw new Conflict('本機有未核准的修改，請先審閱並 sync');
  return withStore(repo,ref,remote=>{
    const {head} = remote;
    const id = fingerprint(remote.id,ref);
    const last = existing?.remote;
    if (last && (last.id !== id || typeof last.head !== 'string' || !/^[a-f0-9]{40}$/.test(last.head) ||
        !versions(existing).some(v=>v.digest===last.digest))) throw new Conflict('倉庫、分支或同步紀錄不符');
    if (push && (last?.head ?? null)!==head) throw new Conflict('遠端已變更，請先拉取或人工整併');
    if (!push && !head) throw new Conflict('遠端尚無對應技能');
    const incoming = head && remote.pull(name,last?.head);
    if (!push && source && incoming.digest !== source.digest && source.digest !== last?.digest) {
      throw new Conflict('本機有尚未推送的版本，請人工整併');
    }
    const bundle = push ? source : incoming;
    const changed = source?.digest !== incoming?.digest;
    const token = fingerprint(action,id,head,bundle.digest,home,project,existing?.digest,
      existing?.path,existing?.enabled,existing?.installed);
    if (apply && token !== expect) throw new Conflict('請用相同參數和預覽的 --expect 重新確認');
    const result = {action,name,project,ref,head,changed,digest:bundle.digest,expect:token,preview:!apply,
      enabled:existing?.enabled??[],files:[...bundle.files.keys()]};
    const link = {id,head,digest:bundle.digest};
    if (!push && changed) install(options,existing,incoming,link,apply,source);
    else if (apply && (changed || last?.head !== head || last?.digest !== bundle.digest)) {
      // 舊版登記可能尚無歷史。先驗證並保存核准快照，避免推送後無法再核對。
      const prior = versions(existing).find(v=>v.digest===source.digest);
      remember(home,existing,source,prior?.commit);
      if (push && changed) link.head = remote.push(bundle);
      existing.remote = link;
      try { save(); } catch { throw new Conflict('本機同步紀錄未保存，請重新核對遠端並拉取相符版本'); }
      result.head = link.head;
    }
    return result;
  });
}
