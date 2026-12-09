import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const usage = 'node scripts/sync.mjs --branch <branch> [--repository <path>] [--expected-origin <url>]';

/** 核對 checkout 與授權來源，僅將乾淨工作樹快轉至指定遠端分支。 */
function sync(repository, branch, expectedOrigin) {
  /** Git 直接接收參數陣列，排程執行時憑證錯誤可立即回報。 */
  function git(...args) {
    return execFileSync('git', args, {
      cwd: repository,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8',
      windowsHide: true,
    }).replace(/\r?\n$/, '');
  }

  /** fetch 可能花一段時間，合併前再確認工作樹與所選分支。 */
  function checkCheckout() {
    if (git('branch', '--show-current') !== branch) throw new Error('Checkout branch differs from --branch.');
    if (git('remote', 'get-url', 'origin') !== expectedOrigin) throw new Error('Origin differs from --expected-origin.');
    if (git('status', '--porcelain', '--untracked-files=all')) throw new Error('Checkout has local changes.');
  }

  // Git 會解析 macOS 的 /var 與 /private/var 等路徑別名。
  if (git('rev-parse', '--show-prefix')) throw new Error('Repository must be the checkout root.');
  git('check-ref-format', `refs/heads/${branch}`);
  checkCheckout();
  const tracking = `refs/remotes/origin/${branch}`;
  git('fetch', '--no-tags', '--no-write-fetch-head', 'origin', `+refs/heads/${branch}:${tracking}`);
  const next = git('rev-parse', '--verify', `${tracking}^{commit}`);
  checkCheckout();
  git('merge-base', '--is-ancestor', 'HEAD', next);
  git('merge', '--ff-only', '--no-squash', '--no-autostash', '--no-overwrite-ignore', next);
  if (git('rev-parse', 'HEAD') !== next) throw new Error('Checkout did not reach the fetched commit.');
  console.log(next);
}

try {
  const { values } = parseArgs({
    options: {
      branch: { type: 'string' },
      repository: { type: 'string', default: resolve(import.meta.dirname, '..') },
      'expected-origin': { type: 'string', default: 'https://github.com/zokmi/agent-workflows.git' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(usage);
  } else {
    if (!values.branch || !values.repository || !values['expected-origin']) throw new Error(usage);
    sync(resolve(values.repository), values.branch, values['expected-origin']);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
