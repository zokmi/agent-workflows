// @ts-check

/**
 * Git 工作目錄中有專案設定時啟用專案模式。
 * @param {string|null} root 已確認的 Git 工作目錄根路徑。
 * @param {boolean} hasProjectFile 工作來源中是否有專案設定。
 * @returns {'project'|'general'} 本次檢查模式。
 */
export function detectMode(root, hasProjectFile) {
  return root && hasProjectFile ? 'project' : 'general';
}