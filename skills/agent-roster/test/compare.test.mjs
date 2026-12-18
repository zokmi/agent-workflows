import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { compare } from '../lib/compare.mjs';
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

test('依實際清單分辨多來源、快取與覆寫，重複項目不透露命令或記憶', t => {
  const home = mkdtempSync(join(tmpdir(), 'roster-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  /** 寫入模擬的設定或快取。 */
  function put(path, value) {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  }
  const command = { type: 'command', command: 'PRIVATE' };
  const hooks = { Stop: [{ hooks: [command] }] };
  put('.claude/settings.json', { enabledPlugins: { 'alpha@m': true }, hooks, skillOverrides: { 'alpha:demo': 'off' } });
  put('.claude/plugins/installed_plugins.json', { plugins: {
    'alpha@m': [{ installPath: join(home, 'alpha'), version: '1', scope: 'user' }],
  } });
  put('alpha/hooks/hooks.json', { hooks });
  put('alpha/skills/demo/SKILL.md', 'demo');
  put('.claude/agents/readonly-auditor.md', '---\nname: readonly-auditor\n---');
  put('project/AGENTS.md', '使用技能 `code-review` `alpha:demo` PRIVATE 重複的工作流程規範');
  const memory = put('.claude/projects/p/memory/MEMORY.md', '使用技能 `code-review` `alpha:demo` PRIVATE 重複的工作流程規範');
  put('.codex/config.toml', '[plugins."alpha@m"]\nenabled = true');
  put('.codex/plugins/cache/m/alpha/1/.codex-plugin/plugin.json', { name: 'alpha', version: '1' });
  put('.codex/plugins/cache/m/alpha/1/skills/demo/SKILL.md', 'old');
  put('.codex/plugins/cache/m/alpha/2/.codex-plugin/plugin.json', { name: 'alpha', version: '2' });
  put('.codex/plugins/cache/m/alpha/2/skills/demo/SKILL.md', 'demo');
  put('.codex/skills/private-copy/SKILL.md', 'demo');
  const list = put('plugins.json', { installed: ['m', 'extra', 'off'].map(marketplaceName => ({
    name: 'alpha', marketplaceName, enabled: marketplaceName !== 'off', installed: true, version: '2', source: 'PRIVATE',
  })) });
  const cli = fileURLToPath(new URL('../bin/agent-roster.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [cli, 'compare', '--home', home, '--project', join(home, 'project'),
    '--codex-plugins', list, '--memory', memory], { encoding: 'utf8' });
  assert.doesNotMatch(output, /PRIVATE|MEMORY.md|重複的工作流程|old/);
  const report = JSON.parse(output);
  assert.equal(report.plugins['alpha@m'].versionMismatch, true);
  assert.equal(report.plugins['alpha@m'].codex.runtime.version, '2');
  assert.deepEqual(report.codex.duplicatePlugins, [{ name: 'alpha', sources: ['alpha@extra', 'alpha@m'] }]);
  assert.equal(report.codex.identicalSkills.length, 1);
  assert.equal(report.claude.findings.find(f => f.ref === 'alpha:demo').status, 'disabled');
  assert.deepEqual(report.claude.disabledSkills, ['alpha:demo']);
  assert.deepEqual(report.claude.duplicateHooks, [{ event: 'Stop', count: 2 }]);
  assert.deepEqual(report.claude.reviewAlternatives, [{ review: 'code-review', provider: 'readonly-auditor', requiresApproval: true }]);
  assert.deepEqual(report.codex.reviewAlternatives, []);
  assert.equal(report.overlap.memoryFiles, 1);
  assert.equal(report.overlap.memoryRuleLines, 1);
  const absent = compare({ home, runtime: [] }).plugins['alpha@m'];
  assert.equal(absent.codex.runtimeState, 'unlisted');
  assert.equal(absent.stateMismatch, null);
});

test('家目錄經由別名存取時，實際文件路徑仍可與記憶比對', t => {
  // 先展開 runner 的暫存短路徑，讓 junction 只引入受測的家目錄別名。
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'alias-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'alias');
  const real = join(root, 'real');
  mkdirSync(join(real, '.codex'), { recursive: true });
  symlinkSync(real, home, process.platform === 'win32' ? 'junction' : 'dir');
  const line = '測試相同的工作流程規範，經由家目錄別名仍只計算一次。';
  writeFileSync(join(real, '.codex/AGENTS.md'), line);
  writeFileSync(join(real, 'memory.md'), line);
  const report = compare({ home, memory: [join(home, 'memory.md')] });
  assert.equal(report.overlap.memoryRuleLines, 1);
  assert.throws(() => compare({ home, memory: [join(root, 'outside.md')] }), /記憶須為/);
});

test('快取內連結不能跨到同一使用者的私人技能', t => {
  const home = mkdtempSync(join(tmpdir(), 'cache-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.codex/plugins/cache/m/demo/1');
  const privateDir = join(home, '.codex/skills');
  mkdirSync(join(root, '.codex-plugin'), { recursive: true });
  mkdirSync(join(privateDir, 'example'), { recursive: true });
  writeFileSync(join(root, '.codex-plugin/plugin.json'), '{"name":"demo","version":"1"}');
  writeFileSync(join(privateDir, 'example/SKILL.md'), 'example');
  symlinkSync(privateDir, join(root, 'skills'), process.platform === 'win32' ? 'junction' : 'dir');
  const runtime = [{ name: 'demo', marketplaceName: 'm', enabled: true, version: '1' }];
  assert.deepEqual(compare({ home, runtime }).codex.identicalSkills, []);
});
