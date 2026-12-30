import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { realpathSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare } from '../lib/compare.mjs';

const cli = fileURLToPath(new URL('../../../bin/agent-workflows.mjs', import.meta.url));

test('健檢報告在 JSON 與 Markdown 間比較新增、消失、持續及範圍差異', t => {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'report-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const run = (data, ...args) => spawnSync(process.execPath, [cli, 'agent-roster', 'report', '-', ...args],
    { encoding: 'utf8', input: typeof data === 'string' ? data : JSON.stringify(data) });
  const before = compare({ home });
  before.claude.findings.push({ ref: 'PRIVATE', status: 'missing', line: 1 });
  before.overlap.duplicateRuleLines = 4;
  const md = run(before, '--format', 'markdown');
  assert.equal(md.status, 0, md.stderr);
  assert.doesNotMatch(md.stdout, /PRIVATE/);
  const path = join(home, 'before.md');
  writeFileSync(path, md.stdout);
  const after = compare({ home });
  after.codex.duplicateHooks.push({ event: 'Stop', count: 2 });
  after.overlap.duplicateRuleLines = 3;
  const result = JSON.parse(run(after, '--before', path).stdout);
  assert.deepEqual(result.delta.map(row => row.state).sort(), ['added','changed','removed','unchanged','unchanged']);
  assert.equal(result.delta.find(row => row.state === 'changed').before, 4);
  writeFileSync(path, JSON.stringify(result));
  assert.ok(JSON.parse(run(after, '--before', path).stdout).delta.every(row => row.state === 'unchanged'));
  after.claude.duplicatePlugins.push({name:'test',sources:['a','b']});
  after.codex.duplicates.push({name:'test',type:'skill',sources:['a','b','c']});
  const counts = JSON.parse(run(after).stdout).snapshot.counts;
  assert.equal(Object.entries(counts).find(([id]) => id.includes('/duplicates/'))[1],3);
  assert.equal(Object.entries(counts).find(([id]) => id.includes('/duplicatePlugins/'))[1],2);
  delete after.codex.duplicateHooks[0].count;
  assert.equal(run(after).status,2);
  after.codex.duplicateHooks[0].count = 2;
  after.overlap.memoryFiles = 1;
  assert.equal(run(after, '--before', path).status, 2);
  for (const bad of ['PRIVATE', '{}', '{"snapshot":"PRIVATE"}']) {
    const response = run(bad);
    assert.equal(response.status, 2);
    assert.doesNotMatch(response.stderr, /PRIVATE/);
  }
});
