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
export function reviewRoutes(available, reviews = [...aliases.keys()], equivalents = {}, blocked = new Set()) {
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
    const native = matches.find(name => !ambiguous(name));
    if (native) return { review, route: 'native', provider: native };
    const provider = equivalents[review];
    if (selectable(provider)) {
      if (ambiguous(provider)) return { ...pending, reason: 'ambiguous' };
      return { review, route: 'equivalent', provider };
    }
    if (matches.length) return { ...pending, reason: 'ambiguous' };
    if (provider) return { ...pending, reason: 'provider-unavailable' };
    if (auditorReviews.includes(review) && selectable('readonly-auditor')) {
      if (ambiguous('readonly-auditor')) return { ...pending, reason: 'ambiguous' };
      return { ...pending, reason: 'approval-required', candidate: 'readonly-auditor' };
    }
    return { ...pending, reason: 'unavailable' };
  });
}

const requirements = new Map([
  ['authorized','approval-required'], ['independent','independence-required'],
  ['readOnly','read-only-required'], ['qualified','qualification-required'],
]);

/** 逐端、逐項核對當輪人選。健檢資料不能代替交付時的命令列授權。 */
export function checkedRoutes(names,{agent,reviews,reviewers,allowed,health=[]}) {
  const blocked = new Set(health.filter(r=>r.disabled || r.denied || r.automatic==='blocked').map(r=>r.name));
  if (reviewers===undefined) return reviewRoutes(names,reviews,Object.fromEntries(allowed ?? []),blocked);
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
  return reviewRoutes(names,reviews,providers,blocked).map(plan=>{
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
