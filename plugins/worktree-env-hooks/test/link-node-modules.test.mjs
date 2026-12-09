// @ts-check
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { escapeGitignore, formatResult, isWorktreeRemoval, linkWorktreeNodeModules } from '../hooks/link-node-modules.mjs';
import { createRepoWithWorktree, git, tempRoot, write } from './helpers.mjs';

/**
 * 判斷連結是否指向指定的實體目錄，接受 Windows 短路徑與長路徑的不同表示。
 * @param {string} link 連結
 * @param {string} target 目標
 */
function linksTo(link, target) {
  return lstatSync(link).isSymbolicLink() && relative(realpathSync.native(link), realpathSync.native(target)) === '';
}

test('lock 相同且 worktree 沒有 node_modules 時建立連結，根目錄預設略過', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const r = linkWorktreeNodeModules(wt);
  assert.ok(r);
  assert.equal(r.linked.length, 1);
  assert.ok(linksTo(join(wt, 'web', 'node_modules'), join(main, 'web', 'node_modules')));
  assert.equal(readFileSync(join(wt, 'web', 'node_modules', 'pkg', 'index.js'), 'utf8'), 'main');
  assert.equal(existsSync(join(wt, 'node_modules')), false, '根目錄不應建立連結');
});

test('--include-root 時也連結根目錄', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const r = linkWorktreeNodeModules(main, { includeRoot: true });
  assert.equal(r?.linked.length, 2);
  assert.ok(linksTo(join(wt, 'node_modules'), join(main, 'node_modules')));
});

test('dry-run 只回報不建立連結，再次執行會略過已連結項目', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const preview = linkWorktreeNodeModules(main, { dryRun: true });
  assert.equal(preview?.linked.length, 1);
  assert.equal(existsSync(join(wt, 'web', 'node_modules')), false);
  assert.match(formatResult(/** @type {any} */ (preview), true), /\[dry-run\] 已建立連結/);
  linkWorktreeNodeModules(main);
  const again = linkWorktreeNodeModules(main);
  assert.equal(again?.linked.length, 0);
  assert.equal(formatResult(/** @type {any} */ (again), false), '');
});

test('lock 不同時略過，--force 才連結', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { wt } = createRepoWithWorktree(root);
  write(join(wt, 'web', 'package-lock.json'), '{"lockfileVersion":3,"other":true}\n');
  const r = linkWorktreeNodeModules(wt);
  assert.deepEqual(r?.linked, []);
  assert.equal(r?.lockDiff.length, 1);
  assert.equal(existsSync(join(wt, 'web', 'node_modules')), false);
  assert.equal(linkWorktreeNodeModules(wt, { force: true })?.linked.length, 1);
});

test('lock 只差換行符號時視為相同', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { wt } = createRepoWithWorktree(root);
  write(join(wt, 'web', 'package-lock.json'), '{"lockfileVersion":3}\r\n');
  assert.equal(linkWorktreeNodeModules(wt)?.linked.length, 1);
});

test('實體 node_modules 預設只回報，--replace 才替換為連結', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  write(join(wt, 'web', 'node_modules', 'pkg', 'index.js'), 'own');
  const r = linkWorktreeNodeModules(wt);
  assert.equal(r?.replaceable.length, 1);
  assert.equal(readFileSync(join(wt, 'web', 'node_modules', 'pkg', 'index.js'), 'utf8'), 'own');
  const replaced = linkWorktreeNodeModules(wt, { replace: true });
  assert.equal(replaced?.replaced.length, 1);
  assert.ok(linksTo(join(wt, 'web', 'node_modules'), join(main, 'web', 'node_modules')));
  assert.equal(readFileSync(join(main, 'web', 'node_modules', 'pkg', 'index.js'), 'utf8'), 'main');
});

test('斷掉的連結在 lock 相同時改指向主 checkout，指向其他存在目錄則只回報', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const link = join(wt, 'web', 'node_modules');
  const gone = join(root, 'gone');
  mkdirSync(gone);
  symlinkSync(gone, link, 'junction');
  rmSync(gone, { recursive: true });
  const r = linkWorktreeNodeModules(wt);
  assert.equal(r?.relinked.length, 1);
  assert.ok(linksTo(link, join(main, 'web', 'node_modules')));

  const elsewhere = join(root, 'elsewhere');
  mkdirSync(elsewhere);
  unlinkSync(link);
  symlinkSync(elsewhere, link, 'junction');
  const other = linkWorktreeNodeModules(wt);
  assert.equal(other?.other.length, 1);
  assert.ok(linksTo(link, elsewhere));
});

test('.gitignore 未涵蓋連結時寫入 info/exclude，worktree 不出現未追蹤的連結', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  // 模擬非 Windows 符號連結不符合 `node_modules/` 規則的情形：改成完全不忽略 node_modules
  write(join(wt, '.gitignore'), '.bdd/\n');
  git(wt, 'commit', '-qam', 'no ignore');
  linkWorktreeNodeModules(wt);
  assert.equal(git(wt, 'status', '--porcelain', '--', 'web'), '');
  const exclude = readFileSync(join(main, '.git', 'info', 'exclude'), 'utf8');
  assert.match(exclude, /^\/web\/node_modules$/m);
  // 重複執行不會重複寫入
  unlinkSync(join(wt, 'web', 'node_modules'));
  linkWorktreeNodeModules(wt);
  assert.equal(readFileSync(join(main, '.git', 'info', 'exclude'), 'utf8').match(/\/web\/node_modules/g)?.length, 1);
});

test('escapeGitignore 跳脫特殊字元與結尾空白', () => {
  assert.equal(escapeGitignore('portal[v2]/node_modules'), 'portal\\[v2\\]/node_modules');
  assert.equal(escapeGitignore('a*b?/c'), 'a\\*b\\?/c');
  assert.equal(escapeGitignore('dir  '), 'dir\\ \\ ');
});

test('isWorktreeRemoval 只在移除 worktree 的呼叫回傳 true', () => {
  assert.equal(isWorktreeRemoval({ tool_name: 'ExitWorktree', tool_input: { action: 'remove' } }), true);
  assert.equal(isWorktreeRemoval({ tool_name: 'ExitWorktree', tool_input: { action: 'keep' } }), false);
  assert.equal(isWorktreeRemoval({ tool_name: 'PowerShell', cwd: '.', tool_input: { command: 'git worktree remove x' } }), true);
  assert.equal(isWorktreeRemoval({ tool_name: 'PowerShell', cwd: '.', tool_input: { command: 'Get-ChildItem' } }), false);
});

test('移除失敗後重新執行可補回被拆除的連結', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  linkWorktreeNodeModules(wt);
  const link = join(wt, 'web', 'node_modules');
  unlinkSync(link); // 模擬 guard 已拆除、但移除被拒或失敗
  assert.equal(linkWorktreeNodeModules(main)?.linked.length, 1);
  assert.ok(linksTo(link, join(main, 'web', 'node_modules')));
});

test('非 git 目錄或沒有 worktree 時回傳 null', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  assert.equal(linkWorktreeNodeModules(root), null);
});
