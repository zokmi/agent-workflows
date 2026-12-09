// @ts-check
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pruneAngularCache } from '../hooks/prune-angular-cache.mjs';
import { createRepoWithWorktree, tempRoot, write } from './helpers.mjs';

const DAY = 24 * 60 * 60 * 1000;

/**
 * 建立一組快取並把所有項目時間設為指定天數前。
 * @param {string} checkout checkout 路徑
 * @param {string} hash 快取組名稱
 * @param {number} ageDays 幾天前
 */
function makeGroup(checkout, hash, ageDays) {
  const group = join(checkout, 'web', '.angular', 'cache', '18.2.21', 'angular-webpack', hash);
  const file = join(group, '0.pack');
  write(file, 'x');
  const time = new Date(Date.now() - ageDays * DAY);
  utimesSync(file, time, time);
  utimesSync(group, time, time);
  return group;
}

test('刪除主 checkout 與 worktree 中超過門檻的快取組，保留較新的', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const oldMain = makeGroup(main, 'old', 5);
  const freshMain = makeGroup(main, 'fresh', 1);
  const oldWt = makeGroup(wt, 'old', 10);
  const r = pruneAngularCache([main], { days: 3 });
  assert.equal(r.removed.length, 2);
  assert.equal(r.kept, 1);
  assert.equal(existsSync(oldMain), false);
  assert.equal(existsSync(oldWt), false);
  assert.equal(existsSync(freshMain), true);
});

test('快取組內有任何新檔案就保留', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main } = createRepoWithWorktree(root);
  const group = makeGroup(main, 'mixed', 9);
  write(join(group, 'index.pack'), 'new');
  assert.equal(pruneAngularCache([main], { days: 3 }).removed.length, 0);
  assert.equal(existsSync(group), true);
});

test('dry-run 不刪除；非 git 目錄也能處理；無效天數會丟出錯誤', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const group = makeGroup(root, 'plain', 7);
  assert.equal(pruneAngularCache([root], { days: 3, dryRun: true }).removed.length, 1);
  assert.equal(existsSync(group), true);
  assert.equal(pruneAngularCache([root], { days: 3 }).removed.length, 1);
  assert.equal(existsSync(group), false);
  assert.throws(() => pruneAngularCache([root], { days: 0 }), /無效的天數/);
});

test('不進入 node_modules 尋找快取', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const nested = makeGroup(join(root, 'node_modules', 'some-lib'), 'lib', 9);
  assert.equal(pruneAngularCache([root], { days: 3 }).removed.length, 0);
  assert.equal(existsSync(nested), true);
});

test('cache 或 angular-webpack 是連結時不跟進，不刪除 repo 外的目錄', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const outside = join(root, 'outside');
  const victim = join(outside, 'old-project');
  write(join(victim, 'a.txt'), 'keep');
  const old = new Date(Date.now() - 30 * DAY);
  utimesSync(join(victim, 'a.txt'), old, old);
  utimesSync(victim, old, old);
  const proj = join(root, 'proj');
  mkdirSync(join(proj, 'a', '.angular', 'cache', 'v1'), { recursive: true });
  symlinkSync(outside, join(proj, 'a', '.angular', 'cache', 'v1', 'angular-webpack'), 'junction');
  mkdirSync(join(proj, 'b', '.angular'), { recursive: true });
  symlinkSync(root, join(proj, 'b', '.angular', 'cache'), 'junction');
  const r = pruneAngularCache([proj], { days: 3 });
  assert.deepEqual(r.removed, []);
  assert.ok(existsSync(join(victim, 'a.txt')));
});
