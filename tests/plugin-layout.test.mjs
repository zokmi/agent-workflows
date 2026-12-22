// @ts-check
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../', import.meta.url);

test('兩端共用的審查技能入口與相對文件可從插件內解析', async () => {
  for (const name of ['custom-skills', 'workflow-config', 'delivery-review', 'sql-migration-review', 'session-handoff', 'development-workflow']) {
    const entry = new URL(`skills/${name}/SKILL.md`, root);
    const text = (await readFile(entry, 'utf8')).replaceAll('\r\n', '\n');
    assert.ok(text.startsWith(`---\nname: ${name}\ndescription: `));
    for (const [, link] of text.matchAll(/\]\(([^)]+\.md)\)/g)) {
      const target = new URL(link, entry);
      assert.ok(target.href.startsWith(new URL('skills/', root).href));
      assert.ok((await stat(target)).isFile());
    }
  }
});

test('兩端直接安裝的共用規範與倉庫來源同步', async () => {
  const [source, bundled] = await Promise.all(['AGENTS.md', 'skills/workflow-config/references/AGENTS.md']
    .map(async path => (await readFile(new URL(path, root), 'utf8')).replaceAll('\r\n', '\n')));
  assert.equal(bundled, source, '更新 AGENTS.md 時請同步 workflow-config 的規範副本');
});

test('Claude marketplace 的註冊項目指向同版插件 manifest', async () => {
  /** @type {{ plugins: { name: string, source: string }[] }} */
  const marketplace = JSON.parse(await readFile(new URL('.claude-plugin/marketplace.json', root), 'utf8'));
  assert.deepEqual(marketplace.plugins.map(({ name, source }) => ({ name, source })), [
    { name: 'agent-workflows', source: './' },
    { name: 'coding-style-hooks', source: './plugins/coding-style-hooks' },
    { name: 'worktree-env-hooks', source: './plugins/worktree-env-hooks' },
    { name: 'review-gate-hooks', source: './plugins/review-gate-hooks' },
  ]);
  const release = JSON.parse(await readFile(new URL('plugin.json', root), 'utf8'));
  for (const { name, source } of marketplace.plugins) {
    const pluginRoot = new URL(source.endsWith('/') ? source : source + '/', root);
    const manifest = JSON.parse(await readFile(new URL('.claude-plugin/plugin.json', pluginRoot), 'utf8'));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, release.version);
  }
});

test('Codex marketplace 從根目錄註冊 agent-workflows 的 skills', async () => {
  /** @type {{ plugins: { name: string, source: { source: string, path: string } }[] }} */
  const marketplace = JSON.parse(await readFile(new URL('.agents/plugins/marketplace.json', root), 'utf8'));
  assert.deepEqual(marketplace.plugins.map(({ name, source }) => ({ name, source })), [
    { name: 'agent-workflows', source: { source: 'local', path: './' } },
  ]);
  const pluginRoot = new URL(marketplace.plugins[0].source.path, root);
  const manifest = JSON.parse(await readFile(new URL('.codex-plugin/plugin.json', pluginRoot), 'utf8'));
  const release = JSON.parse(await readFile(new URL('plugin.json', root), 'utf8'));
  assert.equal(manifest.name, 'agent-workflows');
  assert.equal(manifest.version, release.version);
  assert.equal(manifest.skills, './skills/');
  assert.ok((await stat(new URL(manifest.skills, pluginRoot))).isDirectory());
});

test('開發流程可追溯到 Git 整合、推送、環境核對與交接步驟', async () => {
  const workflow = new URL('skills/development-workflow/', root);
  const entry = await readFile(new URL('SKILL.md', workflow), 'utf8');
  for (const [file, checks] of [
    ['codegraph.md', ['.codegraph/', 'graphify-out/graph.json', 'graphify query', 'graphify path', 'rg']],
    ['windows.md', ['PowerShell', 'Git Bash', 'MSYS2_ARG_CONV_EXCL', 'UTF-8', 'junction', 'loopback']],
    ['git-integration.md', ['merge-base', 'revert', 'hotfix']],
    ['git-push.md', ['refspec', '帳號', '授權']],
    ['environment-preflight.md', ['PID', '資料庫', '回顯', '401']],
  ]) {
    assert.ok(entry.includes('references/' + file));
    const text = await readFile(new URL('references/' + file, workflow), 'utf8');
    for (const check of checks) assert.ok(text.includes(check), check);
  }
  assert.ok(entry.includes('../session-handoff/SKILL.md'));
});

test('Claude Code 與 Codex 都能從技能入口及 Windows 指引找到同包疑難排解', async () => {
  const workflow = new URL('skills/development-workflow/', root);
  const guide = new URL('references/windows-troubleshooting.md', workflow);
  for (const name of ['SKILL.md', 'references/windows.md']) {
    const source = new URL(name, workflow);
    const text = await readFile(source, 'utf8');
    const links = [...text.matchAll(/\]\(([^)]+\.md)\)/g)];
    assert.ok(links.some(([, link]) => new URL(link, source).href === guide.href), name);
  }
  const text = await readFile(guide, 'utf8');
  for (const [, link] of text.matchAll(/\]\(([^)]+\.md)\)/g)) {
    const target = new URL(link, guide);
    assert.ok(target.href.startsWith(new URL('skills/', root).href), link);
    assert.ok((await stat(target)).isFile(), link);
  }
  const sections = text.split(/^## /m).filter(part => /^\d+\. /.test(part));
  const checks = ['Get-Command', 'MSYS2_ARG_CONV_EXCL', 'UTF-8', 'Filename too long', 'junction', 'EADDRINUSE', 'dotnet format'];
  assert.equal(sections.length, checks.length);
  for (const [index, symptom] of checks.entries()) {
    assert.ok(sections[index].includes(symptom), symptom);
    assert.match(sections[index], /^\*\*複驗\*\*/m, symptom);
  }
});

test('Claude 只匯入共用政策，開發流程委派審查與收尾細節給同包入口', async () => {
  const [claude, workflow, review, lifecycle] = await Promise.all(['CLAUDE.md',
    'skills/development-workflow/SKILL.md','skills/delivery-review/SKILL.md',
    'skills/development-workflow/references/lifecycle.md'].map(path => readFile(new URL(path, root), 'utf8')));
  assert.equal(claude.trim(), '@AGENTS.md');
  assert.ok(workflow.includes('../delivery-review/SKILL.md'));
  assert.ok(workflow.includes('references/lifecycle.md'));
  assert.doesNotMatch(workflow, /## 審查能力的替代/);
  for (const rule of ['coding-style check', '等效', '獨立', '待審', '首次提交']) assert.ok(review.includes(rule), rule);
  assert.ok(lifecycle.includes('worktree.md'));
  assert.ok(lifecycle.includes('ci-watch.mjs'));
});

test('開發流程在 DTO 欄位變更時也指向權限檢查指南', async () => {
  const flow = await readFile(new URL('skills/development-workflow/SKILL.md', root), 'utf8');
  assert.match(flow, /DTO 欄位[^。\n]*\]\(references\/access-control\.md\)/);
});

test('資安指南明定匿名端點必須按 IP 限流並連結逐端點檢查', async () => {
  const guide = await readFile(new URL('skills/development-workflow/references/security.md', root), 'utf8');
  assert.match(guide, /匿名端點必須依 IP 分區限流/);
  assert.match(guide, /\]\(access-control\.md\)/);
});
