import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { marketplaceGroups, pluginReviews, resourceGroups, skillDifferences } from './comparison-details.mjs';
import { hookCoverage } from './hook-coverage.mjs';
import { executionHealth, skillHealth } from './capabilities.mjs';
import { join } from 'node:path';
import { createReader } from './fs-guard.mjs';
import { cacheEntries, codexCopies, hookGroups, duplicates, ruleOverlap, runtimePlugins } from './overlap.mjs';
import { indexedMemories, verifiedText } from './memory-index.mjs';
import { memoryReview, memoryScanner, paragraphIndex } from './memory.mjs';
import { pathKey, realRoot } from './paths.mjs';
import { detect } from './inventory.mjs';
import { auditorReviews, checkedRoutes, reviewCoverage } from './review-routes.mjs';
import { audit, discoverFiles } from './workflow-audit.mjs';

// 單獨安裝或離線探測可能只複製 agent-roster，缺少政策來源時保留未知狀態。
const policyModule = new URL('../../workflow-config/bin/workflow-config.mjs',import.meta.url);
const workflowStatus = existsSync(policyModule) ? (await import(policyModule)).workflowStatus : () => ({
  aligned:false, blocked:true, action:'inspect', claude:{state:'unknown'}, codex:{state:'unknown'},
});


/** 只認明確插件表和布林值。遇到多行字串停止解析，避免將內容當作設定。 */
function codexStates(text = '') {
  const states = new Map();
  let id;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.includes('"""') || line.includes("'''")) break;
    if (line.startsWith('[')) {
      id = /^\[plugins\.(["'])([\w-]+@[\w-]+)\1\]\s*(?:#.*)?$/.exec(line)?.[2];
      if (id) states.set(id, undefined);
    }
    const value = /^enabled\s*=\s*(true|false)\s*(?:#.*)?$/.exec(line);
    if (id && value) states.set(id, value[1] === 'true');
  }
  return states;
}

/** 保留啟用、停用與未知三種狀態。 */
function state(value) {
  return value === true ? 'enabled' : value === false ? 'disabled' : 'unknown';
}

/** 只回傳 Hook 事件名稱及技能引用，省略命令、路徑與文件原文。 */
function summarize(files, inventory, settings, available, purposes) {
  const report = audit(inventory, files, available);
  const events = settings.flatMap(setting => Object.entries(setting?.hooks ?? {})
    .filter(([, handlers]) => Array.isArray(handlers) && handlers.length)
    .map(([event]) => event));
  return {
    hooks: [...new Set(events)].sort(),
    documents: report.files.length,
    findings: report.findings.map(({ ref, status, line }) => ({ ref, status, line })),
    duplicates: inventory.duplicates,
    ...hookGroups(settings, inventory.plugins, purposes),
  };
}

/** 合併相同插件 ID，比較兩端的設定與工作流覆蓋。 */
export function compare({ home, project, available, claudeAvailable, runtime, versions, reviewers, reviewChecks, sessionIds = {}, executionChecks = [], hookChecks = [], skillChecks = [], memoryIndex, memoryRoot, memory = [] }) {
  const strict = reviewChecks!==undefined;
  if (strict && !available && !claudeAvailable) throw new Error('審查實測需要會話清單');
  const now = Date.now();
  const listed = runtimePlugins(runtime);
  const user = createReader(home);
  const local = project && createReader(project);
  const sharedRoot = project && pathKey(realRoot(project)) === pathKey(realRoot(home));
  const claude = { home, project, agent: 'claude' };
  const codex = { home, project, agent: 'codex' };
  const inventory = detect(claude);
  const configs = [user.readJson(join(home, '.claude', 'settings.json'))];
  if (local) {
    if (!sharedRoot) configs.push(local.readJson(join(project, '.claude', 'settings.json')));
    configs.push(local.readJson(join(project, '.claude', 'settings.local.json')));
  }
  const flags = Object.assign(Object.create(null), ...configs.map(config => config?.enabledPlugins));
  const states = codexStates(user.readText(join(home, '.codex', 'config.toml')));
  const installed = new Map(inventory.plugins.map(plugin => [plugin.id, plugin]));
  const ids = new Set([...installed.keys(), ...Object.keys(flags), ...states.keys(), ...listed.keys()]);
  const cache = new Map();
  const plugins = Object.fromEntries([...ids].sort().map(id => {
    const plugin = installed.get(id);
    const actual = listed.get(id);
    const runtimeState = !runtime ? 'unknown' : actual ? state(actual.enabled) : 'unlisted';
    const entries = (actual?.enabled ?? states.get(id)) ? cacheEntries(home, id) : [];
    cache.set(id, actual && !actual.enabled && actual.version ? cacheEntries(home, id) : entries);
    const candidates = [...new Set(entries.map(entry => entry.version))].sort();
    const versions = runtime ? (actual?.enabled && actual.version ? [actual.version] : []) : candidates;
    return [id, {
      claude: { state: state(flags[id]), version: plugin?.version || null, hasHooks: plugin?.hasHooks ?? null },
      codex: { state: state(states.get(id)), candidates, runtimeState, runtime: actual ?? null,
        cacheMismatch: actual?.enabled && actual.version ? !candidates.includes(actual.version) : null },
      stateMismatch: runtimeState === 'unlisted' ? null : state(flags[id]) !== state(actual?.enabled ?? states.get(id)),
      versionMismatch: flags[id] === true && plugin?.version && versions.length ? !versions.includes(plugin.version) : null,
    }];
  }));
  const hooks = [user.readJson(join(home, '.codex', 'hooks.json'))];
  if (local && !sharedRoot) hooks.push(local.readJson(join(project, '.codex', 'hooks.json')));
  const docs = discoverFiles(claude);
  const policies = discoverFiles(codex);
  const codexInventory = detect(codex);
  const overrides = Object.assign(Object.create(null), ...configs.map(config => config?.skillOverrides));
  const claudeHooks = [], codexHooks = [];
  const a = summarize(docs, inventory, configs, claudeAvailable, claudeHooks);
  a.disabledSkills = Object.keys(overrides).filter(name => overrides[name] === 'off' && /^[\w:-]+$/.test(name)).sort();
  Object.assign(a, duplicates(inventory.plugins.filter(plugin => plugin.enabled).map(plugin => plugin.id), inventory.items));
  // 原引用仍列為停用或缺少，另列可人工核准的替代人選。
  const b = summarize(policies, codexInventory, hooks, available, codexHooks);
  const copies = [...codexInventory.items, ...codexCopies(home, cache, listed)];
  a.skillHealth = skillHealth('claude',inventory.items,claudeAvailable,skillChecks,a.disabledSkills,configs);
  b.skillHealth = skillHealth('codex',copies,available,skillChecks);
  const auditor = inventory.items.some(item => item.enabled && item.type === 'agent' && item.name === 'readonly-auditor');
  for (const [report, names] of [[a, claudeAvailable], [b, available]]) {
    const agent = report===a?'claude':'codex';
    const timedHook = Array.isArray(hookChecks) && hookChecks.some(row=>row?.agent===agent && row.mode);
    const sessionId = strict && names ? sessionIds[agent] : undefined;
    if (sessionIds[agent]!==undefined && sessionId===undefined && !timedHook) throw new Error('會話代號缺少對應實測');
    if ((sessionId!==undefined)!==(strict && !!names)) throw new Error('請逐端提供審查實測對應的會話代號及清單');
    if (names || reviewers!==undefined) report.reviewPlan = checkedRoutes(names ?? [],{
      agent,reviewers,health:report.skillHealth,sessionId,now,reviewChecks:names ? reviewChecks : undefined,
    });
    if (strict && names) report.reviewChecksApplied = true;
    const candidates = names ? report.reviewPlan.filter(row => row.candidate).map(row => row.review)
      : !strict && report === a && auditor ? auditorReviews : [];
    report.reviewAlternatives = [...new Set(report.findings.map(item => item.ref))]
      .filter(ref => candidates.includes(ref))
      .map(review => ({ review, provider: 'readonly-auditor', requiresApproval: true }));
  }
  const enabled = runtime ? [...listed.keys()].filter(id => listed.get(id).enabled) : [...states.keys()].filter(id => states.get(id));
  Object.assign(b, duplicates(enabled, copies));
  b.pluginSource = runtime ? 'installed' : 'config';
  const scan = memoryScanner(inventory, codexInventory, available, a.disabledSkills, plugins, runtime, claudeAvailable);
  const paragraphs = paragraphIndex();
  const memoryFindings = [], memoryReviews = [];
  const index = memoryIndex ? indexedMemories(memoryIndex,memoryRoot,home,project) : null;
  const pluginDocs = [...inventory.items,...copies].filter(item=>item.enabled && item.type==='skill' &&
    item.source.startsWith('plugin:')).map(item=>item.path);
  const overlap = ruleOverlap(home, project, index?.paths ?? memory, [...docs, ...policies, ...pluginDocs], (text, n) => {
    const row = index?.selected[n-1];
    paragraphs.collect(text,n,row);
    const findings = scan(text,n,(finding,historical)=>{
      if (row) finding.memoryId = row.identity;
      memoryReviews.push(memoryReview(finding,row?.status,historical));
    });
    for (const finding of findings) memoryFindings.push(finding);
  },index && ((file,i)=>verifiedText(file,index.selected[i])),new Set(pluginDocs.map(pathKey)));
  if (index) overlap.memoryScope = index.scope;
  const coverage = hookCoverage(claudeHooks,codexHooks,hookChecks,{plugins,installed,cache},sessionIds,now);
  const execution = executionHealth(executionChecks,{claude:a,codex:b},coverage,{claude:claudeAvailable,codex:available});
  const resources = new Map();
  const reviews = pluginReviews(plugins,inventory.items,copies,resources);
  return {
    reviewCoverage: reviewCoverage(claudeAvailable && a,available && b,reviewers),
    workflowConfig: workflowStatus(home),
    plugins, claude: a, codex: b, overlap, memoryFindings, memoryReviews,
    memoryMerges: paragraphs.preview(),
    baseline: {
      analyzer: 2,
      scope: createHash('sha256').update(JSON.stringify([
        pathKey(realRoot(home)),project ? pathKey(realRoot(project)) : null,
        index ? index.scope : memory.map(pathKey),
        !!available,!!claudeAvailable,!!reviewers,
        hookChecks.map(x=>[x.agent,x.purpose,...(x.mode ? [x.mode] : []),x.cases ? x.cases.map(c=>c.expected).sort() : 'summary']).sort(),
        skillChecks.map(x=>[x.agent,x.name,Object.hasOwn(x,'automatic'),Object.hasOwn(x,'manual')]).sort(),
        execution.map(x=>[x.agent,x.name,x.mode]).sort(),
      ])).digest('hex'),
      cacheAligned: !Object.values(plugins).some(x=>x.codex.cacheMismatch),
    },
    marketplaceGroups: marketplaceGroups(plugins),
    resourceGroups: resourceGroups(inventory.items,copies,resources),
    pluginReviews: reviews,
    skillDifferences: skillDifferences(reviews,a.skillHealth,b.skillHealth,inventory.items,copies),
    ...(versions !== undefined ? { health: health(plugins, versions, runtime, installed) } : {}),
    hookCoverage: coverage, execution,
    hookDifferences: {
      claudeOnly: a.hooks.filter(event => !b.hooks.includes(event)),
      codexOnly: b.hooks.filter(event => !a.hooks.includes(event)),
    },
  };
}

/** 對照已核實的發布和會話版本，保留安裝證據與啟用狀態的差異。 */
function health(plugins, versions, runtime, claudePlugins) {
  const error = new Error('版本證據格式錯誤');
  if (!versions || typeof versions !== 'object' || Array.isArray(versions)) throw error;
  return Object.fromEntries(Object.entries(versions).map(([id, evidence]) => {
    if (!/^[\w-]+@[\w-]+$/.test(id) || !evidence?.released ||
        Object.entries(evidence).some(([key, value]) => !['released', 'claude', 'codex'].includes(key) ||
          typeof value !== 'string' || !/^v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(value))) throw error;
    const released = evidence.released.replace(/^v/, '');
    const result = { released };
    for (const agent of ['claude', 'codex']) {
      const info = plugins[id]?.[agent];
      const claude = agent === 'claude';
      const installed = (claude ? info?.version : info?.runtime?.version)?.replace(/^v/, '') ?? null;
      const state = (claude || !runtime ? info?.state : info?.runtimeState) ?? 'unknown';
      const loaded = evidence[agent]?.replace(/^v/, '') ?? null;
      const issues = [];
      if (state !== 'enabled') issues.push(state);
      if (!installed) {
        if (claude ? claudePlugins.has(id) : info?.runtime) issues.push('version-unknown');
        else issues.push(!claude && !runtime ? 'installation-unknown' : 'unlisted');
      } else if (installed !== released) issues.push('version');
      if (info?.cacheMismatch) issues.push('cache');
      if (!loaded) issues.push('session-unknown');
      else if ((installed && loaded !== installed) || state === 'disabled') issues.push('restart');
      result[agent] = { installed, state, loaded, issues: [...new Set(issues)] };
    }
    return [id, result];
  }));
}
