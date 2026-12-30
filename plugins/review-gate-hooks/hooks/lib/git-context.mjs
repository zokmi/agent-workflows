import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { boundedGit } from './verification.mjs';

/** 多個路徑共用一次查詢。遇到換行等歧義時逐一讀取，絕不猜測欄位邊界。 */
export function gitPaths(line, queries) {
  const paths = line('rev-parse', '--path-format=absolute', ...queries.flat()).split('\n');
  if (paths.length === queries.length && paths.every(path => isAbsolute(path) && !path.includes('\r'))) {
    return paths;
  }
  return queries.map(args => {
    const path = line('rev-parse', '--path-format=absolute', ...args);
    if (!isAbsolute(path)) throw new Error('無法識別 Git 路徑');
    return path;
  });
}

/** 限單次操作使用，僅保存工作樹與 Git 目錄位置。分支、提交、索引和檔案每次重新讀取。 */
export function createGitContext(cwd = process.cwd()) {
  // 從家目錄啟動，避免 Windows 優先找到待審工作樹內的 git.exe。
  const options = {
    cwd: homedir(), env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    windowsHide: true, stdio: 'pipe', maxBuffer: 128 * 1024 * 1024,
  };
  /** 呼叫指定工作目錄的 Git，保留 Hook 剩餘時間限制。 */
  const run = (dir, args) => boundedGit(['-C', dir, ...args], options);
  /** 只移除行末換行，保留路徑尾端空格。 */
  const text = bytes => bytes.toString().replace(/\r?\n$/, '');
  const [worktree, repository, gitDir] = gitPaths((...args) => text(run(resolve(cwd), args)), [
    ['--show-toplevel'], ['--git-common-dir'], ['--absolute-git-dir'],
  ]);
  /** 後續查詢固定以工作樹根目錄為基準，避免子目錄縮小比對範圍。 */
  const git = (...args) => run(worktree, args);
  return { worktree, repository, gitDir, git, line: (...args) => text(git(...args)) };
}
