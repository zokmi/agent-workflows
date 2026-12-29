/** 只接受同一已審範圍的純暫存或直系完整提交，不推論目標前進的影響。 */
export function compareDelivery(original, current) {
  const full = original?.head !== current.head;
  const transition = full ? 'full-commit' : 'staging-only';
  const reasons = [];
  if (!original?.rawDigest || !original.deliveryTree) reasons.push('legacy-evidence');
  else if (original.base !== current.base || original.target !== current.target) reasons.push('target-changed');
  else if (original.mergeBase !== current.mergeBase) reasons.push('merge-base-changed');
  else if (['repository', 'worktree', 'branch', 'flags', 'reviews'].some(key =>
    JSON.stringify(original[key]) !== JSON.stringify(current[key]))) reasons.push('review-scope-changed');
  else if (original.deliveryTree !== current.deliveryTree) reasons.push('delivery-tree-mismatch');
  else if (original.rawDigest !== current.rawDigest) reasons.push('raw-content-mismatch');
  else if (full && (current.parents.length !== 1 || current.parents[0] !== original.head)) reasons.push('parent-mismatch');
  else if (full && (current.headTree !== original.deliveryTree || original.headTree === original.deliveryTree)) {
    reasons.push('commit-tree-mismatch');
  } else if (current.indexTree !== current.deliveryTree) reasons.push('index-tree-mismatch');

  const commitReady = reasons.length === 0;
  const equivalent = commitReady || (!full && reasons[0] === 'index-tree-mismatch');
  return {
    transition, equivalent, commitReady, reasons,
    status: commitReady ? 'eligible' : equivalent ? 'incomplete' : 'rejected',
    currentFingerprint: current.fingerprint, deliveryTree: current.deliveryTree,
    evidenceRecheckRequired: true,
  };
}

/** 僅對已完成歷程與整合計算的 v3 候選，比對原始基準及最近一次核准狀態。 */
export function compareAdvanced(original, previous, current) {
  const a = original.targetState;
  const b = previous.targetState;
  const c = current.targetState;
  const moved = previous.target !== current.target;
  const transition = moved ? 'target-advance' :
    previous.head !== current.head ? 'full-commit' : 'staging-only';
  const denied = reason => ({
    status: 'rejected', transition, equivalent: false, commitReady: false,
    currentFingerprint: current.fingerprint, reasons: [reason],
  });
  if (!a || !b || !c) return denied('target-evidence-missing');
  if (original.base !== current.base || a.ref !== c.ref) return denied('target-ref-mismatch');
  if (original.mergeBase !== current.mergeBase) return denied('merge-base-changed');
  if (moved && (previous.head !== current.head || previous.indexTree !== current.indexTree)) {
    return denied('combined-transition');
  }
  if (previous.head !== original.head && previous.head !== current.head) return denied('already-committed');
  if (a.tree !== c.tree) return denied('target-tree-changed');
  if (a.integrationTree !== c.integrationTree) return denied('integration-tree-mismatch');
  if (a.strategyDigest !== c.strategyDigest || a.historyEvidenceDigest !== c.historyEvidenceDigest ||
      (!moved && b.assessmentReportDigest !== c.assessmentReportDigest)) return denied('target-evidence-changed');
  if (!Number.isInteger(c.advanceCount) || c.advanceCount < 0 || c.advanceCount > 64 ||
      (moved ? c.advanceCount <= b.advanceCount : c.advanceCount !== b.advanceCount) ||
      (original.target === current.target) !== (c.advanceCount === 0)) return denied('target-not-fast-forward');

  // 目標例外只適用本次比對。原始身分與交付基準永不覆寫。
  const result = compareDelivery({ ...original, target: current.target }, current);
  result.transition = transition;
  if (moved && result.equivalent) {
    result.targetAdvance = {
      commitCount: c.advanceCount, fastForward: true, linearHistory: true, allTreesEqual: true,
      mergeBaseEqual: true, integrationTreeEqual: true, historyImpact: 'independent',
    };
  }
  return result;
}
