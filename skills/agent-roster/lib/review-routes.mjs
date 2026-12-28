import { nameIndex } from './names.mjs';

const aliases = new Map([
  ['code-review', 'code-review:code-review'],
  ['security-review', 'security-review:security-review'],
  ['iso27001-secure-code-review', 'agent-workflows:iso27001-secure-code-review'],
  ['sql-migration-review', 'agent-workflows:sql-migration-review'],
  ['bdd-skills:bdd-scenario-audit', 'bdd-scenario-audit'],
]);

/** 僅接受會話能力名稱，禁止在計畫中夾帶路徑、命令或證據本文。 */
export function validName(name) {
  return typeof name === 'string' && /^[\w-]+(?::[\w-]+)?$/.test(name);
}

/** 只允許一般與資安審查透過簡式授權指定人選。 */
export const auditorReviews = ['code-review', 'security-review'];

/** 拆分兩端明示清單，接受 Claude 斜線及 Codex 的 $ 前綴。 */
export function sessionNames(raw) {
  return [...new Set(raw.split(/[\r\n,]+/).map(value => value.trim().replace(/^[$/]/, '')).filter(Boolean))];
}

/** 僅依本輪能力及逐項授權規劃，健檢未提供授權時只顯示候選人。 */
export function reviewRoutes(available, reviews = [...aliases.keys()], equivalents = {}, blocked = new Set(), verify) {
  if (!Array.isArray(available) || !available.every(validName) || !equivalents ||
      typeof equivalents !== 'object' || Array.isArray(equivalents)) throw new Error('能力清單錯誤');
  const reserved = new Set([...aliases.keys(), ...aliases.values()].map(name => name.split(':').at(-1)));
  for (const [review, provider] of Object.entries(equivalents)) {
    if (!aliases.has(review) || !validName(provider) || reserved.has(provider.split(':').at(-1))) {
      throw new Error('替代能力錯誤');
    }
  }
  const names = nameIndex({ items: [], plugins: [], duplicates: [] }, available);
  // 確認歧義須保留原會話中的受阻名稱，僅在選用時排除。
  const selectable = name => available.includes(name) && !blocked.has(name);
  // 短名只用來排除歧義，不將第三方同名技能推定為審查者。
  const ambiguous = name => names.resolve(name).status === 'ambiguous';
  return reviews.map(review => {
    const pending = { review, route: 'pending', provider: null };
    const matches = [review, aliases.get(review)].filter(selectable);
    const verified = name=>!verify || verify(review,name)==='passed';
    const native = matches.find(name => !ambiguous(name) && verified(name));
    if (native) return { review, route: 'native', provider: native };
    const provider = equivalents[review];
    if (selectable(provider)) {
      if (ambiguous(provider)) return { ...pending, reason: 'ambiguous' };
      if (!verified(provider)) return { ...pending, reason: verify(review,provider) };
      return { review, route: 'equivalent', provider };
    }
    const unchecked = matches.find(name=>!ambiguous(name));
    if (unchecked) return { ...pending, reason: verify(review,unchecked) };
    if (matches.length) return { ...pending, reason: 'ambiguous' };
    if (verify && [review,aliases.get(review),provider].some(name=>blocked.has(name) && available.includes(name))) {
      return { ...pending, reason:'blocked' };
    }
    if (provider) return { ...pending, reason: 'provider-unavailable' };
    if (auditorReviews.includes(review) && selectable('readonly-auditor')) {
      if (ambiguous('readonly-auditor')) return { ...pending, reason: 'ambiguous' };
      if (!verified('readonly-auditor')) return { ...pending, reason: verify(review,'readonly-auditor') };
      return { ...pending, reason: 'approval-required', candidate: 'readonly-auditor' };
    }
    return { ...pending, reason: 'unavailable' };
  });
}

const requirements = new Map([
  ['authorized','approval-required'], ['independent','independence-required'],
  ['readOnly','read-only-required'], ['qualified','qualification-required'],
]);

/** 只認可宿主明列的純讀取工具，未知工具、命令列、委派和延遲工具均不得推定唯讀。 */
const readTools = {
  claude: new Set(['Read','Grep','Glob']),
  codex: new Set(['read_file','list_dir','grep_files']),
};

/** 核對當輪實測。僅以明示的會話代號比對，絕不從歷史檔案推定現行會話。 */
function reviewVerifier(agent,sessionId,checks,now) {
  const invalid = new Error('請核對審查實測及當輪會話代號');
  const validId = id=>typeof id==='string' && /^[\w-]{1,128}$/.test(id);
  if (!validId(sessionId) || !Array.isArray(checks) || !Number.isFinite(now)) throw invalid;
  const results = new Map();
  for (const row of checks) {
    if (!row || !['claude','codex'].includes(row.agent) || !aliases.has(row.review) ||
        !validName(row.provider) || !validId(row.sessionId) ||
        !['passed','failed','blocked','disabled','unknown'].includes(row.outcome) ||
        typeof row.checkedAt!=='string' || Object.keys(row).length!==(Object.hasOwn(row,'effectiveTools') ? 7 : 6) ||
        (Object.hasOwn(row,'effectiveTools') && (!Array.isArray(row.effectiveTools) ||
          !row.effectiveTools.every(tool=>typeof tool==='string' && tool.length>0)))) throw invalid;
    const time = Date.parse(row.checkedAt);
    if (!Number.isFinite(time) || new Date(time).toISOString()!==row.checkedAt.replace(/(?<=:\d\d)Z$/,'.000Z')) throw invalid;
    const id = [row.agent,row.review,row.provider].join('/');
    if (results.has(id)) throw invalid;
    const age = now-time;
    const reason = row.sessionId!==sessionId ? 'session-mismatch' :
      age<0 ? 'future' : age>=86400000 ? 'expired' :
      row.outcome==='unknown' ? 'unverified' : row.outcome;
    const equivalent = auditorReviews.includes(row.review) &&
      ![row.review,aliases.get(row.review)].includes(row.provider);
    const tools = row.effectiveTools;
    const readOnly = tools?.length && tools.every(tool=>readTools[row.agent].has(tool)) &&
      tools.includes(row.agent==='claude'?'Read':'read_file');
    results.set(id,reason==='passed' && equivalent && !readOnly ? 'read-only-required' : reason);
  }
  return (review,provider)=>results.get([agent,review,provider].join('/')) ?? 'unverified';
}

/** 逐端、逐項核對當輪人選。健檢資料不能代替交付時的命令列授權。 */
export function checkedRoutes(names,{agent,reviews,reviewers,allowed,health=[],reviewChecks,sessionId,now=Date.now()}) {
  const verify = reviewChecks!==undefined || sessionId!==undefined
    ? reviewVerifier(agent,sessionId,reviewChecks,now) : undefined;
  const blocked = new Set(health.filter(r=>r.disabled || r.denied || r.automatic==='blocked').map(r=>r.name));
  if (reviewers===undefined && !verify) return reviewRoutes(names,reviews,Object.fromEntries(allowed ?? []),blocked);
  if (reviewers===undefined) reviewers = [];
  const invalid = new Error('審查人選格式錯誤');
  if (!Array.isArray(reviewers)) throw invalid;
  const rows = new Map();
  const seen = new Set();
  for (const row of reviewers) {
    if (!row || !['claude','codex'].includes(row.agent) || !auditorReviews.includes(row.review) ||
        !validName(row.provider) || Object.keys(row).some(key=>
          !['agent','review','provider'].includes(key) && (!requirements.has(key) || typeof row[key]!=='boolean'))) throw invalid;
    const id = row.agent+'/'+row.review;
    if (seen.has(id)) throw invalid;
    seen.add(id);
    if (agent===row.agent) rows.set(row.review,row);
  }
  const providers = Object.fromEntries([...rows].map(([name,row])=>[name,row.provider]));
  return reviewRoutes(names,reviews,providers,blocked,verify).map(plan=>{
    if (plan.route!=='equivalent') return plan;
    const row = rows.get(plan.review);
    const pending = {review:plan.review,route:'pending',provider:null};
    if (allowed && allowed.get(plan.review)!==row.provider) return {...pending,reason:'approval-required'};
    for (const [key,reason] of requirements) {
      if (row[key]!==true) return {...pending,reason};
    }
    return plan;
  });
}

/** 依既有判定並列五項審查，實測通過只代表可叫用，不能代替候選審查。 */
export function reviewCoverage(claude,codex,reviewers=[]) {
  return [...aliases.keys()].map(review=>{
    /** 僅使用該端該項的人選，不從另一端借用資格或授權。 */
    function side(agent,report) {
      const plan = report?.reviewPlan?.find(row=>row.review===review);
      if (!plan) return {route:'pending',status:'no-session',missing:[]};
      const row = reviewers.find(item=>item.agent===agent && item.review===review);
      const missing = plan.route==='native' || (!row && !plan.candidate) ? [] :
        [...requirements.keys()].filter(key=>row?.[key]!==true || (key==='readOnly' && plan.reason==='read-only-required'));
      const status = plan.route==='pending' ? plan.reason : report.reviewChecksApplied ? 'verified' : 'planned';
      return {route:plan.route,status,missing};
    }
    return {review,claude:side('claude',claude),codex:side('codex',codex)};
  });
}
