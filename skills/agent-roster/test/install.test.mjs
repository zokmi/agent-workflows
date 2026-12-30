// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { installAgent } from '../lib/install.mjs';
import { stamp } from '../lib/marker.mjs';

const entry = fileURLToPath(new URL('../../../bin/agent-workflows.mjs', import.meta.url));

/** 建立已蓋章候選檔與目的地目錄。 @param {import('node:test').TestContext} t */
function setup(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'agent-roster-install-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const candidate = join(root, 'demo.md');
  const body = (/** @type {string} */ text) =>
    stamp(`---\nname: demo\ndescription: 示範。\ntools: Read\n---\n<!-- agent-roster: template=demo template-version=1 sha256= -->\n\n${text}\n`);
  writeFileSync(candidate, body('內容'));
  const agents = join(root, 'agents');
  return { root, candidate, agents, destination: join(agents, 'demo.md'), body };
}

/** 在指定的檔案操作前加入測試動作，結束後還原內建模組。 */
function beforeFileOperation(t, operation, before) {
  const original = fs[operation];
  const mock = t.mock.method(fs, operation, (...args) => {
    before(...args);
    return original(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
}

test('installAgent 依狀態寫入，重跑為 Unchanged，衝突需 overwrite', (t) => {
  const { candidate, agents, destination } = setup(t);
  assert.deepEqual(installAgent(candidate, destination), { status: 'WouldInstall', written: true });
  assert.equal(readFileSync(destination, 'utf8'), readFileSync(candidate, 'utf8'));
  assert.deepEqual(installAgent(candidate, destination), { status: 'Unchanged', written: false });
  writeFileSync(destination, '手寫內容');
  assert.deepEqual(installAgent(candidate, destination), { status: 'Conflict', written: false });
  assert.equal(readFileSync(destination, 'utf8'), '手寫內容');
  assert.deepEqual(installAgent(candidate, destination, { overwrite: true }), { status: 'Conflict', written: true });
  assert.deepEqual(readdirSync(agents), ['demo.md'], '不得留下暫存檔');
});

test('installAgent 可更新同範本舊版，並拒絕未通過驗證的候選或檔名不符', (t) => {
  const { root, candidate, destination, body } = setup(t);
  mkdirSync(join(root, 'agents'));
  writeFileSync(destination, body('舊內容'));
  assert.deepEqual(installAgent(candidate, destination), { status: 'WouldUpdate', written: true });
  assert.throws(() => installAgent(candidate, join(root, 'agents', 'other.md')), /未通過驗證/);
  writeFileSync(candidate, readFileSync(candidate, 'utf8').replace('tools: Read', 'tools: Read, Edit'));
  assert.throws(() => installAgent(candidate, destination), /未通過驗證/);
});

test('建立時不覆蓋原子發布前才出現的檔案，即使給定 overwrite', (t) => {
  const { candidate, agents, destination } = setup(t);
  const createCompetingFile = (_temporary, target) => {
    if (target === destination) writeFileSync(destination, '其他程序寫入', { flag: 'wx' });
  };
  beforeFileOperation(t, 'renameSync', createCompetingFile);
  beforeFileOperation(t, 'linkSync', createCompetingFile);
  assert.deepEqual(installAgent(candidate, destination, { overwrite: true }), { status: 'Conflict', written: false });
  assert.equal(readFileSync(destination, 'utf8'), '其他程序寫入');
  assert.deepEqual(readdirSync(agents), ['demo.md']);
});

test('更新前重新檢查並保留暫存階段發生的手動修改', (t) => {
  const { candidate, agents, destination, body } = setup(t);
  mkdirSync(agents);
  writeFileSync(destination, body('舊內容'));
  const writeOriginal = fs.writeFileSync;
  beforeFileOperation(t, 'writeFileSync', (path) => {
    if (String(path).endsWith('.tmp')) writeOriginal(destination, '其他程序編輯');
  });
  assert.deepEqual(installAgent(candidate, destination, { overwrite: true }), { status: 'Conflict', written: false });
  assert.equal(readFileSync(destination, 'utf8'), '其他程序編輯');
  assert.deepEqual(readdirSync(agents), ['demo.md']);
});

test('同一目的地的第二次安裝要求稍後重試', (t) => {
  const { root, candidate, agents, destination, body } = setup(t);
  const competing = join(root, 'competing.md');
  writeFileSync(competing, body('其他候選內容'));
  mkdirSync(agents);
  writeFileSync(destination, body('舊內容'));
  let triedConcurrentInstall = false;
  beforeFileOperation(t, 'writeFileSync', (path) => {
    if (!String(path).endsWith('.tmp') || triedConcurrentInstall) return;
    triedConcurrentInstall = true;
    assert.throws(() => installAgent(competing, destination, { overwrite: true }), /安裝中/);
  });
  assert.deepEqual(installAgent(candidate, destination), { status: 'WouldUpdate', written: true });
  assert.equal(triedConcurrentInstall, true);
  assert.equal(readFileSync(destination, 'utf8'), readFileSync(candidate, 'utf8'));
  assert.deepEqual(readdirSync(agents), ['demo.md']);
});

test('路徑含 junction／符號連結或目的地為硬連結時拒絕寫入', (t) => {
  const { root, candidate } = setup(t);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  const linked = join(root, 'linked');
  symlinkSync(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => installAgent(candidate, join(linked, 'demo.md')), /符號連結或 junction/);
  assert.equal(existsSync(join(outside, 'demo.md')), false);

  const agents = join(root, 'agents');
  mkdirSync(agents);
  writeFileSync(join(root, 'shared.md'), '共用');
  linkSync(join(root, 'shared.md'), join(agents, 'demo.md'));
  assert.throws(() => installAgent(candidate, join(agents, 'demo.md')), /硬連結/);
});

test('CLI install 以退出碼回報是否寫入', (t) => {
  const { candidate, destination } = setup(t);
  /** @param {string[]} args */
  const cli = (args) => spawnSync(process.execPath, [entry, 'agent-roster', ...args], { encoding: 'utf8' });
  const first = cli(['install', candidate, destination]);
  assert.deepEqual([first.status, /WouldInstall 已寫入/.test(first.stdout)], [0, true]);
  assert.equal(cli(['install', candidate, destination]).status, 0);
  writeFileSync(destination, '手寫內容');
  assert.equal(cli(['install', candidate, destination]).status, 1);
  assert.equal(cli(['install', candidate, destination, '--overwrite']).status, 0);
  assert.equal(cli(['install', candidate]).status, 2);
});
