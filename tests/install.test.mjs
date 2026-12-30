import { installedCli } from './helpers/installed-cli.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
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

test('只安裝技能時，舊入口仍提示統一 CLI 且不寫入設定', async t => {
  const root = await fixture(t);
  await install(root, '--agent', 'codex');
  const script = join(root, '.agents/skills/workflow-config/bin/workflow-config.mjs');
  await assert.rejects(exec(process.execPath, [script, 'sync', '--home', root]), error => {
    assert.equal(error.code, 2);
    assert.match(error.stderr, /agent-workflows workflow-config/);
    return true;
  });
  await assert.rejects(lstat(join(root, '.codex/AGENTS.md')), { code: 'ENOENT' });
});

/** 直接走 CLI，以實際的退出碼和輸出檢查使用者操作。 */
function install(root, ...args) {
  const env = { ...process.env, HOME: root, USERPROFILE: root,
    CODING_STYLE_USER_FILE: join(root, '.config', 'agent-workflows', 'coding-style.md'),
    CLAUDE_PLUGIN_DATA: join(root, 'plugin-data'),
  };
  return exec(process.execPath, [installer, '--install-root', root, ...args], { env });
}

test('預覽、安裝所有技能到兩個代理、逐檔比對與重跑', async t => {
  const root = await fixture(t);
  assert.ok(releasedSkills.includes(skill));
  assert.ok(releasedSkills.includes(proposal));
  assert.ok(releasedSkills.includes('delivery-review'));
  assert.ok(releasedSkills.includes('sql-migration-review'));
  assert.ok(releasedSkills.includes('session-handoff'));
  assert.ok(releasedSkills.includes('issue-writing'));
  assert.ok(releasedSkills.includes('workflow-config'));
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
  // 從兩個實際安裝點呼叫同一份 CLI，在隔離家目錄互相核對。
  const run = async (agent, ...args) => JSON.parse((await exec(process.execPath, [
    installedCli(join(root, agent, 'skills')), 'workflow-config', ...args, '--home', root,
  ])).stdout);
  assert.deepEqual(await run('.agents', 'status'), await run('.claude', 'status'));
  const { backup } = await run('.claude', 'sync');
  assert.deepEqual(await run('.agents', 'compare'), await run('.claude', 'compare'));
  await run('.agents', 'rollback', '--backup', backup);
  // 兩端安裝副本在同一個隔離工作樹核對分支、現行交接與封存。
  const cwd = join(root, 'repo');
  await mkdir(cwd);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const invoke = (command, ...args) => exec(command, args, { cwd, env });
  await invoke('git', 'init', '-b', '6587-grid');
  await invoke('git', '-c', 'user.name=test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'start');
  const entry = agent => installedCli(join(root, agent, 'skills'));
  const handoff = (agent, op) => invoke(process.execPath, entry(agent), 'session-handoff', op);
  const session = join(root, 'session.txt');
  await writeFile(session,'readonly-auditor,agent-workflows:delivery-review,agent-workflows:iso27001-secure-code-review');
  await writeFile(join(cwd,'AGENTS.md'),'使用技能 `delivery-review`');
  await writeFile(join(cwd,'CLAUDE.md'),'@AGENTS.md');
  for (const agent of ['.claude', '.agents']) {
    const cli = entry(agent);
    const planned = await invoke(process.execPath,cli,'delivery-review','HEAD','--session',session,'--allow-reviewer','code-review','readonly-auditor');
    assert.deepEqual(JSON.parse(planned.stdout).plan.map(row => row.route),['equivalent','pending','native']);
    const roster = entry(agent);
    const platform = agent === '.claude' ? 'claude' : 'codex';
    const audit = await invoke(process.execPath,roster,'agent-roster','audit','--agent',platform,'--home',cwd,'--available',session);
    assert.equal(JSON.parse(audit.stdout).summary.builtin,1);
    const { stdout } = await invoke(process.execPath, cli, 'delivery-review', 'HEAD');
    assert.deepEqual(JSON.parse(stdout).branchPolicy, { issue: '6587', feature: true, hotfix: false });
  }
  const imported = exec(process.execPath, [entry('.claude'), 'session-handoff',
    'import', '--branch', '6587-grid'], { cwd, env });
  imported.child.stdin.end('跨端交接');
  await imported;
  assert.match((await handoff('.agents', 'resume')).stdout, /跨端交接/);
  await handoff('.agents', 'archive');
  assert.equal(JSON.parse((await handoff('.claude', 'audit')).stdout).records.length, 1);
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

for (const mode of ['copy', 'link']) {
  test(`coding-style 以 ${mode} 安裝至兩個 agent，保留個人規範與本機衝突`, async t => {
    const root = await fixture(t);
    const home = join(root, 'home');
    const project = join(root, 'project');
    const personal = join(home, '.config', 'agent-workflows', 'coding-style.md');
    const data = join(root, 'plugin-data');
    const args = mode === 'link' ? ['--link'] : [];
    const agents = ['.agents', '.claude'];
    await mkdir(dirname(personal), { recursive: true });
    await mkdir(project);
    await writeFile(personal, '---\ncsharp:\n  exclude: ["**/*.sample.cs"]\n---\n');
    const before = createHash('sha256').update(await readFile(personal)).digest('hex');
    const env = { ...process.env, HOME: home, USERPROFILE: home, CODING_STYLE_USER_FILE: personal, CLAUDE_PLUGIN_DATA: data };
    const options = { cwd: project, env };
    await writeFile(join(project, 'Order.cs'), 'public class Order {}\n');

    const preview = await install(home, ...args, '--preview');
    const installed = await install(home, ...args);
    const rerun = await install(home, ...args);
    for (const agent of agents) {
      const destination = join(home, agent, 'skills', 'coding-style');
      assert.ok(preview.stdout.includes(`\tWouldInstall\t${destination}`));
      assert.ok(installed.stdout.includes(`\tInstalled\t${destination}`));
      assert.ok(rerun.stdout.includes(`\tUnchanged\t${destination}`));
      assert.equal((await lstat(destination)).isSymbolicLink(), mode === 'link');
      if (mode === 'link') {
        assert.equal(await realpath(destination), await realpath(join(skills, 'coding-style')));
      }
      const entry = installedCli(dirname(destination));
      const status = await exec(process.execPath, [entry, 'coding-style', 'status'], options);
      assert.match(status.stdout, /模式　通用/);
      assert.ok(status.stdout.includes('個人　已找到　' + personal));
      const check = await exec(process.execPath, [entry, 'coding-style', 'check', '--json', 'Order.cs'], options);
      assert.deepEqual(JSON.parse(check.stdout).diagnostics, []);
      assert.deepEqual(JSON.parse(check.stdout).files, ['Order.cs']);
    }
    assert.equal(createHash('sha256').update(await readFile(personal)).digest('hex'), before);

    const conflictHome = join(root, 'other-home');
    for (const agent of agents) {
      const file = join(conflictHome, agent, 'skills', 'coding-style', 'SKILL.md');
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, 'local style');
    }
    await assert.rejects(install(conflictHome, ...args), error =>
      error.code === 1 && agents.every(agent =>
        error.stderr.includes(`\tConflict\t${join(conflictHome, agent, 'skills', 'coding-style')}`)));
    for (const agent of agents) {
      assert.equal(await readFile(join(conflictHome, agent, 'skills', 'coding-style', 'SKILL.md'), 'utf8'), 'local style');
    }
  });
}
