import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { glob, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const installer = fileURLToPath(new URL('../scripts/install.mjs', import.meta.url));
const skill = 'development-workflow';
const proposal = 'propose-workflow-rule';
const skills = fileURLToPath(new URL('../skills/', import.meta.url));
const manifests = await Array.fromAsync(glob('*/SKILL.md', { cwd: skills }));
const releasedSkills = manifests.map(file => dirname(file)).sort();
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

test('預覽、安裝兩個技能到兩個代理、逐檔比對與重跑', async t => {
  const root = await fixture(t);
  assert.ok(releasedSkills.includes(skill));
  assert.ok(releasedSkills.includes(proposal));
  const destinations = ['.agents', '.claude'].flatMap(agent =>
    releasedSkills.map(name => join(root, agent, 'skills', name)));
  const preview = await install(root, '--preview');
  for (const destination of destinations) assert.ok(preview.stdout.includes(`\tWouldInstall\t${destination}`));
  await assert.rejects(readdir(root), { code: 'ENOENT' });
  const fresh = await install(root);
  for (const destination of destinations) assert.ok(fresh.stdout.includes(`\tInstalled\t${destination}`));
  for (const agent of ['.agents', '.claude']) {
    for (const name of releasedSkills) {
      const source = join(skills, name);
      const installed = join(root, agent, 'skills', name);
      const entries = (await readdir(source, { recursive: true })).sort();
      assert.deepEqual((await readdir(installed, { recursive: true })).sort(), entries);
      for (const entry of entries) {
        if ((await lstat(join(source, entry))).isFile()) {
          assert.deepEqual(await readFile(join(installed, entry)), await readFile(join(source, entry)));
        }
      }
    }
  }
  const rerun = await install(root);
  for (const destination of destinations) assert.ok(rerun.stdout.includes(`\tUnchanged\t${destination}`));
});

test('指定單一代理，預覽與安裝均保留本機修改', async t => {
  const root = await fixture(t);
  const file = join(root, '.claude', 'skills', skill, 'references', 'testing.md');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, 'local edit');
  const independent = join(root, '.claude', 'skills', proposal);
  for (const flags of [['--preview'], []]) {
    await assert.rejects(install(root, '--agent', 'claude', ...flags), error =>
      error.code === 1 && error.stderr.includes(`\tConflict\t${join(root, '.claude', 'skills', skill)}`) &&
      error.stdout.includes(`\t${flags.length ? 'WouldInstall' : 'Installed'}\t${independent}`));
    assert.equal(await readFile(file, 'utf8'), 'local edit');
    await assert.rejects(readdir(join(root, '.agents')), { code: 'ENOENT' });
    if (flags.length) await assert.rejects(readdir(independent), { code: 'ENOENT' });
  }
  assert.deepEqual(await readFile(join(independent, 'SKILL.md')), await readFile(join(skills, proposal, 'SKILL.md')));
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
  for (const name of releasedSkills) {
    assert.equal(await realpath(join(root, '.agents', 'skills', name)), await realpath(join(skills, name)));
  }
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

test('並行安裝時每個技能各發布一次並可重跑', async t => {
  const root = await fixture(t);
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => install(root, '--agent', 'codex')));
  const outputs = results.map(r => (r.status === 'fulfilled' ? r.value : r.reason).stdout);
  for (const name of releasedSkills) {
    const destination = join(root, '.agents', 'skills', name);
    assert.equal(outputs.filter(output => output.includes(`\tInstalled\t${destination}`)).length, 1);
  }
  for (const result of results) {
    if (result.status === 'rejected') assert.match(result.reason.stdout + result.reason.stderr, /Conflict/);
  }
  const rerun = await install(root, '--agent', 'codex');
  assert.equal(rerun.stdout.match(/\tUnchanged\t/g)?.length, releasedSkills.length);
  assert.deepEqual((await readdir(join(root, '.agents', 'skills'))).sort(), releasedSkills);
});
