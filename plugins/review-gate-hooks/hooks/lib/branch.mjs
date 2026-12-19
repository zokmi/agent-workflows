/**
 * 分開判定分支風險與末段工單號，沒有明確編號時保留人工確認。
 * @param {string|null} branch Git 短分支名
 * @returns {{issue: string|null, feature: boolean, hotfix: boolean}} 單號、功能及熱修分支標記
 */
export function branchPolicy(branch) {
  const name = branch ?? '';
  const last = name.split('/').at(-1) ?? '';
  const date = /^#?\d{4}[-_]\d{1,2}[-_]\d{1,2}(?:$|[-_.]|T\d)/i.test(last);
  const match = /^#?(\d{1,6})(?:[-_][^_-].*)?$/.exec(last);
  return {
    issue: date ? null : match?.[1] ?? null,
    feature: /^feature\/|^\d+(?:$|[-_])/.test(name),
    hotfix: /^hotfix(?:\/|$)/.test(name),
  };
}
