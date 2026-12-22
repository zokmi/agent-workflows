import { auditorReviews } from '../../agent-roster/lib/review-routes.mjs';
import { reviewPlan } from './capabilities.mjs';
import { options, record, snapshot, verified } from './evidence.mjs';

try {
  const [base, ...args] = process.argv.slice(2);
  const flags = new Set();
  let expected;
  let capabilities;
  let session;
  let agent;
  let reviewers;
  let checks;
  let reviewChecks;
  let sessionId;
  const allowed = new Map();
  let verify = false;
  let proofs;
  while (args.length) {
    const arg = args.shift();
    if (arg === '--expect' && !expected) {
      expected = args.shift();
      if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error('指紋錯誤');
    } else if (arg === '--capabilities' && !capabilities) {
      capabilities = args.shift();
      if (!capabilities || capabilities.startsWith('-')) throw new Error('缺少能力清單');
    } else if (arg === '--session' && !session) {
      session = args.shift();
      if (!session || (session !== '-' && session.startsWith('-'))) throw new Error('缺少會話清單');
    } else if (arg === '--review-checks' && !reviewChecks) {
      reviewChecks = args.shift();
      if (!reviewChecks || reviewChecks.startsWith('-')) throw new Error('缺少審查實測');
    } else if (arg === '--session-id' && !sessionId) {
      sessionId = args.shift();
      if (!sessionId || sessionId.startsWith('-')) throw new Error('缺少會話代號');
    } else if (arg === '--skill-checks' && !checks) {
      checks = args.shift();
      if (!checks || checks.startsWith('-')) throw new Error('缺少技能實測');
    } else if (arg === '--agent' && !agent) {
      agent = args.shift();
      if (!['claude','codex'].includes(agent)) throw new Error('端別錯誤');
    } else if (arg === '--reviewers' && !reviewers) {
      reviewers = args.shift();
      if (!reviewers || reviewers.startsWith('-')) throw new Error('缺少審查人選');
    } else if (arg === '--allow-auditor' || arg === '--allow-reviewer') {
      const review = args.shift();
      const provider = arg === '--allow-auditor' ? 'readonly-auditor' : args.shift();
      if (!auditorReviews.includes(review) || allowed.has(review) || !provider || provider.startsWith('-')) {
        throw new Error('替代範圍錯誤');
      }
      allowed.set(review, provider);
    } else if (arg === '--record' && expected && !verify) {
      proofs = args.splice(0);
    } else if (arg === '--verify' && !verify) verify = true;
    else if (options.includes(arg)) flags.add(arg);
    else throw new Error('參數錯誤');
  }
  if (!base || base.startsWith('-')) throw new Error('缺少基準');
  if (!!reviewChecks!==!!sessionId) throw new Error('請一併指定審查實測及會話代號');
  if ((agent || reviewers || checks || reviewChecks) && !(agent && (reviewers || checks || reviewChecks) && session)) throw new Error('請指定端別、健檢資料與會話清單');
  if ((session && capabilities) || (allowed.size && !session)) throw new Error('須單獨使用會話清單');
  if ((session || capabilities) && (proofs || verify)) throw new Error('能力規劃與證據操作須分開');
  const result = snapshot(base, flags);
  if (capabilities || session) result.plan = reviewPlan(result.reviews, capabilities, session, allowed, {agent,reviewers,checks,reviewChecks,sessionId});
  if ((expected && result.fingerprint !== expected) || (verify && !verified(process.cwd(), result))) {
    process.exitCode = 1;
  } else if (proofs) record(base, flags, result, proofs);
  console.log(JSON.stringify(result, null, 2));
} catch {
  console.error('無法固定候選或記錄證據。請檢查參數、能力清單、證據清單、Git 分支、基準、衝突、檔案權限與差異大小。');
  process.exitCode = 2;
}
