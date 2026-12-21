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

/** 平台及用途分開核對。實測由使用者提供，不從檔名推定實際保護。 */
export function hookCoverage(claude,codex,checks) {
  const invalid = new Error('Hook 用途實測格式錯誤');
  if (!Array.isArray(checks)) throw invalid;
  const purposes = [...scripts.values()].map(([purpose])=>({purpose}));
  const unclassified = {};
  for (const [agent,entries] of Object.entries({claude,codex})) {
    unclassified[agent] = entries.filter(p=>!p).length;
    for (const row of purposes) {
      row[agent] = {configured:entries.filter(p=>p===row.purpose).length,observed:'unknown'};
    }
  }
  const seen = new Set();
  for (const check of checks) {
    const row = purposes.find(p=>p.purpose===check?.purpose);
    if (!row || !['claude','codex'].includes(check.agent) ||
        !['passed','failed','unknown'].includes(check.observed) ||
        Object.keys(check).some(k=>!['agent','purpose','observed'].includes(k))) throw invalid;
    const key = check.agent+'/'+check.purpose;
    if (seen.has(key)) throw invalid;
    seen.add(key);
    row[check.agent].observed = check.observed;
  }
  for (const row of purposes) {
    const {claude:a,codex:b} = row;
    row.configuredOnly = !!a.configured===!!b.configured ? null : a.configured?'claude':'codex';
    row.verifiedOnly = (a.observed==='passed')===(b.observed==='passed') ? null :
      a.observed==='passed'?'claude':'codex';
  }
  return {unclassified,purposes};
}
