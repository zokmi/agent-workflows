import { isAbsolute, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { readChecks, skillHealth } from '../../agent-roster/lib/capabilities.mjs';
import { checkedRoutes, reviewRoutes, sessionNames } from '../../agent-roster/lib/review-routes.mjs';

/** 依原始必審清單規劃，純文字清單的授權只能由命令列明示。 */
export function reviewPlan(reviews, file, session, allowed = new Map(), {agent,reviewers,checks,reviewChecks,sessionId} = {}, worktree = process.cwd()) {
  // 舊版在工作樹根目錄讀取相對路徑，保留絕對路徑供原本的本機路徑檢查。
  const path = name => isAbsolute(name) ? name : resolve(worktree, name);
  const raw = readFileSync(session === '-' ? 0 : path(session || file), 'utf8').replace(/^\uFEFF/, '');
  if (session) return checkedRoutes(sessionNames(raw), {
    agent,reviews,allowed,health:checks ? skillHealth(agent,[],undefined,readChecks(path(checks))) : [],
    reviewers:reviewers ? readChecks(path(reviewers)) : undefined,
    sessionId,reviewChecks:reviewChecks ? readChecks(path(reviewChecks)) : undefined,
  });
  const { available, equivalents } = JSON.parse(raw);
  return reviewRoutes(available, reviews, equivalents);
}
