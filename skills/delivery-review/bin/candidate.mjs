import { auditorReviews } from '../../agent-roster/lib/review-routes.mjs';
import { reviewPlan } from './capabilities.mjs';
import { options, record, snapshot, verifyDetailed } from './evidence.mjs';
import { processDelivery } from './reuse.mjs';

import { explainResult, rejected } from './verification.mjs';

let explain=false;
let checking=false;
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
  checking=explain;
  const result = snapshot(base, flags);
  const auth = { agent, reviewers, checks, reviewChecks, sessionId, proofFiles, session, allowed };
  let output = result;
  if (!writing && (capabilities || session)) result.plan = reviewPlan(result.reviews, capabilities, session, allowed, auth);
  if (expected && result.fingerprint !== expected) {
    if(explain)output=rejected('fingerprint-mismatch');
    process.exitCode = 1;
  } else if (verify) {
    const detail=verifyDetailed(process.cwd(),result,{base,flags,explain});
    const {evidence}=detail;
    if(explain)output=explainResult(detail);
    else if(evidence)output=evidence;
    if (!evidence || evidence.commitReady === false) process.exitCode = 1;
  } else if (capture || preview || writing) {
    output = processDelivery(base, flags, result, { baseline, proofs, reuse, preview, auth, targetEvidence });
    if (preview && !output.equivalent) process.exitCode = 1;
  } else if (proofs) record(base, flags, result, proofs);
  console.log(JSON.stringify(output, null, 2));
} catch (error) {
  if(checking){
    console.log(JSON.stringify(rejected(error.reason??(error.status!=null||error.code==='ENOENT'?'git-unavailable':'verification-failed'))));
    process.exitCode=error.reason?1:2;
  }else if (error.reason) {
    console.log(JSON.stringify({ status: 'rejected', reasons: [error.reason] }));
    process.exitCode = 1;
  } else {
    console.error('無法固定候選或記錄證據。請檢查參數、能力清單、證據清單、Git 分支、基準、衝突、檔案權限與差異大小。');
    process.exitCode = 2;
  }
}
