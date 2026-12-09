// @ts-check
/**
 * 測試用：在暫存目錄建立含 worktree 的隔離 git repo。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** 隔離使用者與系統 git 設定的環境變數。 */
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(tmpdir(), 'nonexistent-gitconfig') };

/**
 * 在指定目錄執行 git。
 * @param {string} cwd 目錄
 * @param {...string} args git 參數
 */
export function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    cwd,
    env: gitEnv,
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

/**
 * 寫入檔案並自動建立上層目錄。
 * @param {string} file 檔案路徑
 * @param {string} content 內容
 */
export function write(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/**
 * 建立暫存根目錄，回傳路徑與清除函式。
 * @returns {{ root: string, cleanup: () => void }}
 */
export function tempRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wt-env-')));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/**
 * 建立主 checkout：`web/` 與根目錄各有 package.json、lock 檔與實體 node_modules，並提交後開一個 worktree。
 * @param {string} root 暫存根目錄
 * @returns {{ main: string, wt: string }}
 */
export function createRepoWithWorktree(root) {
  const main = join(root, 'repo');
  mkdirSync(main);
  git(main, 'init', '-q');
  write(join(main, '.gitignore'), 'node_modules/\n.bdd/\n');
  for (const dir of ['', 'web']) {
    write(join(main, dir, 'package.json'), '{}\n');
    write(join(main, dir, 'package-lock.json'), '{"lockfileVersion":3}\n');
  }
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
  for (const dir of ['', 'web']) write(join(main, dir, 'node_modules', 'pkg', 'index.js'), 'main');
  const wt = join(root, 'wt');
  git(main, 'worktree', 'add', '-q', wt, '-b', 'wt');
  return { main, wt };
}
