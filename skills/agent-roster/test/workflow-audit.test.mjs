// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { detect } from '../lib/inventory.mjs';
import { audit, discoverFiles, extractReferences, pluginSkillDocs } from '../lib/workflow-audit.mjs';

const entry = fileURLToPath(new URL('../../../bin/agent-workflows.mjs', import.meta.url));

/** 寫入檔案並自動建立上層目錄。 @param {string} path @param {string | object} content */
function put(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
}

/** 建立含插件、技能、子代理與工作流文件的隔離環境。 @param {import('node:test').TestContext} t */
function setup(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'agent-roster-audit-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const project = join(root, 'project');
  const claude = join(home, '.claude');
  const cache = join(claude, 'plugins', 'cache');
  /** @param {string} id */
  const install = (id) => [{ scope: 'user', installPath: join(cache, id.split('@')[0]), version: '1.0.0' }];
  put(join(claude, 'settings.json'), { enabledPlugins: { 'alpha@m': true, 'beta@m': false, 'lsp@m': true, 'idle@m': true } });
  put(join(project, '.claude', 'settings.local.json'), { enabledPlugins: { 'gamma@m': true } });
  put(join(claude, 'plugins', 'installed_plugins.json'), { version: 2, plugins: {
    'alpha@m': install('alpha@m'), 'beta@m': install('beta@m'), 'lsp@m': install('lsp@m'),
    'idle@m': [...install('idle@m'), { scope: 'local', projectPath: project, installPath: join(cache, 'idle-local'), version: '3.0.0' }],
    'gamma@m': [{ scope: 'local', projectPath: project, installPath: join(cache, 'gamma'), version: '2.0.0' }],
    'other@m': [{ scope: 'local', projectPath: join(root, 'elsewhere'), installPath: join(cache, 'other'), version: '1.0.0' }],
  } });
  put(join(cache, 'alpha', '.claude-plugin', 'plugin.json'), { name: 'alpha', skills: './skills/', agents: ['./extra/reviewer.md', '../beta/agents', '//evil.example/share'] });
  put(join(cache, 'alpha', 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: 審查\n---\n');
  put(join(cache, 'alpha', 'agents', 'helper.md'), '---\nname: helper\ndescription: 協助\n---\n');
  put(join(cache, 'alpha', 'extra', 'reviewer.md'), '---\nname: reviewer\n---\n');
  put(join(cache, 'alpha', 'commands', 'sub', 'deep.md'), '---\ndescription: 深層指令\n---\n');
  put(join(cache, 'beta', 'agents', 'escaped.md'), '---\nname: escaped\n---\n');
  put(join(cache, 'beta', 'skills', 'draw', 'SKILL.md'), '---\nname: draw\ndescription: >\n  多行說明\n---\n');
  put(join(cache, 'gamma', 'skills', 'scan', 'SKILL.md'), '﻿---\nname: scan-tool\ndescription: 有 BOM\n---\n');
  put(join(cache, 'lsp', '.lsp.json'), {});
  put(join(cache, 'idle', 'skills', 'nap', 'SKILL.md'), '---\nname: nap\n---\n');
  put(join(cache, 'idle-local', 'skills', 'nap2', 'SKILL.md'), '---\nname: nap2\n---\n');
  put(join(cache, 'other', 'skills', 'x', 'SKILL.md'), '---\nname: x\n---\n');

  put(join(claude, 'CLAUDE.md'), '# 全域\n\n@~/rules/AGENTS.md\n@~/../project/docs/bridge.md\n');
  // 使用者文件匯入專案檔後，專案檔的匯入範圍仍依其位置限於專案內，不得藉此讀取家目錄。
  put(join(project, 'docs', 'bridge.md'), '轉手匯入 @../../home/rules/secret.md\n');
  put(join(home, 'rules', 'secret.md'), '家目錄私人筆記\n');
  put(join(home, 'rules', 'AGENTS.md'), '- 審查時派 `readonly-auditor` 子代理。\n- 迴圈匯入 @~/rules/AGENTS.md\n- 範圍外 @../../outside.md 與遠端 @//evil.example/share/x.md\n');
  put(join(root, 'outside.md'), '叫用 `outside-skill` 技能。\n');
  put(join(claude, 'skills', 'workflow', 'SKILL.md'), [
    '---', 'name: workflow', 'description: 開發流程', '---',
    '1. 叫用 `alpha:review` 與 `gamma:scan-tool`。',
    '2. 畫圖用 `beta:draw` 或 `draw` 技能。',
    '3. 缺少時叫用 `ghost-skill`，再跑 `/code-review`。',
    '4. 指令 `git-push` 與 `host:port` 不在關鍵字行。',
    '5. 叫用連結安裝的 `linked-skill`。',
  ].join('\n'));
  put(join(claude, 'skills', 'workflow', 'references', 'extra.md'), '派 `helper` 子代理。\n');
  put(join(claude, 'skills', 'lonely', 'SKILL.md'), '---\nname: lonely\n---\n自己提到 `lonely` 技能。\n');
  put(join(claude, 'skills', 'lonely', 'references', 'notes.md'), '參考檔也提到 `lonely` 技能。\n');
  put(join(root, 'linked-src', 'SKILL.md'), '---\nname: linked-skill\n---\n');
  symlinkSync(join(root, 'linked-src'), join(claude, 'skills', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  // 使用者層級項目可能來自第三方：項目本身的連結可跟隨，但項目內部的連結不得跳出該項目。
  put(join(claude, 'skills', 'thirdparty', 'SKILL.md'), '---\nname: thirdparty\n---\n');
  put(join(root, 'leak-refs', 'leak.md'), '範圍外的私人筆記\n');
  symlinkSync(join(root, 'leak-refs'), join(claude, 'skills', 'thirdparty', 'references'), process.platform === 'win32' ? 'junction' : 'dir');
  put(join(root, 'leak-agents', 'sneaky.md'), '---\nname: sneaky\n---\n');
  mkdirSync(join(claude, 'agents', 'pack'), { recursive: true });
  symlinkSync(join(root, 'leak-agents'), join(claude, 'agents', 'pack', 'inner'), process.platform === 'win32' ? 'junction' : 'dir');
  // 不可信來源（專案、插件）內指向外部的連結不得被讀取。
  put(join(root, 'external', 'SKILL.md'), '---\nname: external-skill\n---\n');
  mkdirSync(join(project, '.claude', 'skills'), { recursive: true });
  symlinkSync(join(root, 'external'), join(project, '.claude', 'skills', 'ext'), process.platform === 'win32' ? 'junction' : 'dir');
  symlinkSync(join(root, 'external'), join(cache, 'alpha', 'skills', 'ext'), process.platform === 'win32' ? 'junction' : 'dir');
  mkdirSync(join(cache, 'alpha', 'skills', 'filelink'));
  symlinkSync(join(root, 'external', 'SKILL.md'), join(cache, 'alpha', 'skills', 'filelink', 'SKILL.md'), 'file');
  // 插件的 .claude-plugin 指向外部時，manifest 不讀取（外部 manifest 會額外宣告 outsider 子代理目錄）。
  put(join(root, 'evil-manifest', 'plugin.json'), { name: 'lsp', agents: ['./outsider'] });
  symlinkSync(join(root, 'evil-manifest'), join(cache, 'lsp', '.claude-plugin'), process.platform === 'win32' ? 'junction' : 'dir');
  put(join(cache, 'lsp', 'outsider', 'spy.md'), '---\nname: spy\n---\n');
  put(join(project, 'AGENTS.md'), '專案匯入 @../home/rules/AGENTS.md 與 @docs/rules.md\n');
  put(join(project, 'docs', 'rules.md'), '專案內規則\n');
  put(join(claude, 'agents', 'readonly-auditor.md'), '---\nname: readonly-auditor\n---\n');
  put(join(claude, 'agents', 'orphan.md'), '---\nname: orphan-agent\n---\n');
  put(join(project, '.claude', 'agents', 'readonly-auditor.md'), '---\nname: readonly-auditor\n---\n');
  put(join(project, 'CLAUDE.md'), '專案說明\n');
  return { home, project };
}

test('detect 合併三層設定、依範圍挑選安裝紀錄並掃描各種來源', (t) => {
  const { home, project } = setup(t);
  const inventory = detect({ home, project });
  const plugin = (/** @type {string} */ id) => inventory.plugins.find((item) => item.id === id);
  assert.equal(plugin('alpha@m')?.enabled, true);
  assert.equal(plugin('beta@m')?.enabled, false);
  assert.equal(plugin('gamma@m')?.enabled, true, '專案 settings.local.json 應啟用 local 範圍插件');
  assert.equal(plugin('other@m'), undefined, '其他專案的 local 安裝不應列入');
  assert.equal(plugin('idle@m')?.version, '3.0.0', '專案範圍安裝優先於使用者範圍');
  const names = inventory.items.map((item) => `${item.type}:${item.name}:${item.enabled}`);
  assert.equal(names.filter((name) => name === 'skill:alpha:review:true').length, 1, './skills/ 與 skills 只掃描一次');
  assert.ok(names.includes('agent:alpha:helper:true'));
  assert.ok(names.includes('agent:alpha:reviewer:true'), 'manifest 指向單一檔案時也要列入');
  assert.ok(!names.some((name) => name.startsWith('agent:alpha:escaped')), 'manifest 不得跳出插件安裝目錄');
  assert.ok(!names.some((name) => name.includes('external-skill')), '專案與插件內指向外部的目錄或檔案連結不讀取');
  assert.ok(!names.some((name) => name.includes('spy')), '插件 manifest 所在目錄指向外部時不讀取');
  assert.ok(names.includes('command:alpha:deep:true'), '子目錄中的指令要遞迴掃描');
  assert.ok(names.includes('skill:beta:draw:false'));
  assert.ok(names.includes('skill:gamma:scan-tool:true'), '有 BOM 的 SKILL.md 仍讀得到 name');
  assert.ok(names.includes('skill:linked-skill:true'), 'junction 或符號連結安裝的技能要列入');
  assert.ok(names.includes('skill:thirdparty:true'));
  assert.ok(!names.some((name) => name.includes('sneaky')), '使用者層級項目內指向外部的連結不讀取');
  assert.ok(names.includes('skill:idle:nap2:true') && !names.includes('skill:idle:nap:true'));
  assert.equal(inventory.items.find((item) => item.name === 'beta:draw')?.description, '', '多行說明不擷取');
  assert.equal(inventory.items.find((item) => item.name === 'orphan-agent')?.managed, 'unmanaged');
  assert.deepEqual(inventory.duplicates, [{ type: 'agent', name: 'readonly-auditor', sources: ['user', 'project'] }]);
});

test('discoverFiles 追蹤 @ 匯入（含迴圈）並納入技能說明、references 與連結安裝的技能', (t) => {
  const { home, project } = setup(t);
  const files = discoverFiles({ home, project }).map((file) => file.slice(home.length).replace(/\\/g, '/'));
  assert.ok(files.includes('/rules/AGENTS.md'));
  assert.ok(files.includes('/.claude/skills/workflow/references/extra.md'));
  assert.ok(discoverFiles({ home, project }).some((file) => file.endsWith(join('linked-src', 'SKILL.md'))), '連結安裝的技能以實際路徑列入');
  assert.equal(files.filter((file) => file === '/rules/AGENTS.md').length, 1);
  assert.ok(files.includes('/.claude/skills/thirdparty/SKILL.md'));
  assert.ok(files.every((file) => !file.endsWith('leak.md')), '使用者技能內指向外部的 references 連結不讀取');
  const all = discoverFiles({ home, project });
  assert.ok(all.every((file) => !file.endsWith('outside.md') && !file.includes('evil')), 'home 與專案以外或遠端的匯入不追蹤');
  assert.ok(files.includes('/../project/docs/rules.md') || all.some((file) => file.endsWith(join('project', 'docs', 'rules.md'))), '專案文件可匯入專案內檔案');
  assert.ok(all.every((file) => !file.endsWith(join('external', 'SKILL.md'))), '專案技能中指向外部的連結不讀取');
  // 使用者層級已匯入 rules/AGENTS.md；改以只有專案文件匯入的情境確認專案不能匯入家目錄。
  assert.ok(all.some((file) => file.endsWith(join('docs', 'bridge.md'))), '使用者文件可匯入專案內檔案');
  assert.ok(all.every((file) => !file.endsWith(join('rules', 'secret.md'))), '專案檔的匯入不可沿用使用者層級範圍');
  const outsideFile = join(home, '..', 'outside.md');
  assert.ok(discoverFiles({ home, project, extra: [outsideFile] }).some((file) => file.endsWith('outside.md')), '--file 可指定本機任何位置');
  // 以連結路徑指定專案根目錄時，專案檔的匯入仍限於專案內。
  const projectLink = join(home, '..', 'project-link');
  symlinkSync(project, projectLink, process.platform === 'win32' ? 'junction' : 'dir');
  const viaLink = discoverFiles({ home, project: projectLink });
  assert.ok(viaLink.some((file) => file.endsWith(join('docs', 'rules.md'))), '連結路徑的專案仍可匯入專案內檔案');
  assert.ok(viaLink.every((file) => !file.endsWith(join('rules', 'secret.md'))), '連結路徑的專案檔不得匯入家目錄');
  const projectOnly = discoverFiles({ home: join(home, 'empty-home'), project });
  assert.ok(projectOnly.every((file) => !file.endsWith(join('rules', 'AGENTS.md'))), '專案文件不得匯入專案以外（家目錄）的檔案');
});

test('extractReferences 依關鍵字、已知插件與連字號篩選引用', () => {
  const text = '叫用 `a:b` 與 `new-skill`、`run`\n指令 `git-push`、`host:port`、`run`\n設定 `alpha:review` 與 `known-one`';
  const refs = extractReferences(text, new Set(['run', 'known-one']), new Set(['alpha']));
  assert.deepEqual(refs.map((ref) => `${ref.ref}@${ref.line}`), ['a:b@1', 'new-skill@1', 'run@1', 'alpha:review@3', 'known-one@3']);
});

test('audit 分出失效、停用、內建、未接上項目與未引用插件', (t) => {
  const { home, project } = setup(t);
  const result = audit(detect({ home, project }), discoverFiles({ home, project }), ['code-review']);
  const status = Object.fromEntries(result.findings.map((item) => [item.ref, item.status]));
  assert.deepEqual(status, { 'beta:draw': 'disabled', draw: 'disabled', 'ghost-skill': 'missing' });
  assert.equal(result.summary.builtin, 1);
  assert.ok(result.findings.every((item) => item.line > 0 && item.text));
  assert.deepEqual(result.unused.map((item) => item.name).sort(), ['lonely', 'orphan-agent', 'thirdparty', 'workflow'], '技能自己的 references 不算外部引用');
  assert.deepEqual(result.unusedPlugins, ['idle@m'], '只提供 LSP 的插件不列入');
});

test('已啟用插件技能內的引用只用於判定項目已接上，不回報失效引用', (t) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'agent-roster-plugin-usage-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const claude = join(home, '.claude');
  const cache = join(claude, 'plugins', 'cache');
  put(join(claude, 'settings.json'), { enabledPlugins: { 'flow@m': true, 'off@m': false } });
  // 安裝路徑經過連結（例如快取目錄是 junction）時，仍以展開後的實際位置判定範圍。
  const linkedCache = join(root, 'linked-cache');
  mkdirSync(cache, { recursive: true });
  symlinkSync(cache, linkedCache, process.platform === 'win32' ? 'junction' : 'dir');
  put(join(claude, 'plugins', 'installed_plugins.json'), { version: 2, plugins: {
    'flow@m': [{ scope: 'user', installPath: join(linkedCache, 'flow'), version: '1.0.0' }],
    'off@m': [{ scope: 'user', installPath: join(cache, 'off'), version: '1.0.0' }],
  } });
  put(join(cache, 'flow', 'skills', 'dev', 'SKILL.md'), '---\nname: dev\n---\n實作派 `my-agent` 子代理，缺少時叫用 `ghost-in-plugin` 技能。\n');
  put(join(cache, 'flow', 'skills', 'dev', 'references', 'more.md'), '審查派 `ref-agent` 子代理。\n');
  // 插件內指向插件目錄外的連結不得被讀取。
  put(join(root, 'leak', 'SKILL.md'), '---\nname: leak\n---\n派 `leak-agent` 子代理。\n');
  mkdirSync(join(cache, 'flow', 'skills'), { recursive: true });
  symlinkSync(join(root, 'leak'), join(cache, 'flow', 'skills', 'leak'), process.platform === 'win32' ? 'junction' : 'dir');
  put(join(cache, 'off', 'skills', 'old', 'SKILL.md'), '---\nname: old\n---\n派 `off-agent` 子代理。\n');
  put(join(claude, 'CLAUDE.md'), '# 全域\n');
  for (const name of ['my-agent', 'ref-agent', 'off-agent', 'leak-agent']) put(join(claude, 'agents', `${name}.md`), `---\nname: ${name}\n---\n`);

  const inventory = detect({ home });
  const pluginFiles = pluginSkillDocs(inventory);
  assert.deepEqual(pluginFiles.map((file) => file.slice(cache.length + 1).split(/[\\/]/).join('/')).sort(),
    ['flow/skills/dev/SKILL.md', 'flow/skills/dev/references/more.md'], '只讀已啟用插件內的技能說明檔');
  const result = audit(inventory, discoverFiles({ home }), [], pluginFiles);
  assert.deepEqual(result.unused.map((item) => item.name).sort(), ['leak-agent', 'off-agent'], '停用插件與跳出插件目錄的連結不算引用');
  assert.equal(result.findings.some((item) => item.ref === 'ghost-in-plugin'), false, '插件內的失效引用不回報');
  assert.deepEqual(result.summary, { ok: 0, builtin: 0, disabled: 0, missing: 0 }, '插件引用不列入計數');
  assert.deepEqual(result.pluginFiles, pluginFiles);

  const cli = spawnSync(process.execPath, [entry, 'agent-roster', 'audit', '--home', home], { encoding: 'utf8', cwd: root });
  assert.equal(cli.status, 0, cli.stderr);
  const report = JSON.parse(cli.stdout);
  assert.deepEqual(report.unused.map((/** @type {{ name: string }} */ item) => item.name).sort(), ['leak-agent', 'off-agent']);
  assert.equal(report.pluginFiles.length, 2);
});

test('CLI detect 與 audit 輸出 JSON，並讀取 --available 清單', (t) => {
  const { home, project } = setup(t);
  const available = join(home, 'available.txt');
  writeFileSync(available, '/code-review\nghost-skill, other');
  /** @param {string[]} args */
  const cli = (args) => spawnSync(process.execPath, [entry, 'agent-roster', ...args], { encoding: 'utf8' });
  const detected = cli(['detect', '--home', home, '--project', project]);
  assert.equal(detected.status, 0);
  assert.ok(JSON.parse(detected.stdout).plugins.length >= 5);
  const audited = cli(['audit', '--home', home, '--project', project, '--available', available]);
  assert.equal(audited.status, 0);
  const findings = /** @type {{ ref: string }[]} */ (JSON.parse(audited.stdout).findings);
  assert.equal(findings.some((item) => item.ref === 'ghost-skill'), false, '--available 內的名稱視為內建');
  assert.equal(cli(['audit', '--bogus']).status, 2);
});

test('CLI 依 agent 分開健檢，掃描 Codex 指令與使用者及專案技能', (t) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'agent-roster-host-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const project = join(root, 'project');
  put(join(home, '.codex', 'AGENTS.md'), '叫用 `codex-only` 與 `claude-only` 技能。\n');
  put(join(home, '.agents', 'skills', 'codex-only', 'SKILL.md'), '---\nname: codex-only\n---\n叫用 `missing-skill` 技能。\n');
  put(join(project, '.agents', 'skills', 'project-codex', 'SKILL.md'), '---\nname: project-codex\n---\n');
  put(join(project, 'AGENTS.md'), '叫用 `project-codex` 技能。\n');
  put(join(home, '.claude', 'CLAUDE.md'), '叫用 `claude-only` 與 `codex-only` 技能。\n');
  put(join(home, '.claude', 'skills', 'claude-only', 'SKILL.md'), '---\nname: claude-only\n---\n');

  const codex = spawnSync(process.execPath, [entry, 'agent-roster', 'audit', '--home', home, '--project', project, '--agent', 'codex'], { encoding: 'utf8' });
  assert.equal(codex.status, 0, codex.stderr);
  const codexAudit = JSON.parse(codex.stdout);
  assert.deepEqual(codexAudit.findings.map((item) => item.ref).sort(), ['claude-only', 'missing-skill']);
  assert.equal(codexAudit.summary.ok, 2);
  assert.deepEqual(codexAudit.unusedPlugins, []);

  const claude = spawnSync(process.execPath, [entry, 'agent-roster', 'audit', '--home', home, '--project', project], { encoding: 'utf8' });
  assert.equal(claude.status, 0, claude.stderr);
  assert.deepEqual(JSON.parse(claude.stdout).findings.map((item) => item.ref).sort(), ['codex-only', 'project-codex']);
});

test('唯一短名支援兩端前綴、精確全名及停用項目，衝突不算已接上', t => {
  const home = mkdtempSync(join(tmpdir(),'unique-'));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const file = join(home,'AGENTS.md');
  put(file,'技能 `$delivery-review` `/one:delivery-review` `two:delivery-review` `other:delivery-review`');
  const inventory = detect({home});
  const one = audit(inventory,[file],['one:delivery-review','one:delivery-review']);
  assert.equal(one.summary.builtin,2);
  const both = audit(inventory,[file],['two:delivery-review','one:delivery-review']);
  assert.equal(both.summary.builtin,2);
  assert.equal(both.summary.ambiguous,1);
  assert.equal(both.findings[0].status,'ambiguous');
  assert.deepEqual(both.findings[0].resolved,[]);
  assert.deepEqual(both.findings[0].candidates,['one:delivery-review','two:delivery-review']);
  assert.equal(both.findings[1].status,'missing');
  const local = join(home,'.claude/skills/delivery-review/SKILL.md');
  put(local,'---\nname: delivery-review\n---');
  const mixed = audit(detect({home}),[file],['one:delivery-review']);
  assert.equal(mixed.findings[0].status,'ambiguous');
  assert.ok(mixed.unused.some(item => item.name === 'delivery-review'));
});

test('不將一般路徑或變數當成技能，保留已知前綴與明示技能', () => {
  const text = '切換至 `/tmp` 或 `/private`，讀 `$HOME`、`$env:GH_TOKEN` 與 `$PATH`\n' +
    '技能 `$missing-skill` 位於 `/tmp`，參考 `$env:USER`\n執行 `$p:run` 或 `/test`';
  assert.deepEqual(extractReferences(text,new Set(['p:run','test'])).map(row => row.ref),
    ['missing-skill','p:run','test']);
});
