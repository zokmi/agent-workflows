// @ts-check
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { isRemotePath, isSafeLocal, isWithin } from '../lib/paths.mjs';

test('isWithin 只接受根目錄內的本機路徑', () => {
  const root = resolve('/', 'base', 'home');
  assert.equal(isWithin(root, [root]), true);
  assert.equal(isWithin(join(root, 'a', 'b.md'), [root]), true);
  assert.equal(isWithin(join(root, '..', 'home-other', 'x.md'), [root]), false, '前綴相同的兄弟目錄不算在內');
  assert.equal(isWithin(join(root, '..', 'x.md'), [root]), false);
});

test('isSafeLocal 拒絕指向根目錄外的連結，接受指向根目錄內的連結', (t) => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'agent-roster-paths-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'root');
  const outside = join(base, 'outside');
  mkdirSync(join(root, 'inner'), { recursive: true });
  mkdirSync(outside);
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(outside, join(root, 'out-link'), type);
  symlinkSync(join(root, 'inner'), join(root, 'in-link'), type);
  assert.equal(isSafeLocal(join(root, 'out-link', 'a.md'), [root]), false);
  assert.equal(isSafeLocal(join(root, 'in-link', 'a.md'), [root]), true);
  assert.equal(isSafeLocal(join(root, 'missing', 'a.md'), [root]), true);
  assert.equal(isSafeLocal(join(outside, 'a.md'), [root]), false);
});

test('isSafeLocal 以連結展開後的實際目錄解析下一層相對連結', (t) => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'agent-roster-chain-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'a', 'proj');
  mkdirSync(join(project, 'd1', 'd2'), { recursive: true });
  mkdirSync(join(base, 'secret'));
  symlinkSync(project, join(project, 'd1', 'd2', 'back'), process.platform === 'win32' ? 'junction' : 'dir');
  try {
    symlinkSync(join('..', '..', 'secret'), join(project, 'b'), 'dir');
  } catch (error) {
    t.skip(`無法建立相對符號連結：${/** @type {Error} */ (error).message}`);
    return;
  }
  // 以邏輯路徑解析會落在 proj/d1 內；作業系統實際解析為 base/secret，必須拒絕。
  assert.equal(isSafeLocal(join(project, 'd1', 'd2', 'back', 'b', 'x.md'), [project]), false);
});

test('Windows 上辨識 UNC 與裝置路徑', { skip: process.platform !== 'win32' }, () => {
  assert.equal(isRemotePath('//evil.example/share/a.md'), true);
  assert.equal(isRemotePath('\\\\evil.example\\share'), true);
  assert.equal(isRemotePath('\\\\?\\C:\\a.md'), true);
  assert.equal(isRemotePath('C:/Users/a.md'), false);
  assert.equal(isWithin('//evil.example/share/a.md', ['C:/']), false);
});
