import { isAbsolute, join } from 'node:path';
import { createReader } from './fs-guard.mjs';
import { isRemotePath } from './paths.mjs';

const scripts = new Map([
  ['commit-number-guard.mjs',['commit-number','PreToolUse']],
  ['commit-review-gate.mjs',['commit-review','PreToolUse']],
  ['push-review-guard.mjs',['push-review','PreToolUse']],
  ['commit-gate.mjs',['commit-style','PreToolUse']],
  ['post-edit.mjs',['edit-style','PostToolUse']],
  ['worktree-remove-guard.mjs',['worktree-removal','PreToolUse']],
  ['prune-angular-cache.mjs',['cache-cleanup','SessionStart']],
  ['link-node-modules.mjs',['worktree-dependencies','SessionStart','PostToolUse','PostToolUseFailure','PermissionDenied','UserPromptSubmit']],
]);

/** 只將已知事件中的直接 Node 腳本視為配置線索，絕不執行命令。 */
export function hookPurpose(event,words) {
  if (!words || !/(^|[\\/])node(?:\.exe)?$/i.test(words[0]) || !words[1]) return null;
  const [purpose,...events] = scripts.get(words[1].split(/[\\/]/).at(-1)) ?? [];
  return events.includes(event) ? purpose : null;
}

const decisions = ['allow','ask','deny','block'];

/** 只檢查已安裝插件內固定位置的已知腳本，不追查命令所指的檔案。 */
function installedHooks({ plugins = {}, installed, cache } = {}) {
  const result = {claude:new Map(),codex:new Map()};
  /** 同用途的安裝來源若有不同啟用狀態，保留未知以便查證。 */
  function collect(owners,root,reader,state) {
    const hooks = join(root,'hooks');
    for (const file of reader.list(hooks)) {
      const [purpose] = scripts.get(file) ?? [];
      if (!purpose || reader.kind(join(hooks,file))!=='file') continue;
      const prior = owners.get(purpose);
      owners.set(purpose,prior && prior!==state ? 'unknown' : state);
    }
  }
  for (const [id,{claude,codex}] of Object.entries(plugins)) {
    const root = installed.get(id)?.installPath;
    if (claude.hasHooks && root && isAbsolute(root) && !isRemotePath(root)) {
      collect(result.claude,root,createReader(root),claude.state);
    }
    const version = codex.runtime?.version;
    if (!version) continue;
    const matches = cache.get(id).filter(entry=>entry.version===version);
    if (matches.length===1) {
      const {path,reader} = matches[0];
      collect(result.codex,path,reader,codex.runtimeState);
    }
  }
  return result;
}

/** 正反案例需同時符合，單向結果仍待驗證。未觸發或決策不符優先判定失敗。 */
function verifyCases(cases,invalid) {
  if (!Array.isArray(cases) || !cases.length || cases.length>decisions.length) throw invalid;
  const seen = new Set();
  const results = [];
  for (const entry of cases) {
    if (!entry || Object.keys(entry).some(k=>!['expected','triggered','actual'].includes(k))) throw invalid;
    const {expected,triggered,actual} = entry;
    if (!decisions.includes(expected) || seen.has(expected) || typeof triggered!=='boolean' ||
        (triggered ? !decisions.includes(actual) : actual!==null)) throw invalid;
    seen.add(expected);
    results.push({expected,triggered,actual});
  }
  const failed = results.some(row=>!row.triggered || row.actual!==row.expected);
  const complete = seen.has('allow') && seen.size>1;
  return {
    cases:results,
    triggered:results.some(row=>row.triggered),
    observed:failed ? 'failed' : complete ? 'passed' : 'unknown',
  };
}

/** 逐端核對安裝、登記與使用者提供的實測，舊版摘要不推定觸發或決策。 */
export function hookCoverage(claude,codex,checks,sources) {
  const invalid = new Error('Hook 用途實測格式錯誤');
  if (!Array.isArray(checks)) throw invalid;
  const installations = installedHooks(sources);
  const purposes = [...scripts.values()].map(([purpose])=>({purpose}));
  const unclassified = {};
  for (const [agent,entries] of Object.entries({claude,codex})) {
    unclassified[agent] = entries.filter(p=>!p).length;
    for (const row of purposes) {
      const state = installations[agent].get(row.purpose);
      row[agent] = {
        installed:state ? true : null,
        state:state ?? 'unknown',
        configured:entries.filter(p=>p===row.purpose).length,
        triggered:null,
        cases:[],
        observed:'unknown',
      };
    }
  }
  const seen = new Set();
  for (const check of checks) {
    const row = purposes.find(p=>p.purpose===check?.purpose);
    if (!row || !['claude','codex'].includes(check.agent) ||
        Object.keys(check).some(k=>!['agent','purpose','observed','cases'].includes(k))) throw invalid;
    const key = check.agent+'/'+check.purpose;
    if (seen.has(key)) throw invalid;
    seen.add(key);
    const side = row[check.agent];
    if (Object.hasOwn(check,'cases')) {
      if (Object.hasOwn(check,'observed')) throw invalid;
      Object.assign(side,verifyCases(check.cases,invalid));
    } else {
      if (!['passed','failed','unknown'].includes(check.observed)) throw invalid;
      side.observed = check.observed;
    }
  }
  for (const row of purposes) {
    const {claude:a,codex:b} = row;
    row.configuredOnly = !!a.configured===!!b.configured ? null : a.configured?'claude':'codex';
    row.verifiedOnly = (a.observed==='passed')===(b.observed==='passed') ? null :
      a.observed==='passed'?'claude':'codex';
  }
  return {unclassified,purposes};
}
