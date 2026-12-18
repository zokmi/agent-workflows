import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../skills/session-handoff/bin/handoff.mjs', import.meta.url));

test('交接不污染工作樹、識別變更、拒絕跨分支覆寫並保留封存', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'handoff test '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const run = (cmd, args, input) => spawnSync(cmd, args, { cwd, env, input, encoding: 'utf8' });
  const git = (...args) => run('git', args);
  const handoff = (op, input) => run(process.execPath, [cli, op], input);
  assert.equal(git('init', '-b', 'main').status, 0);
  assert.equal(git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'start').status, 0);
  assert.equal(handoff('save', '  ').status, 2);
  assert.equal(handoff('save', '下一步：測試').status, 0);
  assert.equal(git('status', '--porcelain').stdout, '');
  assert.equal(handoff('save', '\0'.repeat(65536)).status, 2);
  assert.match(handoff('resume').stdout, /下一步：測試/);
  writeFileSync(join(cwd, 'new'), 'a');
  assert.equal(handoff('resume').status, 1);
  assert.equal(handoff('save', '已更新').status, 0);
  assert.equal(git('switch', '-c', 'other').status, 0);
  assert.equal(handoff('resume').status, 1);
  assert.equal(handoff('save', '不可覆蓋').status, 2);
  assert.equal(handoff('close').status, 2);
  git('switch', 'main');
  assert.match(handoff('close').stdout, /archive/);
  assert.equal(handoff('resume').status, 2);
});
