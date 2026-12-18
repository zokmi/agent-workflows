import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('比對兩端設定，區分停用、未知、多版本與重複技能，排除私密設定', t => {
  const home = mkdtempSync(join(tmpdir(), 'compare test '));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  /** 建立隔離的測試設定及快取。 */
  function put(path, value) {
    const target = join(home, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  }
  put('.claude/settings.json', { enabledPlugins: { 'alpha@m': true, 'beta@m': false }, hooks: { Stop: [{ command: 'PRIVATE' }] } });
  put('.claude/plugins/installed_plugins.json', { plugins: {
    'alpha@m': [{ installPath: join(home, 'alpha'), version: '1', scope: 'user' }],
  } });
  put('.codex/config.toml', '[plugins."alpha@m"]\nenabled = true\n[plugins."beta@m"]\nenabled = false\n[plugins."other@m"]\nenabled = true\n[env]\nsecret = "PRIVATE"');
  put('.codex/plugins/cache/m/alpha/2/.codex-plugin/plugin.json', { name: 'alpha', version: '2' });
  put('.codex/plugins/cache/m/other/1/.codex-plugin/plugin.json', { name: 'other', version: '1' });
  put('.codex/plugins/cache/m/other/2/.codex-plugin/plugin.json', { name: 'other', version: '2' });
  put('.codex/plugins/cache/m/unused/2/.codex-plugin/plugin.json', { name: 'unused', version: '2' });
  put('.codex/hooks.json', { hooks: { SessionStart: [{}] } });
  put('.agents/skills/foo/SKILL.md', '---\nname: foo\n---');
  put('project/.agents/skills/foo/SKILL.md', '---\nname: foo\n---');
  put('project/AGENTS.md', '使用技能 `missing-tool` PRIVATE');
  const cli = fileURLToPath(new URL('../bin/agent-roster.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [cli, 'compare', '--home', home, '--project', join(home, 'project')], { encoding: 'utf8' });
  assert.doesNotMatch(output, /PRIVATE|unused/);
  const report = JSON.parse(output);
  assert.equal(report.plugins['alpha@m'].claude.version, '1');
  assert.deepEqual(report.plugins['alpha@m'].codex.candidates, ['2']);
  assert.equal(report.plugins['beta@m'].codex.state, 'disabled');
  assert.equal(report.plugins['other@m'].claude.state, 'unknown');
  assert.deepEqual(report.plugins['other@m'].codex.candidates, ['1', '2']);
  assert.equal(report.codex.duplicates[0].name, 'foo');
  assert.deepEqual(report.claude.hooks, ['Stop']);
  assert.deepEqual(report.codex.hooks, ['SessionStart']);
  assert.ok(report.codex.findings.some(f => f.ref === 'missing-tool'));
});
