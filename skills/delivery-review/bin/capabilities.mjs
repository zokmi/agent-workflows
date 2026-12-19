import { readFileSync } from 'node:fs';
import { reviewRoutes, sessionNames } from '../../agent-roster/lib/review-routes.mjs';

/** 依原始必審清單規劃，純文字清單的授權只能由命令列明示。 */
export function reviewPlan(reviews, file, session, allowed = new Map()) {
  const raw = readFileSync(session === '-' ? 0 : session || file, 'utf8').replace(/^\uFEFF/, '');
  if (session) return reviewRoutes(sessionNames(raw), reviews, Object.fromEntries(allowed));
  const { available, equivalents } = JSON.parse(raw);
  return reviewRoutes(available, reviews, equivalents);
}
