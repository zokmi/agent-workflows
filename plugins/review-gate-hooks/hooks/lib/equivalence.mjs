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
