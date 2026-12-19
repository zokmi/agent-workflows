import { readFileSync } from 'node:fs';

const aliases = new Map([
  ['code-review', 'code-review:code-review'],
  ['security-review', 'security-review:security-review'],
  ['iso27001-secure-code-review', 'agent-workflows:iso27001-secure-code-review'],
  ['sql-migration-review', 'agent-workflows:sql-migration-review'],
  ['bdd-skills:bdd-scenario-audit', 'bdd-scenario-audit'],
]);

/** 僅接受會話能力名稱，禁止在計畫中夾帶路徑、命令或證據本文。 */
function validName(name) {
  return typeof name === 'string' && /^[\w-]+(?::[\w-]+)?$/.test(name);
}

/** 依本輪明確提供的能力及授權逐項安排，保留每項原始審查名稱。 */
export function reviewPlan(reviews, file, session, allowed = new Set()) {
  const raw = readFileSync(session === '-' ? 0 : session || file, 'utf8').replace(/^\uFEFF/, '');
  const { available, equivalents = {} } = session ? {
    available: raw.split(/[\r\n,]+/).map(value => value.trim().replace(/^\//, '')).filter(Boolean),
    equivalents: Object.fromEntries([...allowed].map(review => [review, 'readonly-auditor'])),
  } : JSON.parse(raw);
  if (!Array.isArray(available) || !available.every(validName) || !equivalents ||
      typeof equivalents !== 'object' || Array.isArray(equivalents)) throw new Error('能力清單錯誤');
  for (const [review, provider] of Object.entries(equivalents)) {
    if (!aliases.has(review) || !validName(provider) || aliases.has(provider) ||
        [...aliases.values()].includes(provider)) throw new Error('替代能力錯誤');
  }
  return reviews.map(review => {
    const native = [review, aliases.get(review)].find(name => available.includes(name));
    if (native) return { review, route: 'native', provider: native };
    const provider = equivalents[review];
    if (available.includes(provider)) return { review, route: 'equivalent', provider };
    return { review, route: 'pending', provider: null };
  });
}
