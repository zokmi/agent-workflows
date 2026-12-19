/** 共用 Verify and publish 的七個必要工作名稱。 */
export const verifyJobs = ['verify-claude', ...['verify', 'verify-core'].flatMap(job =>
  ['ubuntu', 'macos', 'windows'].map(os => job + ' (' + os + '-latest)'))];
