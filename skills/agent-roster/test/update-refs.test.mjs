import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, linkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stamp, inspect } from '../lib/marker.mjs';
import { inferRefs } from '../lib/infer-refs.mjs';
import { updateRefs } from '../lib/update-refs.mjs';

test('預設盤點兩端自訂技能及巢狀參考文件，列出失效引用，保護受管副本', t => {
  const f = fixture(t);
  const home = join(f.root, 'home');
  skillFixture(f, 'check-task', 'check');
  for (const dir of ['home/.claude', 'home/.agents', '.codex']) {
    mkdirSync(join(f.root, dir, 'skills/local/references/sub'), { recursive: true });
    f.put(dir + '/skills/local/SKILL.md', 'check-task');
    f.put(dir + '/skills/local/references/sub/test.md', 'demo:removed\n');
  }
  mkdirSync(join(home, '.agent-workflows'));
  f.put('home/.agent-workflows/config.json', JSON.stringify({ version: 1, sources: [{ name: 'local', project: null }] }));
  f.put('home/.claude/settings.json', JSON.stringify({ enabledPlugins: { 'demo@shop': false } }));
  f.put('home/.claude/skills/local/SKILL.md', [
    '執行 /demo:retired', 'https://example.test/demo:hidden', 'api-key:fake-secret-key',
    'password:samplevalue', '使用 `access_token:private-value`',
  ].join('\n'));
  f.put('list.json', JSON.stringify({ installed: [
    { name: 'demo', marketplaceName: 'shop', version: '2.0.0', enabled: true },
    { name: 'off', marketplaceName: 'shop', version: '1', enabled: false },
  ] }));
  f.put('AGENTS.md', ['使用 `gone:lost`', 'off:disabled', '.codex/plugins/cache/shop/demo/1/skills/check-task',
    'plugins/cache/other/demo/1/skills/check-task', 'demo:check-task', 'node:fs https://example.test',
    '<!-- demo:hidden -->', '```', 'demo:example', '```', '例如 demo:example', '禁止使用 demo:old',
    '使用 business-graph:business-graph-doctor', '<!-- plugin-ref business-graph agent=claude version=1 -->',
    '`Credentials:MasterKey` `build:prod` `npm run app:build-staging`'].join('\n'));
  const args = ['--home', home, '--codex-plugins', join(f.root, 'list.json')];
  const report = updateRefs(args, f.root);
  assert.equal(report.scopes.reduce((n, s) => n + s.scanned, 0), 7);
  assert.deepEqual(report.invalidRefs.filter(r => r.file === 'AGENTS.md').map(r => [r.line, r.reason]),
    [[1, 'plugin-missing'], [2, 'plugin-disabled'], [3, 'outdated'], [4, 'market-mismatch']]);
  assert.deepEqual(report.invalidRefs.filter(r => r.skill === 'removed').map(r => r.reason).sort(),
    ['plugin-disabled', 'skill-missing', 'skill-missing']);
  assert.equal(report.managedChanges.length, 1);
  assert.deepEqual(report.invalidRefs.filter(r => r.line === 1 && r.agent === 'claude').map(r => r.skill).sort(), ['removed', 'retired']);
  assert.doesNotMatch(JSON.stringify(report), /fake-secret-key|samplevalue|private-value|demo:hidden/);
  updateRefs([...args, '--apply'], f.root);
  assert.equal(f.get('home/.agents/skills/local/SKILL.md'), 'check-task');
  assert.match(f.get('.codex/skills/local/SKILL.md'), /demo:check-task/);
  assert.match(f.get('AGENTS.md'), /gone:lost/);
  assert.equal(updateRefs(args, f.root).changes.length, 0);
});

test('單一插件模式只檢查指定技能庫，批次區分無法驗證及失效，尊重跨端註記', t => {
  const f = fixture(t);
  skillFixture(f, 'check-task', 'check');
  const home = join(f.root, 'home');
  const dir = '.agents/skills/notes';
  mkdirSync(join(f.root, dir, 'references'), { recursive: true });
  f.put(dir + '/SKILL.md', 'demo:check-task\n<!-- plugin-ref demo agent=claude version=1 -->');
  f.put(dir + '/references/a.md', '<!-- 多行\ndemo:example -->\n使用 demo:gone 和 other:lost');
  f.put(dir + '/README.md', 'demo:ignored');
  const single = updateRefs(['--plugin', 'demo', '--version', '2.0.0', '--home', home, '--apply'], f.root);
  assert.deepEqual(single.invalidRefs.map(i => [i.line, i.skill]), [[3, 'gone']]);
  assert.deepEqual(single.changes, []);
  f.put('list.json', JSON.stringify({ installed: ['demo', 'other'].map(name =>
    ({ name, enabled: true, version: '2.0.0', marketplaceName: 'shop' })) }));
  const batch = updateRefs(['--home', home, '--codex-plugins', join(f.root, 'list.json'),
    '--agent', 'codex', '--file', dir + '/references/a.md', '--apply'], f.root);
  assert.equal(batch.scopes[1].scanned, 2);
  assert.deepEqual(batch.invalidRefs.map(i => i.reason), ['skill-missing']);
  assert.deepEqual(batch.unverifiedRefs.map(i => i.reason), ['cache-mismatch']);
  assert.deepEqual(batch.changes, []);
});

test('批次依啟用市場、版本及作用域合併更新，預覽不寫入且可重跑', t => {
  const f = fixture(t);
  const home = join(f.root, 'home');
  const installed = {};
  const flags = {};
  for (const plugin of ['demo', 'extra', 'disabled', 'project-only']) {
    const id = plugin + '@shop';
    const installPath = join(home, '.claude/plugins/cache/shop', plugin, '3');
    const dir = join(installPath, 'skills/check-task');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: check-task\n---\n');
    installed[id] = [{ scope: 'user', version: '3', installPath }];
    flags[id] = ['demo', 'extra'].includes(plugin);
  }
  f.put('home/.claude/plugins/installed_plugins.json', JSON.stringify({ plugins: installed }));
  f.put('home/.claude/settings.json', JSON.stringify({ enabledPlugins: flags }));
  f.put('.claude/settings.json', JSON.stringify({ enabledPlugins: { 'project-only@shop': true } }));
  skillFixture(f, 'check-task', 'check');
  skillFixture(f, 'wrong-task', 'other', '', '2.0.0', 'stale');
  f.put('list.json', JSON.stringify({ installed: [
    { name: 'demo', marketplaceName: 'shop', version: '2.0.0', enabled: true },
    { name: 'demo', marketplaceName: 'stale', version: '2.0.0', enabled: false },
  ] }));
  f.put('home/.claude/CLAUDE.md', 'demo:check-task extra:check-task disabled:check-task project-only:check-task');
  f.put('.claude/agents/reviewer.md', 'check-task project-only:check-task');
  f.put('AGENTS.md', 'check-task wrong-task plugins/cache/stale/demo/1/skills/check-task');
  mkdirSync(join(f.root, 'prompts'));
  f.put('prompts/both.md', 'demo:check-task');
  f.put('prompts/limited.md', 'demo:check-task\n<!-- plugin-ref demo agent=claude version=3 -->\n');
  const args = ['--home', home, '--codex-plugins', join(f.root, 'list.json')];
  const preview = updateRefs(args, f.root);
  assert.equal(preview.changes.length, 4);
  assert.doesNotMatch(f.get('AGENTS.md'), /plugin-ref/);
  updateRefs([...args, '--apply'], f.root);
  assert.match(f.get('home/.claude/CLAUDE.md'), /demo version=3[\s\S]*extra version=3/);
  assert.doesNotMatch(f.get('home/.claude/CLAUDE.md'), /(?:disabled|project-only) version/);
  assert.match(f.get('.claude/agents/reviewer.md'), /project-only version=3/);
  assert.match(f.get('AGENTS.md'), /demo:check-task[\s\S]*demo version=2.0.0/);
  assert.doesNotMatch(f.get('AGENTS.md'), /demo:wrong-task|stale\/demo\/2/);
  assert.match(f.get('prompts/both.md'), /agent=claude version=3/);
  assert.match(f.get('prompts/both.md'), /agent=codex version=2.0.0/);
  assert.doesNotMatch(f.get('prompts/limited.md'), /agent=codex/);
  assert.deepEqual(updateRefs(args, f.root).changes, []);
  f.put('prompts/ambiguous.md', 'check-task');
  f.put('.claude/settings.json', JSON.stringify({ enabledPlugins: { 'extra@shop': false } }));
  skillFixture(f, 'check-task', 'check', '', '2.0.0', 'different');
  f.put('list.json', JSON.stringify({ installed: [
    { name: 'demo', marketplaceName: 'different', version: '2.0.0', enabled: true },
  ] }));
  updateRefs([...args, '--apply'], f.root);
  assert.equal(f.get('prompts/ambiguous.md'), 'check-task');
});

test('批次排除衝突市場、無效版本與未安裝項目，清單異常時不寫入', t => {
  const f = fixture(t);
  skillFixture(f, 'check-task', 'check');
  const args = ['--home', join(f.root, 'home'), '--agent', 'codex', '--apply',
    '--codex-plugins', join(f.root, 'list.json')];
  const row = { name: 'demo', marketplaceName: 'shop', version: '2.0.0', enabled: true };
  f.put('AGENTS.md', 'demo:check-task');
  f.put('list.json', JSON.stringify({ installed: [row, { ...row, marketplaceName: 'second' },
    { ...row, name: 'unknown', version: '..' }, { ...row, name: 'gone', installed: false },
    { ...row, name: 'agent-workflows' }, { ...row, name: 'missing' }] }));
  const report = updateRefs(args, f.root);
  assert.deepEqual(report.scopes[0].skipped.map(item => item.reason),
    ['ambiguous', 'ambiguous', 'unknown-version', 'cache-mismatch']);
  assert.deepEqual(report.changes, []);
  f.put('list.json', '{}');
  assert.throws(() => updateRefs(args, f.root), /installed/);
  assert.throws(() => updateRefs(['--plugin', 'demo'], f.root), /--version/);
  assert.throws(() => updateRefs(['--expect', 'AGENTS.md=check-task'], f.root), /--plugin/);
  assert.equal(f.get('AGENTS.md'), 'demo:check-task');
});

test('批次跨插件判斷任務唯一性，拒絕錯誤版本輸出及重跑新增的簡稱', t => {
  const f = fixture(t);
  const home = join(f.root, 'home');
  const flags = {};
  const installed = {};
  for (const [plugin, skills] of [['demo-tools', ['check-task', 'audit-orders']], ['extra', ['demo-tools', 'check-orders']]]) {
    const installPath = join(home, '.claude/plugins/cache/shop', plugin, '1');
    const id = plugin + '@shop';
    flags[id] = true;
    installed[id] = [{ scope: 'user', version: '1', installPath }];
    for (const skill of skills) {
      const dir = join(installPath, 'skills', skill);
      mkdirSync(dir, { recursive: true });
      const description = skill.endsWith('-orders') ? '核對訂單付款明細' : '';
      writeFileSync(join(dir, 'SKILL.md'), '---\nname: ' + skill + '\ndescription: ' + description + '\n---\n');
    }
  }
  flags['broken@shop'] = true;
  installed['broken@shop'] = [{ scope: 'user', version: { private: 'do-not-print' } }];
  f.put('home/.claude/plugins/installed_plugins.json', JSON.stringify({ plugins: installed }));
  f.put('home/.claude/settings.json', JSON.stringify({ enabledPlugins: flags }));
  f.put('CLAUDE.md', '核對訂單付款明細\ncheck-task');
  const args = ['--home', home, '--agent', 'claude'];
  const result = updateRefs([...args, '--apply'], f.root);
  assert.doesNotMatch(JSON.stringify(result), /do-not-print/);
  assert.doesNotMatch(f.get('CLAUDE.md'), /-orders/);
  assert.match(f.get('CLAUDE.md'), /demo-tools:check-task/);
  assert.deepEqual(updateRefs(args, f.root).changes, []);
});

test('公開 CLI 可從標準輸入批次更新，保護另一端、未知技能與共用提示詞', t => {
  const f = fixture(t);
  skillFixture(f, 'check-task', 'check');
  f.put('AGENTS.md', 'check-task\n.codex/plugins/cache/shop/demo/1/skills/check-task\n' +
    '.claude/plugins/cache/shop/demo/1/skills/check-task\nplugins/cache/shop/demo/1/skills/removed');
  f.put('CLAUDE.md', 'check-task');
  mkdirSync(join(f.root, 'prompts'));
  f.put('prompts/shared.md', 'check-task');
  const cli = fileURLToPath(new URL('../../../bin/agent-workflows.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'agent-roster', 'update-refs', '--apply',
    '--home', join(f.root, 'home'), '--codex-plugins', '-'], { cwd: f.root, encoding: 'utf8',
    input: JSON.stringify({ installed: [{ name: 'demo', marketplaceName: 'shop', version: '2.0.0', enabled: true }] }) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).changes.length, 1);
  assert.match(f.get('AGENTS.md'), /\.codex.*demo\/2.0.0/);
  assert.match(f.get('AGENTS.md'), /\.claude.*demo\/1\//);
  assert.match(f.get('AGENTS.md'), /demo\/1\/skills\/removed/);
  assert.equal(f.get('CLAUDE.md'), 'check-task');
  assert.equal(f.get('prompts/shared.md'), 'check-task');
});

/** 在獨立專案透過公開 CLI 驗證預覽與寫入。 */
function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'refs-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.claude/agents'), { recursive: true });
  mkdirSync(join(root, 'home'));
  const cli = fileURLToPath(new URL('../../../bin/agent-workflows.mjs', import.meta.url));
  return {
    root,
    put: (file, text) => writeFileSync(join(root, file), text),
    get: file => readFileSync(join(root, file), 'utf8'),
    run: (...args) => spawnSync(process.execPath, [cli, 'agent-roster', 'update-refs',
      '--plugin', 'demo', '--version', '2.0.0', '--home', join(root, 'home'), ...args], { cwd: root, encoding: 'utf8' }),
  };
}

/** 建立隔離的第三方技能快取，不使用本機已安裝插件。 */
function skillFixture({ root, put }, skill, description, body = '', version = '2.0.0', market = 'shop') {
  const base = 'home/.codex/plugins/cache/' + market + '/demo/' + version;
  mkdirSync(join(root, base, '.codex-plugin'), { recursive: true });
  put(base + '/.codex-plugin/plugin.json', JSON.stringify({ name: 'demo', version }));
  const dir = base + '/skills/' + skill;
  mkdirSync(join(root, dir), { recursive: true });
  put(dir + '/SKILL.md', '---\nname: ' + skill + '\ndescription: ' + description + '\n---\n' + body);
}

test('兩端版本不同時，自動與指定端都不改另一端的文件或快取路徑', t => {
  const f = fixture(t);
  const args = ['--plugin', 'demo', '--version', '2.0.0', '--home', join(f.root, 'home'), '--apply'];
  skillFixture(f, 'audit-orders', '核對訂單付款明細');
  const old = 'home/.claude/plugins/cache/shop/demo/1.0.0/skills/old';
  mkdirSync(join(f.root, old), { recursive: true });
  f.put(old + '/SKILL.md', '---\nname: old\n---');
  mkdirSync(join(f.root, '.codex'));
  f.put('.codex/AGENTS.md', '核對訂單付款明細');
  f.put('.claude/agents/check.md', 'demo:old');
  f.put('CLAUDE.md', 'demo:old');
  f.put('AGENTS.md', '~/.claude/plugins/cache/shop/demo/1.0.0/skills/old/SKILL.md');
  updateRefs(args, f.root);
  assert.equal(f.get('CLAUDE.md'), 'demo:old');
  assert.equal(f.get('.claude/agents/check.md'), 'demo:old');
  assert.match(f.get('.codex/AGENTS.md'), /demo:audit-orders/);
  assert.match(f.get('AGENTS.md'), /1\.0\.0/);
  assert.deepEqual(updateRefs([...args, '--agent', 'codex'], f.root).changes, []);
  for (const extra of [['--file', 'CLAUDE.md'], ['--expect', '.claude/agents/check.md=old']]) {
    assert.throws(() => updateRefs([...args, '--agent', 'codex', ...extra], f.root));
  }
  assert.throws(() => updateRefs([...args, '--agent', 'claude', '--no-auto'], f.root));
  assert.throws(() => updateRefs([...args, '--agent', 'invalid'], f.root));
});

test('通用代理不因被派工就引入上游技能，情境版次與審核檔不代表情境審核', () => {
  const skills = [{ name: 'requesting-code-review', description: '', instructions: ['Dispatch a `general-purpose` subagent'] }];
  assert.equal(inferRefs('.claude/agents/general-purpose.md', 'General purpose', 'superpowers', skills).size, 0);
  const audit = [{ name: 'bdd-scenario-audit', description: '唯讀檢核 BDD 文件', instructions: [] }];
  const text = '檢查情境版次、run、截圖、平行彙總及審核檔屬於相同候選。依 bdd-skills:bdd-result-audit 處理。';
  assert.equal(inferRefs('SKILL.md', text, 'bdd-skills', audit).size, 0);
  assert.equal(inferRefs('SKILL.md', '核對 BDD 情境版次及審核檔。', 'bdd-skills', audit).size, 0);
  assert.equal(inferRefs('SKILL.md', '核對 BDD 情境審核檔是否與 run 同版。', 'bdd-skills', audit).size, 0);
  assert.equal(inferRefs('SKILL.md', '請執行 BDD 情境稽核。', 'bdd-skills', audit).size, 1);
});

test('共用提示詞分端記錄版本，不能因重跑覆蓋另一端的版本', t => {
  const f = fixture(t);
  const base = ['--plugin', 'demo', '--home', join(f.root, 'home'), '--apply'];
  skillFixture(f, 'audit-orders', '核對訂單付款明細');
  mkdirSync(join(f.root, 'home/.claude/plugins/cache/shop/demo/1.0.0'), { recursive: true });
  mkdirSync(join(f.root, 'prompts'));
  f.put('prompts/pay.md', 'demo:audit-orders\n<!-- plugin-ref demo version=0.1.0 -->\n');
  for (const [agent, version] of [['claude', '1.0.0'], ['codex', '2.0.0'], ['claude', '1.0.0']]) {
    updateRefs([...base, '--agent', agent, '--version', version], f.root);
  }
  assert.match(f.get('prompts/pay.md'), /agent=claude version=1.0.0/);
  assert.match(f.get('prompts/pay.md'), /agent=codex version=2.0.0/);
  assert.doesNotMatch(f.get('prompts/pay.md'), /version=0\.1\.0/);
  f.put('.claude/agents/pay.md', f.get('prompts/pay.md'));
  assert.deepEqual(updateRefs([...base, '--agent', 'claude', '--version', '1.0.0'], f.root).changes, []);
});

test('Codex 工作樹中的 Claude 文件仍屬於 Claude，指定設定目錄也不能越端', t => {
  const f = fixture(t);
  skillFixture(f, 'audit-orders', '核對訂單付款明細');
  const dir = '.codex/worktrees/abc/repo';
  mkdirSync(join(f.root, dir, '.claude/agents'), { recursive: true });
  for (const file of ['CLAUDE.md', '.claude/agents/check.md', 'AGENTS.md']) f.put(dir + '/' + file, 'demo:audit-orders');
  const args = ['--agent', 'codex', '--plugin', 'demo', '--version', '2.0.0', '--home', join(f.root, 'home')];
  assert.deepEqual(updateRefs(args, join(f.root, dir)).changes.map(change => change.file), ['AGENTS.md']);
  assert.throws(() => updateRefs([...args, '--file', 'agents/check.md'], join(f.root, dir, '.claude')));
});

test('Claude 工作樹和空快取不能把 Codex 技能推斷套到 Claude', t => {
  const f = fixture(t);
  skillFixture(f, 'audit-orders', '核對訂單付款明細');
  mkdirSync(join(f.root, 'home/.claude/plugins/cache/shop/demo/2.0.0'), { recursive: true });
  const dir = '.claude/worktrees/topic';
  mkdirSync(join(f.root, dir), { recursive: true });
  f.put(dir + '/CLAUDE.md', '核對訂單付款明細');
  f.put(dir + '/AGENTS.md', '核對訂單付款明細');
  const args = ['--plugin', 'demo', '--version', '2.0.0', '--home', join(f.root, 'home')];
  assert.deepEqual(updateRefs(args, join(f.root, dir)).changes.map(change => change.file), ['AGENTS.md']);
});

test('不帶 expect，按新版派工、任務說明及技能簡稱自動補缺，忽略舊版與無關文件', t => {
  const f = fixture(t);
  const { root, put, get, run } = f;
  skillFixture(f, 'audit-orders', '核對訂單付款明細與退款紀錄', '交由 `order-reviewer` 子代理複審。');
  skillFixture(f, 'old-audit', '核對訂單付款明細', '', '1.0.0');
  skillFixture(f, 'image-check', '檢查圖片格式與尺寸');
  mkdirSync(join(root, 'prompts/nested'), { recursive: true });
  mkdirSync(join(root, '.codex/agents'), { recursive: true });
  put('.codex/agents/order-reviewer.md', '負責最後複審。');
  put('prompts/nested/pay.md', '每次發版前核對訂單付款明細。');
  put('AGENTS.md', '執行 `image-check`。');
  put('CLAUDE.md', '檢查結果後交由人工審查。');
  put('prompts/skip.md', '禁止使用 `image-check`。\n```\n核對訂單付款明細\n```');
  const preview = run();
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).changes.length, 3);
  assert.doesNotMatch(get('AGENTS.md'), /demo:/);
  assert.equal(run('--apply').status, 0);
  assert.match(get('.codex/agents/order-reviewer.md'), /demo:audit-orders/);
  assert.match(get('prompts/nested/pay.md'), /demo:audit-orders/);
  assert.doesNotMatch(get('prompts/nested/pay.md'), /old-audit/);
  assert.match(get('AGENTS.md'), /demo:image-check/);
  assert.doesNotMatch(get('prompts/skip.md'), /demo:/);
  assert.deepEqual(JSON.parse(run().stdout).changes, []);
});

test('範本只配對新版有提供的審核技能，通用描述與重複描述不推測', () => {
  const skills = ['bdd-scenario-audit', 'bdd-test-plan'].map(name =>
    ({ name, description: '規劃本機實測報告', instructions: [] }));
  const matched = inferRefs('.claude/agents/readonly-auditor.md', '規劃本機實測報告', 'bdd-skills', skills);
  assert.deepEqual([...matched.keys()], ['bdd-scenario-audit']);
  assert.equal(inferRefs('AGENTS.md', '規劃本機實測報告', 'bdd-skills', skills).size, 0);
  assert.deepEqual([...inferRefs('AGENTS.md', '請審查 BDD 情境。', 'bdd-skills', skills).keys()], ['bdd-scenario-audit']);
  assert.equal(inferRefs('AGENTS.md', '禁止使用 bdd-skills。\n請審查 BDD 情境。', 'bdd-skills', skills).size, 0);
});

test('不同市場的同版本有歧義時不補缺，允許關閉推斷及指定例外', t => {
  const f = fixture(t);
  f.put('AGENTS.md', '使用 `audit-orders`。');
  const args = ['--plugin', 'demo', '--version', '2.0.0', '--home', join(f.root, 'home'), '--apply'];
  assert.equal(updateRefs(args, f.root).inference, 'not-found');
  skillFixture(f, 'audit-orders', '核對訂單付款明細');
  assert.deepEqual(updateRefs([...args, '--no-auto'], f.root).changes, []);
  skillFixture(f, 'audit-orders', '另一個來源', '', '2.0.0', 'shop2');
  assert.equal(updateRefs(args, f.root).inference, 'ambiguous');
  assert.doesNotMatch(f.get('AGENTS.md'), /demo:/);
  updateRefs([...args, '--expect', 'AGENTS.md=audit-orders'], f.root);
  assert.match(f.get('AGENTS.md'), /demo:audit-orders/);
});

test('檔案禁止第三方插件時，範本職責及派工都不能覆蓋限制', () => {
  const skills = [{ name: 'bdd-result-audit', description: '', instructions: ['交由 checker 子代理處理'] }];
  for (const policy of ['禁止使用第三方插件。', '不得使用任何外掛', 'Do not use third-party plugins.', 'No plugins allowed.']) {
    for (const agent of ['checker', 'readonly-auditor']) {
      assert.equal(inferRefs('.claude/agents/' + agent + '.md', policy, 'bdd-skills', skills).size, 0);
    }
  }
});

test('新版只提供新名稱，舊名稱的禁用規則仍適用', () => {
  const skills = [{ name: 'new-audit', description: '', instructions: ['交由 check 子代理處理'] }];
  const renames = new Map([['old-audit', 'new-audit'], ['legacy-audit', 'new-audit']]);
  for (const forbidden of ['old-audit', 'legacy-audit', 'new-audit']) {
    const refs = inferRefs('.claude/agents/check.md', '禁止使用 ' + forbidden + '。', 'demo', skills, renames);
    assert.equal(refs.size, 0);
  }
});

test('新版仍提供相容舊技能時，推斷遵守改名且重跑不補回舊名', t => {
  const f = fixture(t);
  f.put('AGENTS.md', '執行 `old-audit`');
  skillFixture(f, 'old-audit', '相容舊版');
  skillFixture(f, 'new-audit', '新版檢查');
  const args = ['--plugin', 'demo', '--version', '2.0.0', '--home', join(f.root, 'home'),
    '--rename', 'old-audit=new-audit', '--apply'];
  updateRefs(args, f.root);
  assert.match(f.get('AGENTS.md'), /demo:new-audit/);
  assert.doesNotMatch(f.get('AGENTS.md'), /demo:old-audit/);
  assert.deepEqual(updateRefs(args, f.root).changes, []);
});

test('預覽、更新、補缺及重跑，保留其他插件、BOM 與換行', t => {
  const { put, get, run } = fixture(t);
  const agent = '.claude/agents/check.md';
  const before = '\uFEFF使用 /demo:old 和 other-demo:old\r\n~/.claude/plugins/cache/shop/demo/1.0.0/skills/old/SKILL.md\r\n';
  put(agent, before);
  put('AGENTS.md', '規範\r\n');
  put('CLAUDE.md', 'other-demo:old');
  const args = ['--rename', 'old=new', '--expect', 'AGENTS.md=new'];
  const preview = run(...args);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /check.md/);
  assert.equal(get(agent), before);
  assert.equal(get('AGENTS.md'), '規範\r\n');
  const result = run(...args, '--apply');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(get(agent).startsWith(before.replace('/demo:old', '/demo:new').replace('1.0.0/skills/old', '2.0.0/skills/new')));
  assert.match(get('AGENTS.md'), /demo:new/);
  assert.doesNotMatch(get('AGENTS.md'), /(?<!\r)\n/);
  assert.equal(get('CLAUDE.md'), 'other-demo:old');
  const saved = get('AGENTS.md');
  assert.deepEqual(JSON.parse(run(...args, '--apply').stdout).changes, []);
  assert.equal(get('AGENTS.md'), saved);
});

test('受管子代理重新蓋章，已修改時阻止整批寫入', t => {
  const { put, get, run } = fixture(t);
  const file = '.claude/agents/check.md';
  const draft = '---\nname: check\ndescription: 檢查\ntools: Read\n---\n<!-- agent-roster: template=check template-version=1 sha256= -->\ndemo:old\n';
  put(file, stamp(draft));
  const result = run('--rename', 'old=new', '--apply');
  assert.equal(result.status, 0, result.stderr);
  assert.match(get(file), /demo:new/);
  assert.equal(inspect(get(file)), 'pristine');
  put(file, get(file) + '手動修改');
  put('AGENTS.md', 'demo:new');
  assert.equal(run('--rename', 'new=other', '--apply').status, 2);
  assert.equal(get('AGENTS.md'), 'demo:new');
});

test('拒絕越界、硬連結、循環改名與非法版本，整批不寫入', t => {
  const { root, put, get, run } = fixture(t);
  put('AGENTS.md', 'demo:old');
  put('notes.md', '摘要');
  linkSync(join(root, 'notes.md'), join(root, 'linked.md'));
  for (const args of [['--expect', '../outside.md=new'], ['--file', 'linked.md'],
    ['--rename', 'new=old'], ['--version', '../x']]) {
    assert.equal(run('--apply', '--rename', 'old=new', ...args).status, 2);
    assert.equal(get('AGENTS.md'), 'demo:old');
  }
});
