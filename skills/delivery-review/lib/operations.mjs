import { createGitContext } from '../bin/git-context.mjs';
import { reviewPlan } from '../bin/capabilities.mjs';
import { record, snapshot, verifyRequest } from '../bin/evidence.mjs';
import { processDelivery } from '../bin/reuse.mjs';
import { explainResult } from '../bin/verification.mjs';

/** 驗證既有證據，僅在明確要求時輸出去敏診斷。 */
function verify(context, request) {
  const { result, detail } = verifyRequest(context, request);
  const { evidence } = detail;
  return {
    output: request.explain ? explainResult(detail) : evidence || result,
    code: !evidence || evidence.commitReady === false ? 1 : 0,
  };
}

/** 固定候選後依模式分派。指紋不符時不得記錄或沿用證據。 */
export function executeRequest(request) {
  const { base, flags, mode, expected, capabilities, session, agent, reviewers, checks,
    reviewChecks, sessionId, allowed, proofFiles, baseline, proofs, reuse, preview, targetEvidence } = request;
  const context = createGitContext();
  if (mode === 'verify') return verify(context, request);
  const result = snapshot(base, flags, context);
  const auth = { agent, reviewers, checks, reviewChecks, sessionId, proofFiles, session, allowed };
  if (mode === 'plan') result.plan = reviewPlan(result.reviews, capabilities, session, allowed, auth, context.worktree);
  if (expected && result.fingerprint !== expected) {
    return { output: result, code: 1 };
  }
  switch (mode) {
    case 'capture':
    case 'preview':
    case 'baseline':
    case 'reuse': {
      const output = processDelivery(base, flags, result, { baseline, proofs, reuse, preview, auth, targetEvidence }, context);
      return { output, code: preview && !output.equivalent ? 1 : 0 };
    }
    case 'record':
      record(base, flags, result, proofs, context);
      break;
    case 'plan':
    case 'snapshot':
      break;
    default: throw new Error('未知審查操作');
  }
  return { output: result, code: 0 };
}
