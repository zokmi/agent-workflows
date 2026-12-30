import { createGitContext } from './git-context.mjs';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { capture, readEvidence, saveEvidence, snapshot, valid } from './evidence.mjs';
import { compareAdvanced, compareDelivery } from './equivalence.mjs';
import { inspectTarget } from './target-advance.mjs';
import { digest, reject } from './delivery-tree.mjs';
import { reviewPlan } from './capabilities.mjs';

/** 只接受明確指定、位於工作樹外的受控一般檔案。 */
function external(path, worktree) {
  if (typeof path !== 'string' || !isAbsolute(path)) reject('invalid-proof-path');
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 16 * 1024 * 1024) reject('invalid-proof-path');
  const rel = relative(realpathSync(worktree), realpathSync(path));
  if (!isAbsolute(rel) && !rel.startsWith('..'+sep)) reject('invalid-proof-path');
  return readFileSync(path);
}

/** 核對原始報告、當輪人選資格與人工確認的政策及外部範圍摘要。 */
function evidenceContext(now, proofs, auth) {
  const read = path => external(path, now.worktree);
  if (!valid(now, proofs)) reject('missing-proof');
  const { policyDigest, scopeDigest, reports } = JSON.parse(read(auth.proofFiles).toString('utf8'));
  if (now.targetState && now.targetState.policyDigest !== policyDigest) reject('target-evidence-changed');
  if (![policyDigest, scopeDigest].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) ||
      !reports || Object.keys(reports).length !== now.reviews.length) reject('incomplete-context');
  for (const review of now.reviews) {
    const bytes = read(reports[review]);
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (!bytes.length || !proofs.includes(review+'='+hash)) reject('proof-mismatch');
  }
  for (const file of [auth.session, auth.reviewChecks, auth.reviewers, auth.checks]) {
    if (file) read(file);
  }
  const plan = reviewPlan(now.reviews, undefined, auth.session, auth.allowed, auth);
  if (plan.some(row => row.route === 'pending')) reject('reviewer-unverified');
  const checks = JSON.parse(read(auth.reviewChecks).toString('utf8'));
  const expires = Math.min(...plan.map(({ review, provider }) => {
    const row = checks.find(item => item.agent === auth.agent && item.review === review &&
      item.provider === provider && item.sessionId === auth.sessionId && item.outcome === 'passed');
    return Date.parse(row?.checkedAt) + 86400000;
  }));
  if (!Number.isFinite(expires) || expires <= Date.now()) reject('reviewer-expired');
  return { reviewContext: { policyDigest, scopeDigest, agent: auth.agent, plan }, expires };
}

/** 預覽只讀，沿用必須命中舊指紋與最初已審基準。 */
export function processDelivery(base, flags, result, request, gitContext = createGitContext(result.worktree)) {
  const { baseline, proofs, reuse, preview, auth, targetEvidence } = request;
  const previous = preview || reuse ? readEvidence(false, gitContext) : null;
  if ((preview || reuse) && !previous?.schemaVersion) reject('legacy-evidence');
  if (previous && targetEvidence && previous.schemaVersion !== 3) reject('target-evidence-missing');
  if (previous?.schemaVersion === 3 && !targetEvidence) {
    reject(previous.current.target !== result.target ? 'target-changed' : 'target-advance-not-enabled');
  }
  if (reuse && previous.fingerprint !== reuse) reject('previous-fingerprint-mismatch');
  const inspect = targetEvidence ? git => inspectTarget(git, { ...result, base }, previous, targetEvidence, path => external(path, result.worktree)) : undefined;
  const current = capture(base, flags, result, inspect);
  if (!baseline && !previous) return { ...current, baseline: digest(current) };
  if (baseline && baseline !== digest(current)) reject('baseline-mismatch');
  const original = previous?.original ?? current;
  const comparison = targetEvidence ? compareAdvanced(original, previous?.current ?? current, current)
    : compareDelivery(original, current);
  if (previous) {
    comparison.previousFingerprint = previous.fingerprint;
    if (preview) return comparison;
    if (!comparison.commitReady) reject(comparison.reasons[0]);
    if (previous.fingerprint === current.fingerprint) reject('already-current');
    if (previous.current.head !== original.head && comparison.transition !== 'target-advance') reject('already-committed');
  }
  const entries = previous?.proofs ?? proofs;
  const context = evidenceContext(current, entries, auth);
  if (previous && digest(context.reviewContext) !== digest(previous.reviewContext)) reject('review-context-changed');
  const data = {
    schemaVersion: targetEvidence ? 3 : 2, base, flags: current.flags, fingerprint: current.fingerprint,
    original, baseline: digest(original), current, proofs: entries, ...context,
  };
  if (previous) {
    data.reuse = { transition: comparison.transition, previousFingerprint: previous.fingerprint,
      checkedAt: new Date().toISOString(), evidenceDigest: previous.checksum };
  }
  saveEvidence({ ...data, checksum: digest(data) }, () => {
    if (previous && previous.checksum !== readEvidence(false, gitContext)?.checksum) reject('evidence-changed');
    if (digest(evidenceContext(current, entries, auth)) !== digest(context)) reject('proof-changed');
    const fresh = createGitContext(result.worktree);
    if (fresh.gitDir !== gitContext.gitDir) reject('candidate-changed');
    const latest = snapshot(base, flags, fresh);
    if (targetEvidence && latest.target !== current.target) reject('target-moved-during-check');
    if (digest(capture(base, flags, latest, inspect)) !== digest(current)) reject('candidate-changed');
  }, gitContext);
  return { ...result, schemaVersion: data.schemaVersion, commitReady: comparison.commitReady, reuse: data.reuse };
}
