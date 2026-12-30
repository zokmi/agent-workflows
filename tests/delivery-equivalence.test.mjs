import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

/** 以獨立的初始基準及現況測試每條轉換邊界。 */
function pair() {
  const original = {
    base: 'main', repository: 'repo', worktree: 'work', branch: 'dev', flags: [],
    reviews: ['code-review'], head: 'old', headTree: 'oldTree', target: 'main1', mergeBase: 'base',
    deliveryTree: 'tree', rawDigest: 'raw', indexTree: 'oldTree', fingerprint: 'before',
  };
  return [original, { ...structuredClone(original), indexTree: 'tree', fingerprint: 'after' }];
}

/** 產生單一父節點、索引乾淨的完整提交。 */
function commit(current) {
  Object.assign(current, { head: 'new', headTree: 'tree', parents: ['old'] });
}

for (const [name, mutate, reason] of [
  ['A05 取消暫存', (a,b) => { a.indexTree='tree'; b.indexTree='oldTree'; }, 'index-tree-mismatch'],
  ['A06 只暫存部分檔案', (_,b) => b.indexTree='some', 'index-tree-mismatch'],
  ['A07 單檔部分區塊', (_,b) => b.indexTree='hunk', 'index-tree-mismatch'],
  ['A08 索引夾帶未審版本', (_,b) => b.indexTree='hidden', 'index-tree-mismatch'],
  ['B02 完整提交且索引乾淨', (_,b) => commit(b), null],
  ['B03 部分提交後仍保留工作差異', (_,b) => { commit(b); b.headTree='partial'; }, 'commit-tree-mismatch'],
  ['B04 夾帶額外檔案', (_,b) => { commit(b); b.deliveryTree='extra'; }, 'delivery-tree-mismatch'],
  ['B05 提交後再修改', (_,b) => { commit(b); b.rawDigest='changed'; }, 'raw-content-mismatch'],
  ['B06 拆兩次提交', (_,b) => { commit(b); b.parents=['middle']; }, 'parent-mismatch'],
  ['B07 amend 或 rebase 改父節點', (_,b) => { commit(b); b.parents=['other']; }, 'parent-mismatch'],
  ['B08 merge commit', (_,b) => { commit(b); b.parents.push('second'); }, 'parent-mismatch'],
  ['C01 目標前進', (_,b) => b.target='next', 'target-changed'],
  ['C02 目標前進但樹相同', (_,b) => {commit(b); b.target='same-tree-new-id';}, 'target-changed'],
  ['C03 同提交不同目標 ref', (_,b) => b.base='alias', 'target-changed'],
  ['C04 共同祖先變動', (_,b) => b.mergeBase='other', 'merge-base-changed'],
  ['C05 工作樹或倉庫變動', (_,b) => b.worktree='elsewhere', 'review-scope-changed'],
  ['C06 分支、旗標或審查改變', (_,b) => b.flags=['--feature'], 'review-scope-changed'],
  ['D03 模式或連結目標改變', (_,b) => b.deliveryTree='mode-change', 'delivery-tree-mismatch'],
  ['D04 正規化後相同但原始位元組不同', (_,b) => b.rawDigest='crlf', 'raw-content-mismatch'],
  ['E02 舊紀錄沒有原始基準', (a) => {delete a.rawDigest;}, 'legacy-evidence'],
]) {
  test(name, async () => {
    const { compareDelivery } = await import('../skills/delivery-review/bin/equivalence.mjs');
    const [a,b] = pair();
    mutate(a,b);
    const result = compareDelivery(a,b);
    assert.deepEqual(result.reasons, reason ? [reason] : []);
    assert.equal(result.commitReady, !reason);
    assert.equal(result.equivalent, !reason || reason === 'index-tree-mismatch');
  });
}

test('F04 兩端共用唯讀核心位元組一致', () => {
  for (const name of ['evidence','delivery-tree','equivalence','git-context','verification']) {
    assert.deepEqual(readFileSync(new URL('../skills/delivery-review/bin/'+name+'.mjs',import.meta.url)),
      readFileSync(new URL('../plugins/review-gate-hooks/hooks/lib/'+name+'.mjs',import.meta.url)));
  }
});
