import { branchPolicy } from './branch.mjs';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** 從目標倉庫讀取 Git 資料，失敗時不得產出部分指紋。 */
function git(...args) {
  // 從家目錄啟動，避免 Windows 優先找到待審工作樹內的 git.exe。
  return execFileSync('git', ['-C', process.cwd(), ...args], {
    cwd: homedir(), windowsHide: true, stdio: 'pipe', maxBuffer: 128 * 1024 * 1024,
  });
}

/** 解析單行輸出，保留路徑尾端空格。 */
function line(...args) {
  return git(...args).toString().replace(/\r?\n$/, '');
}

/** 依分支及人工核對的風險組合應做審查。 */
function required(branch, flags) {
  const policy = branchPolicy(branch);
  const feature = policy.feature || flags.has('--feature');
  const reviews = ['code-review'];
  if (feature || policy.hotfix || flags.has('--security')) reviews.push('security-review');
  if (feature) reviews.push('iso27001-secure-code-review');
  if (flags.has('--bdd')) reviews.push('bdd-skills:bdd-scenario-audit');
  if (flags.has('--sql')) reviews.push('sql-migration-review');
  return reviews;
}

/** 對每段資料分別雜湊，避免路徑或二進位內容的分隔歧義。 */
export function snapshot(base, flags) {
  const worktree = line('rev-parse', '--show-toplevel');
  process.chdir(worktree);
  const repository = line('rev-parse', '--path-format=absolute', '--git-common-dir');
  const branch = line('branch', '--show-current');
  const head = line('rev-parse', '--verify', 'HEAD');
  const target = line('rev-parse', '--verify', '--end-of-options', base + '^{commit}');
  const mergeBase = line('merge-base', '--all', target, head);
  if (!branch || mergeBase.includes('\n') || git('ls-files', '-u').length) {
    throw new Error('請先確認分支、唯一共同祖先及衝突狀態');
  }
  const reviews = required(branch, flags);
  const identity = { repository, worktree, branch, head, target, mergeBase, reviews };
  const hash = createHash('sha256');
  const add = data => hash.update(createHash('sha256').update(data).digest());
  add(JSON.stringify(identity));
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--binary', '--no-color', '--ignore-submodules=none'];
  add(git(...diff, '--cached', head, '--'));
  add(git(...diff, '--'));
  const paths = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(git('ls-files', '-z', '--others', '--exclude-standard')).split('\0');
  for (const path of paths) {
    if (!path) continue;
    const stat = lstatSync(path);
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error('請另行確認特殊檔案或巢狀倉庫');
    add(JSON.stringify([path, stat.mode]));
    add(stat.isSymbolicLink() ? readlinkSync(path, { encoding: 'buffer' }) : readFileSync(path));
  }
  return { ...identity, branchPolicy: branchPolicy(branch), fingerprint: hash.digest('hex') };
}

/** 定位每個 worktree 的私有紀錄。 */
function evidencePath() {
  return join(line('rev-parse', '--absolute-git-dir'), 'delivery-review.json');
}

/** 只接受完整清單與逐項證據 SHA-256，禁止自由文字。 */
function valid(result, proofs) {
  return Array.isArray(proofs) && result.reviews.length === proofs.length &&
    result.reviews.every(name => proofs.some(entry =>
      typeof entry === 'string' && entry.startsWith(name + '=') && /^[a-f0-9]{64}$/.test(entry.slice(name.length + 1))));
}

/** 完整驗證後才原子替換上次紀錄，不跟隨既有目的檔連結。 */
export function record(base, flags, result, proofs) {
  if (!valid(result, proofs)) throw new Error('證據不完整');
  const path = evidencePath();
  const temporary = path + '.' + randomUUID();
  writeFileSync(temporary, JSON.stringify({ base, flags: [...flags], fingerprint: result.fingerprint, proofs }),
    { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}

/** 有效時回傳已核對的候選，無紀錄回傳 null 以保留舊 hook；已存在但不符或無法驗證回傳 false。 */
export function verified(cwd, expected) {
  const previous = process.cwd();
  try {
    process.chdir(cwd);
    const path = evidencePath();
    let stat;
    try {
      stat = lstatSync(path);
    } catch (error) {
      return error.code === 'ENOENT' ? null : false;
    }
    if (!stat.isFile() || stat.size > 16384) return false;
    const { base, flags, fingerprint, proofs } = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof base !== 'string' || !base || base.startsWith('-') || !Array.isArray(flags) ||
        flags.some(flag => !options.includes(flag))) return false;
    const result = snapshot(base, new Set(flags));
    if (expected && expected.fingerprint !== result.fingerprint) return false;
    return fingerprint === result.fingerprint && valid(result, proofs) ? result : false;
  } catch {
    return false;
  } finally {
    process.chdir(previous);
  }
}

export const options = ['--feature', '--security', '--bdd', '--sql'];
