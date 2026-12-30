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
  const cli = fileURLToPath(new URL('../../../bin/agent-workflows.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [cli, 'agent-roster', 'compare', '--home', home, '--project', join(home, 'project')], { encoding: 'utf8' });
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
  const cli = fileURLToPath(new URL('../../../bin/agent-workflows.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [cli, 'agent-roster', 'compare', '--home', home, '--project', join(home, 'project'),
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

test('只稽核明示記憶的工具、停用技能及過期插件路徑，不輸出原文', t => {
  const home = mkdtempSync(join(tmpdir(), 'memory-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude/settings.json'), JSON.stringify({ skillOverrides: { 'secret-skill': 'off' } }));
  const file = join(home, 'PRIVATE.md');
  writeFileSync(file, ['工具 `secret-tool`', '技能 `secret-skill`', '技能 `$valid`',
    '~/.codex/plugins/cache/m/p/1.2.0/skills/PRIVATE', '~/.codex/plugins/cache/m/p/2.0.0/skills/PRIVATE'].join('\n'));
  const runtime = [{ name: 'p', marketplaceName: 'm', installed: true, enabled: true, version: '2.0.0' }];
  assert.deepEqual(compare({ home }).memoryFindings, []);
  const report = compare({ home, runtime, available: ['valid'], memory: [file, file] });
  assert.deepEqual(report.memoryFindings.filter(f => f.agent === 'codex'), [
    { memory: 1, line: 1, agent: 'codex', kind: 'reference', status: 'missing' },
    { memory: 1, line: 2, agent: 'codex', kind: 'reference', status: 'missing' },
    { memory: 1, line: 4, agent: 'codex', kind: 'pluginPath', status: 'outdated' },
  ]);
  assert.ok(report.memoryFindings.some(f => f.agent === 'claude' && f.line === 2 && f.status === 'disabled'));
  assert.doesNotMatch(JSON.stringify(report.memoryFindings), /PRIVATE|secret/);
  assert.ok(compare({ home, memory: [file] }).memoryFindings.some(f => f.agent === 'codex' && f.status === 'unknown'));
});

test('辨識相同 Hook 的命令列和 args，保留不同腳本、條件與執行選項', t => {
  const home = mkdtempSync(join(tmpdir(), 'hooks-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.codex'));
  const base = { command: 'node', args: ['PRIVATE file.mjs'], if: 'git' };
  const hooks = { PreToolUse: [
    { matcher: 'Edit|Write', hooks: [base, { ...base, args: ['other.mjs'] },
      { ...base, if: 'new' }, { ...base, async: true }, { ...base, timeout: 10 }] },
    { matcher: 'Write|Edit', hooks: [{ command: 'node   "PRIVATE file.mjs"', if: 'git' }] },
    { matcher: 'Edit', hooks: [{ ...base }, { ...base, args: ['different'] }] },
  ] };
  writeFileSync(join(home, '.codex/hooks.json'), JSON.stringify({ hooks }));
  const report = compare({ home }).codex;
  assert.deepEqual(report.duplicateHooks, []);
  assert.deepEqual(report.similarHooks, [{ event: 'PreToolUse', count: 2 }]);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|other.mjs/);
});

test('已啟用插件的根目錄變數可對應本機路徑，不混淆不同插件', t => {
  const home = mkdtempSync(join(tmpdir(), 'hooks-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.claude/plugins'), { recursive: true });
  const plugins = {};
  for (const id of ['a', 'b']) {
    const installPath = join(home, id);
    plugins[id + '@m'] = [{ installPath, scope: 'user' }];
    mkdirSync(join(installPath, 'hooks'), { recursive: true });
    writeFileSync(join(installPath, 'hooks/hooks.json'), JSON.stringify({ hooks: {
      Stop: [{ command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/x.mjs'] }],
    } }));
  }
  writeFileSync(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins }));
  writeFileSync(join(home, '.claude/settings.json'), JSON.stringify({
    enabledPlugins: { 'a@m': true, 'b@m': true }, hooks: { Stop: [{ command: 'node "' + join(home, 'a', 'x.mjs') + '"' }] },
  }));
  const { claude } = compare({ home });
  assert.deepEqual(claude.duplicateHooks, []);
  assert.deepEqual(claude.similarHooks, [{ event: 'Stop', count: 2 }]);
});

test('明示記憶也被匯入時仍查短名與停用路徑，家目錄兼專案時不重複計數', t => {
  const home = mkdtempSync(join(tmpdir(), 'compare-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.codex'));
  writeFileSync(join(home, '.codex/config.toml'), '[plugins."p@m"]\nenabled = false');
  writeFileSync(join(home, '.codex/hooks.json'), JSON.stringify({ hooks: { Stop: [{ command: 'node x' }] } }));
  mkdirSync(join(home, '.claude'));
  const settings = JSON.stringify({ hooks: { Stop: [{ command: 'node x' }] } });
  writeFileSync(join(home, '.claude/settings.json'), settings);
  writeFileSync(join(home, '.claude/settings.local.json'), settings);
  const file = join(home, '.codex/AGENTS.md');
  writeFileSync(file, '技能 `$valid`\n~/.codex/plugins/cache/m/p/1/x.md');
  const report = compare({ home, project: home, available: ['p:valid'], memory: [file, file] });
  assert.equal(report.overlap.memoryFiles, 1);
  assert.deepEqual(report.memoryFindings, [
    { memory: 1, line: 2, agent: 'codex', kind: 'pluginPath', status: 'disabled' },
  ]);
  assert.deepEqual(report.codex.duplicateHooks, []);
  assert.deepEqual(report.claude.duplicateHooks, [{ event: 'Stop', count: 2 }]);
});

test('版本健檢分開發布、安裝、停用與會話，不能用快取冒充已載入', t => {
  const home = mkdtempSync(join(tmpdir(), 'health-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.claude/plugins'), { recursive: true });
  writeFileSync(join(home, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'demo@m': false } }));
  writeFileSync(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: {
    'demo@m': [{ installPath: home, scope: 'user', version: '1.0.0' }],
  } }));
  const runtime = [{ name: 'demo', marketplaceName: 'm', enabled: true, version: '2.0.0' }];
  const versions = { 'demo@m': { released: 'v2.0.0', codex: '1.0.0' } };
  const result = compare({ home, runtime, versions }).health['demo@m'];
  assert.equal(result.released, '2.0.0');
  assert.deepEqual(result.claude.issues, ['disabled', 'version', 'session-unknown']);
  assert.deepEqual(result.codex.issues, ['cache', 'restart']);
  assert.equal(result.codex.loaded, '1.0.0');
  const file = join(home, 'versions.json');
  writeFileSync(file, JSON.stringify(versions));
  const cli = fileURLToPath(new URL('../../../bin/agent-workflows.mjs', import.meta.url));
  const report = JSON.parse(execFileSync(process.execPath, [cli, 'agent-roster', 'compare', '--home', home, '--versions', file]));
  assert.ok(report.health['demo@m'].codex.issues.includes('installation-unknown'));
  assert.ok(!report.health['demo@m'].codex.issues.includes('restart'));
  writeFileSync(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: {
    'demo@m': [{ installPath: home, scope: 'user' }],
  } }));
  const noVersion = compare({ home, runtime: [{ ...runtime[0], version: null }], versions });
  assert.deepEqual(noVersion.health['demo@m'].codex.issues, ['version-unknown']);
  assert.deepEqual(noVersion.health['demo@m'].claude.issues, ['disabled', 'version-unknown', 'session-unknown']);
  assert.throws(() => compare({ home, versions: { 'demo@m': { released: 'PRIVATE path' } } }));
});

test('分別核對兩端會話原生能力與待核准人選，不採用其他平台或磁碟自薦', t => {
  const home = mkdtempSync(join(tmpdir(),'review-session-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const cli = fileURLToPath(new URL('../../../bin/agent-workflows.mjs',import.meta.url));
  writeFileSync(join(home,'claude.txt'),'/readonly-auditor,security-review:security-review');
  writeFileSync(join(home,'codex.txt'),'other:code-review,agent-workflows:iso27001-secure-code-review');
  const run = () => JSON.parse(execFileSync(process.execPath,[cli, 'agent-roster','compare','--home',home,'--project',home,
    '--claude-available',join(home,'claude.txt'),'--available',join(home,'codex.txt')],{encoding:'utf8'}));
  const report = run();
  assert.equal(report.claude.reviewPlan[0].reason,'approval-required');
  assert.equal(report.claude.reviewPlan[1].route,'native');
  assert.equal(report.codex.reviewPlan[0].reason,'unavailable');
  assert.equal(report.codex.reviewPlan[2].route,'native');
  assert.equal(report.claude.reviewPlan[2].route,'pending');
  assert.equal(compare({home}).claude.reviewPlan,undefined);
});

test('同名歧義在雙端文件、記憶與 report 都保留，全名與唯一短名可解析', t => {
  const home = mkdtempSync(join(tmpdir(),'collision-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const file = join(home,'AGENTS.md');
  writeFileSync(file,'叫用技能 `delivery-review` `p:delivery-review` `sql-migration-review`');
  writeFileSync(join(home,'CLAUDE.md'),'@AGENTS.md');
  const available = ['p:delivery-review','q:delivery-review','p:sql-migration-review'];
  const result = compare({home,project:home,available,claudeAvailable:available,memory:[file]});
  for (const side of [result.claude,result.codex]) {
    assert.equal(side.findings.length,1);
    assert.equal(side.findings[0].status,'ambiguous');
  }
  assert.deepEqual(result.memoryFindings.map(row => row.status),['ambiguous','ambiguous']);
  const cli = fileURLToPath(new URL('../../../bin/agent-workflows.mjs',import.meta.url));
  const report = execFileSync(process.execPath,[cli, 'agent-roster','report','-'],{input:JSON.stringify(result),encoding:'utf8'});
  assert.match(report,/codex\/ambiguous\//);
  assert.doesNotMatch(report,/delivery-review/);
});

test('會話與停用設定同時存在時文件與記憶均依實際會話，仍保留停用設定', t => {
  const home = mkdtempSync(join(tmpdir(),'override-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  mkdirSync(join(home,'.claude'));
  writeFileSync(join(home,'.claude/settings.json'),JSON.stringify({skillOverrides:{'p:task':'off'}}));
  const file = join(home,'.claude/CLAUDE.md');
  writeFileSync(file,'技能 `/p:task`');
  const result = compare({ home, claudeAvailable:['p:task'], memory:[file] });
  assert.deepEqual(result.claude.disabledSkills,['p:task']);
  assert.deepEqual(result.claude.findings,[]);
  assert.deepEqual(result.memoryFindings,[]);
});
