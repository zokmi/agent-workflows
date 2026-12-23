/** 共用 Verify and publish 的完整矩陣，手動執行包含 macOS。 */
export const verifyJobs = ['verify-claude', ...['verify', 'verify-core'].flatMap(job =>
  ['ubuntu', 'macos', 'windows'].map(os => job + ' (' + os + '-latest)'))];

/** 自動驗證保留 Linux、Windows 與 Claude，舊版完整矩陣仍須全數通過。 */
export const automaticJobs = verifyJobs.filter(name=>!name.endsWith('(macos-latest)'));
