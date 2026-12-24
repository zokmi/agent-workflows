import { validName } from './review-routes.mjs';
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

const behaviorPatterns = [
  ['branch',/\b(?:worktrees?|branches|branch|checkout|cherry-pick|merge-base|git\s+(?:switch|merge|rebase))\b|分支|工作樹/i],
  ['command',/\b(?:git|node|bash|python3?|pwsh|npm|npx)\s+\S|執行指令|命令列/i],
  ['delegation',/\b(?:sub-?agents?|spawn_agent|dispatch|delegate)\b|子代理|派工|委派/i],
  ['permissions',/allowed-tools|permissions?|授權|權限|允許|禁止/i],
];

/** 以相對路徑及原始位元組比對技能資源，不執行腳本或追隨連結。 */
function resources(directory) {
  const parts = new Map(), signals = new Map(), behavior = new Map();
  /** 只保留行為相關片段的摘要，不輸出命令或文件正文。 */
  function signal(kind,key,value) {
    if (!signals.has(kind)) signals.set(kind,createHash('sha256'));
    signals.get(kind).update(JSON.stringify([key,value]));
  }
  let entries = 0, bytes = 0, markdownBytes = 0, markdownLines = 0;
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
        const data = readFileSync(path);
        const hash = createHash('sha256').update(data).digest();
        digest.update(hash);
        if (info.mode & 0o111) signal('permissions',key,info.mode & 0o111);
        if (/(?:^|\/)(?:tests?|__tests__)\//i.test(key) || /\.(?:spec|test)\.[^/]+$/i.test(key)) {
          signal('tests',key,hash.toString('hex'));
        } else if (['scripts','lib','bin'].includes(kind) || /\.(?:[cm]?js|ts|py|ps1|sh|cmd|bat)$/i.test(key)) {
          signal('scripts',key,hash.toString('hex'));
        } else if (/\.md$/i.test(key)) {
          markdownBytes += data.length;
          if (markdownBytes > 4*1024*1024) throw new Error();
          // 逐行走訪，避免大量短行放大記憶體用量。
          for (const [line] of data.toString('utf8').matchAll(/[^\r\n]+/g)) {
            if (++markdownLines > 100000) throw new Error();
            for (const [category,pattern] of behaviorPatterns) {
              if (!pattern.test(line)) continue;
              if (!behavior.has(category)) behavior.set(category,createHash('sha256'));
              behavior.get(category).update(JSON.stringify([key,line]));
            }
            if (/allowed-tools|permissions?|授權|權限|允許|禁止/i.test(line)) signal('permissions',key,line);
            if (/^\s*(?:\d+[.)]|#{1,6}\s)|\b(?:must|require[ds]?|fail|pass|blocked)\b|必須|應先|不得|審查|驗收/i.test(line)) signal('workflow',key,line);
          }
          signal('documentation',key,hash.toString('hex'));
        } else signal('resources',key,hash.toString('hex'));
      }
    }
  }
  try {
    walk(directory,'',0);
    if (!parts.has('SKILL.md')) return null;
    return {parts:new Map([...parts].map(([k,h])=>[k,h.digest('hex')])),
      behavior:new Map([...behavior].map(([k,h])=>[k,h.digest('hex')])),
      signals:new Map([...signals].map(([k,h])=>[k,h.digest('hex')]))};
  } catch { return null; }
}

/** 同名或說明相同的技能分組檢查，每個目錄只讀一次。 */
export function resourceGroups(claude,codex,cache = new Map()) {
  const groups = new Map(), seen = new Set();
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
    /** 逐類比較，缺少該類別也算差異。 */
    function changed(field) {
      const keys = new Set(snapshots.flatMap(s=>[...s[field].keys()]));
      return [...keys].filter(key=>new Set(snapshots.map(s=>s[field].get(key))).size>1).sort();
    }
    const differences = changed('parts');
    result.push({sources,state:differences.length?'different':'identical',differences,impact:changed('signals'),behavior:changed('behavior')});
  }
  return result;
}

/** 按插件及完整技能名稱建立索引，保留重複來源供判斷。 */
function byPlugin(items) {
  const table = new Map();
  for (const item of items) {
    if (!item.enabled || item.type !== 'skill' || !item.source.startsWith('plugin:')) continue;
    const id = item.source.slice(7);
    if (!table.has(id)) table.set(id,new Map());
    const skills = table.get(id);
    if (!skills.has(item.name)) skills.set(item.name,[]);
    skills.get(item.name).push(item);
  }
  return table;
}

/** 僅比對兩端啟用的同名插件，跨市集及證據不足時先核對來源。 */
export function pluginReviews(plugins, claude, codex, cache) {
  const left = byPlugin(claude), right = byPlugin(codex);
  const groups = new Map(), result = [];
  for (const [id,info] of Object.entries(plugins)) {
    if (!/^[\w-]+@[\w-]+$/.test(id)) continue;
    const name = id.split('@')[0];
    if (!groups.has(name)) groups.set(name,{claude:[],codex:[]});
    const group = groups.get(name);
    if (info.claude.state === 'enabled') group.claude.push(id);
    if ((info.codex.runtime?.enabled ?? (info.codex.state === 'enabled'))) group.codex.push(id);
  }
  for (const [name,sources] of groups) {
    if (!sources.claude.length || !sources.codex.length) continue;
    const row = {name,sources,action:'verify-installation',versionMismatch:null,
      impact:[],skills:[],claudeOnly:[],codexOnly:[]};
    result.push(row);
    if (sources.claude.length !== 1 || sources.codex.length !== 1) {
      row.action = 'resolve-sources';
      continue;
    }
    const [a] = sources.claude, [b] = sources.codex;
    const x = plugins[a].claude.version, y = plugins[b].codex.runtime?.version;
    if (!x || !y || plugins[b].codex.cacheMismatch) continue;
    row.versionMismatch = x.replace(/^v/,'') !== y.replace(/^v/,'');
    const first = left.get(a), second = right.get(b);
    if (!first || !second) continue;
    let unknown = false;
    for (const skill of [...new Set([...first.keys(),...second.keys()])].sort()) {
      const l = first.get(skill), r = second.get(skill);
      if (!/^[\w:-]+$/.test(skill) || l?.length > 1 || r?.length > 1) { unknown = true; continue; }
      if (!l || !r) { (l ? row.claudeOnly : row.codexOnly).push(skill); continue; }
      const [pair] = resourceGroups(l,r,cache);
      if (!pair || pair.state === 'unknown') unknown = true;
      if (pair?.state !== 'identical') row.skills.push({name:skill,impact:pair?.impact ?? [],behavior:pair?.behavior ?? [],state:pair?.state ?? 'unknown'});
    }
    row.impact = [...new Set(row.skills.flatMap(s=>s.impact))].sort();
    if (unknown) continue;
    if (a !== b) row.action = 'verify-source';
    else if (row.skills.some(item=>item.behavior.length) || row.claudeOnly.length || row.codexOnly.length || row.impact.some(i=>i!=='documentation')) row.action = 'review-and-test';
    else if (row.skills.length) row.action = row.impact.length ? 'review-docs' : 'review-and-test';
    else row.action = row.versionMismatch ? 'align-version' : 'none';
  }
  return result;
}

/** 分開呈現政策、實測限制及安裝差異。單端未列出不代表可以自動啟用。 */
export function skillDifferences(reviews,claude,codex,inventory,copies) {
  const result = [];
  for (const [agent,health,items] of [['claude',claude,inventory],['codex',codex,copies]]) {
    const states = new Map(health.map(row=>[row.name,row]));
    const seen = new Set(), multiple = new Set();
    for (const item of items) {
      if (item.type!=='skill' || !item.enabled || !validName(item.name)) continue;
      if (seen.has(item.name)) multiple.add(item.name);
      seen.add(item.name);
    }
    const absent = new Map();
    for (const row of reviews) {
      for (const name of agent==='claude' ? row.codexOnly : row.claudeOnly) {
        absent.set(name,row.sources.claude[0]!==row.sources.codex[0] ? 'different-source' :
          row.versionMismatch ? 'different-version' : 'not-found');
      }
    }
    for (const name of [...new Set([...states.keys(),...absent.keys(),...multiple])].sort()) {
      const item = states.get(name);
      const reasons = [];
      if (item?.disabled) reasons.push('disabled');
      if (item?.denied) reasons.push('denied');
      const restricted = reasons.length>0;
      if (item?.automatic==='blocked') reasons.push('automatic-blocked');
      if (item?.manual==='blocked') reasons.push('manual-blocked');
      if (multiple.has(name) || item?.issues.includes('multiple-sources')) reasons.push('multiple-sources');
      if (!restricted && absent.has(name)) reasons.push(absent.get(name));
      if (!reasons.length) continue;
      const conflict = restricted && (item.automatic==='allowed' || item.manual==='allowed');
      const action = conflict ? 'verify-enforcement' : restricted ? 'respect-policy' :
        reasons.includes('multiple-sources') || reasons.includes('different-source') ? 'verify-source' :
        reasons.some(r=>r.endsWith('-blocked')) ? 'verify-access' : 'verify-installation';
      result.push({agent,name,reasons,action});
    }
  }
  return result;
}
