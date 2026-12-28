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

test('不帶 expect，按新版派工、任務說明及技能簡稱自動補缺，忽略舊版與無關文件', t => {
  const f = fixture(t);
  const { root, put, get, run } = f;
  skillFixture(f, 'audit-orders', '核對訂單付款明細與退款紀錄', '交由 `order-reviewer` 子代理複審。');
  skillFixture(f, 'old-audit', '核對訂單付款明細', '', '1.0.0');
  skillFixture(f, 'image-check', '檢查圖片格式與尺寸');
  mkdirSync(join(root, 'prompts/nested'), { recursive: true });
  put('.claude/agents/order-reviewer.md', '負責最後複審。');
  put('prompts/nested/pay.md', '每次發版前核對訂單付款明細。');
  put('AGENTS.md', '執行 `image-check`。');
  put('CLAUDE.md', '檢查結果後交由人工審查。');
  put('prompts/skip.md', '禁止使用 `image-check`。\n```\n核對訂單付款明細\n```');
  const preview = run();
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).changes.length, 3);
  assert.doesNotMatch(get('AGENTS.md'), /demo:/);
  assert.equal(run('--apply').status, 0);
  assert.match(get('.claude/agents/order-reviewer.md'), /demo:audit-orders/);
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
