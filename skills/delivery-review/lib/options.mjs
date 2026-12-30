import { auditorReviews } from '../../agent-roster/lib/review-routes.mjs';
import { options } from '../bin/evidence.mjs';

/** 解析參數並驗證模式，保留 --record 後方的原始證據順序。 */
export function parseRequest(argv) {
  let explain = false;
  const [base, ...args] = argv;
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
  let capture = false;
  let preview = false;
  let allowAdvance = false;
  let targetEvidence;
  let baseline, reuse, proofFiles;
  while (args.length) {
    const arg = args.shift();
    if(arg==='--explain'&&!explain)explain=true;
    else if (arg === '--capture' && !capture) capture = true;
    else if (arg === '--allow-target-advance' && !allowAdvance) allowAdvance = true;
    else if (arg === '--target-evidence' && targetEvidence === undefined) targetEvidence = args.shift() ?? '';
    else if (arg === '--check-equivalence' && !preview) preview = true;
    else if (arg === '--baseline' && !baseline) baseline = args.shift() ?? '';
    else if (arg === '--reuse' && !reuse) reuse = args.shift() ?? '';
    else if (arg === '--proof-files' && !proofFiles) proofFiles = args.shift() ?? '';
    else if (arg === '--expect' && !expected) {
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

  const request = { base, flags, expected, capabilities, session, agent, reviewers, checks,
    reviewChecks, sessionId, allowed, verify, proofs, capture, preview, allowAdvance,
    targetEvidence, baseline, reuse, proofFiles, explain };
  return { ...request, mode: validateMode(request) };
}

/** 檢查互斥和相依選項，確認只有一個操作可執行。 */
function validateMode({ base, expected, capabilities, session, agent, reviewers, checks,
  reviewChecks, sessionId, allowed, verify, proofs, capture, preview, allowAdvance,
  targetEvidence, baseline, reuse, proofFiles, explain }) {
  if(explain&&!verify)throw new Error('診斷僅供驗證');
  if (!base || base.startsWith('-')) throw new Error('缺少基準');
  if (!!reviewChecks!==!!sessionId) throw new Error('請一併指定審查實測及會話代號');
  if ((agent || reviewers || checks || reviewChecks) && !(agent && (reviewers || checks || reviewChecks) && session)) throw new Error('請指定端別、健檢資料與會話清單');
  if ((session && capabilities) || (allowed.size && !session)) throw new Error('須單獨使用會話清單');
  const writing = !!(baseline || reuse);
  if (allowAdvance !== (targetEvidence !== undefined) || (allowAdvance &&
      (!targetEvidence || !(capture || preview || writing)))) throw new Error('目標核對參數錯誤');
  for (const hash of [baseline, reuse]) {
    if (hash !== undefined && !/^[a-f0-9]{64}$/.test(hash)) throw new Error('指紋錯誤');
  }
  if ([capture, preview, verify, reuse, proofs].filter(Boolean).length > 1 ||
      (baseline && !proofs) || (proofFiles !== undefined && !writing) ||
      (writing && (!expected || !proofFiles || !session || !agent || !reviewChecks || session === '-')) ||
      ((session || capabilities) && (capture || preview || verify || (proofs && !baseline)))) {
    throw new Error('操作或證據參數錯誤');
  }

  if (verify) return 'verify';
  if (capture) return 'capture';
  if (preview) return 'preview';
  if (reuse) return 'reuse';
  if (baseline) return 'baseline';
  if (proofs) return 'record';
  return session || capabilities ? 'plan' : 'snapshot';
}
