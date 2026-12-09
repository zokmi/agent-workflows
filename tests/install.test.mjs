import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const installer = fileURLToPath(new URL('../scripts/install.mjs', import.meta.url));
const skill = 'development-workflow';
const source = fileURLToPath(new URL('../skills/development-workflow', import.meta.url));
const linkType = process.platform === 'win32' ? 'junction' : 'dir';

/** 每個案例使用含空白與特殊字元的獨立根目錄，結束時只清理該目錄。 */
async function fixture(t) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'workflow install [測試] '));
  t.after(async () => {
    assert.equal(dirname(resolve(root)), temp);
    await rm(root, { recursive: true, force: true });
  });
  return join(root, 'user');
}

/** 直接走 CLI，以實際的退出碼和輸出檢查使用者操作。 */
function install(root, ...args) {
  return exec(process.execPath, [installer, '--install-root', root, ...args]);
}

test('預覽、安裝到兩個目標、逐檔比對與重跑', async t => {
  const root = await fixture(t);
  assert.equal((await install(root, '--preview')).stdout.match(/WouldInstall/g)?.length, 2);
  await assert.rejects(readdir(root), { code: 'ENOENT' });
  assert.equal((await install(root)).stdout.match(/\bInstalled\b/g)?.length, 2);
  const references = await readdir(join(source, 'references'));
  const files = ['SKILL.md', ...references.map(name => join('references', name))];
  for (const agent of ['.agents', '.claude']) {
    const installed = join(root, agent, 'skills', skill);
    for (const file of files) {
      assert.deepEqual(await readFile(join(installed, file)), await readFile(join(source, file)));
    }
  }
  assert.equal((await install(root)).stdout.match(/Unchanged/g)?.length, 2);
});

test('指定單一代理，預覽與安裝均保留本機修改', async t => {
  const root = await fixture(t);
  await install(root, '--agent', 'claude');
  await assert.rejects(readdir(join(root, '.agents')), { code: 'ENOENT' });
  const file = join(root, '.claude', 'skills', skill, 'references', 'testing.md');
  await writeFile(file, 'local edit');
  for (const flags of [['--preview'], []]) {
    await assert.rejects(install(root, '--agent', 'claude', ...flags), error =>
      error.code !== 0 && (error.stdout + error.stderr).includes('Conflict'));
    assert.equal(await readFile(file, 'utf8'), 'local edit');
  }
});

test('同名空目錄、檔案與額外目錄均回報衝突', async t => {
  const root = await fixture(t);
  const installed = join(root, '.agents', 'skills', skill);
  await mkdir(installed, { recursive: true });
  await assert.rejects(install(root, '--agent', 'codex'), /Conflict/);
  assert.deepEqual(await readdir(installed), []);
  await rmdir(installed);
  await writeFile(installed, 'existing file');
  await assert.rejects(install(root, '--agent', 'codex'), /Conflict/);
  assert.equal(await readFile(installed, 'utf8'), 'existing file');
  await unlink(installed);
  await install(root, '--agent', 'codex');
  await mkdir(join(installed, 'local-only'));
  await assert.rejects(install(root, '--agent', 'codex'), /Conflict/);
  await readdir(join(installed, 'local-only'));
});

test('連結安裝可重跑，失效連結與巢狀連結均受保護', async t => {
  const root = await fixture(t);
  await install(root, '--agent', 'codex', '--link');
  assert.match((await install(root, '--agent', 'codex', '--link')).stdout, /Unchanged/);
  const linked = join(root, '.agents', 'skills', skill);
  assert.equal(await realpath(linked), await realpath(source));
  await assert.rejects(install(root, '--agent', 'codex'), /Conflict/);
  await install(root, '--agent', 'claude');
  const installed = join(root, '.claude', 'skills', skill);
  const absent = join(root, 'removed');
  await mkdir(absent);
  await symlink(absent, join(installed, 'local-link'), linkType);
  await rmdir(absent);
  await assert.rejects(install(root, '--agent', 'claude'), /Conflict/);
  assert.ok((await lstat(join(installed, 'local-link'))).isSymbolicLink());
  await unlink(linked);
  await mkdir(absent);
  await symlink(absent, linked, linkType);
  await rmdir(absent);
  await assert.rejects(install(root, '--agent', 'codex', '--link'), /Conflict/);
  assert.ok((await lstat(linked)).isSymbolicLink());
});

test('並行安裝只發布一份完整技能並可重跑', async t => {
  const root = await fixture(t);
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => install(root, '--agent', 'codex')));
  assert.equal(results.filter(r => r.status === 'fulfilled' && r.value.stdout.includes('Installed')).length, 1);
  for (const result of results) {
    if (result.status === 'rejected') assert.match(result.reason.stdout + result.reason.stderr, /Conflict/);
  }
  assert.match((await install(root, '--agent', 'codex')).stdout, /Unchanged/);
  assert.deepEqual(await readdir(join(root, '.agents', 'skills')), [skill]);
});
