import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathKey } from './paths.mjs';
import { local } from './local-file.mjs';

/** 用完整來源列出跨市集同名插件，只有明確啟用者參與版本判定。 */
export function marketplaceGroups(plugins) {
  const groups = new Map();
  for (const [id,{claude,codex}] of Object.entries(plugins)) {
    if (!/^[\w-]+@[\w-]+$/.test(id)) continue;
    const name = id.split('@')[0];
    const rows = groups.get(name) ?? [];
    if (claude.state!=='unknown' || claude.version) {
      rows.push({id,agent:'claude',state:claude.state,version:claude.version});
    }
    if (codex.runtime || codex.state!=='unknown') {
      rows.push({id,agent:'codex',state:codex.runtimeState==='unknown'?codex.state:codex.runtimeState,
        version:codex.runtime?.version ?? null});
    }
    groups.set(name,rows);
  }
  const result = [];
  for (const [name,sources] of groups) {
    if (new Set(sources.map(r=>r.id)).size<2) continue;
    const active = sources.filter(r=>r.state==='enabled');
    const versions = active.map(r=>r.version?.replace(/^v/,'')).filter(Boolean);
    const duplicateAgents = ['claude','codex'].filter(agent=>active.filter(r=>r.agent===agent).length>1);
    const mismatch = new Set(versions).size>1;
    result.push({name,sources,duplicateAgents,versionMismatch:mismatch || (versions.length===active.length && versions.length>1 ? false : null)});
  }
  return result;
}

/** 以相對路徑及原始位元組比對技能資源，不執行腳本或追隨連結。 */
function resources(directory) {
  const parts = new Map();
  let entries = 0, bytes = 0;
  /** 限制每份技能的深度、項目及總量，不能完整讀取時保留未知。 */
  function walk(dir,prefix,depth) {
    if (depth>20) throw new Error();
    for (const name of readdirSync(local(dir)).sort()) {
      if (++entries>2048) throw new Error();
      const path = local(join(dir,name));
      const info = lstatSync(path);
      const key = prefix+name;
      const top = key.split('/')[0];
      const kind = ['scripts','references','assets','bin','lib','SKILL.md'].includes(top)?top:'other';
      const digest = parts.get(kind) ?? createHash('sha256');
      parts.set(kind,digest);
      digest.update(JSON.stringify([key,info.isDirectory(),info.mode & 0o111]));
      if (info.isDirectory()) walk(path,key+'/',depth+1);
      else {
        bytes += info.size;
        if (!info.isFile() || info.nlink!==1 || bytes>64*1024*1024) throw new Error();
        digest.update(createHash('sha256').update(readFileSync(path)).digest());
      }
    }
  }
  try {
    walk(directory,'',0);
    if (!parts.has('SKILL.md')) return null;
    return new Map([...parts].map(([k,h])=>[k,h.digest('hex')]));
  } catch { return null; }
}

/** 同名或說明相同的技能分組檢查，每個目錄只讀一次。 */
export function resourceGroups(claude,codex) {
  const groups = new Map(), cache = new Map(), seen = new Set();
  for (const [agent,items] of [['claude',claude],['codex',codex]]) {
    const visited = new Set();
    for (const item of items) {
      if (!item.enabled || item.type!=='skill') continue;
      if (visited.has(pathKey(item.path))) continue;
      visited.add(pathKey(item.path));
      const entry = {agent,item};
      for (const key of ['name/'+item.name.split(':').at(-1),'doc/'+item.contentHash]) {
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(entry);
      }
    }
  }
  const result = [];
  for (const rows of groups.values()) {
    if (rows.length<2) continue;
    const id = JSON.stringify(rows.map(r=>[r.agent,r.item.path]));
    if (seen.has(id)) continue;
    seen.add(id);
    const snapshots = rows.map(({item})=>{
      const dir = dirname(item.path);
      if (!cache.has(dir)) cache.set(dir,resources(dir));
      return cache.get(dir);
    });
    const sources = rows.map(({agent,item})=>({agent,source:item.source,name:/^[\w:-]+$/.test(item.name)?item.name:'unknown'}));
    if (snapshots.includes(null)) {
      result.push({sources,state:'unknown',differences:[]});
      continue;
    }
    const keys = new Set(snapshots.flatMap(s=>[...s.keys()]));
    const differences = [...keys].filter(key=>new Set(snapshots.map(s=>s.get(key))).size>1).sort();
    result.push({sources,state:differences.length?'different':'identical',differences});
  }
  return result;
}
