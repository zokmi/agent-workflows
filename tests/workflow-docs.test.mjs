import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

/** 讀取工作樹文件，包含尚未提交的參考文件。 */
function read(path) {
  return readFileSync(resolve(root, path), 'utf8');
}

test('風險分級保留全級測試先行與審查，進階技能按需使用', () => {
  const flow = read('skills/development-workflow/SKILL.md');
  for (const level of ['小型', '一般', '高風險']) {
    const row = flow.split('\n').find(line => line.startsWith('| ' + level + ' |'));
    assert.equal(row?.split('|').filter(cell => cell.trim()).length, 4, level);
  }
  assert.match(flow, /無法判定.*較高一級/);
  assert.match(flow, /所有等級.*必審/);
  const triggers = flow.split('\n').find(line => line.startsWith('| 高風險 |')).split('|')[2].trim().split('、');
  for (const trigger of ['資安修正', '身分驗證', '機密處理', '權限', '金流', '個資', 'SQL', '跨 API 契約']) {
    assert.ok(triggers.includes(trigger), trigger);
  }
  assert.match(flow, /純重構.*不改邏輯與行為.*前後.*測試/);
  assert.match(flow, /涉及權限或物件歸屬.*\]\(references\/access-control\.md\)/);
  assert.match(flow, /有邏輯.*先寫.*執行.*失敗.*再實作.*重跑/);
  assert.match(flow, /首次即通過.*環境/);
  assert.doesNotMatch(flow, /叫用 .superpowers:(test-driven-development|brainstorming)/);
});

test('等價核對只沿用可證明的審查證據，無法證明就重審', () => {
  const review = read('skills/delivery-review/references/equivalence.md');
  for (const term of ['完整提交', '部分提交', '目標分支', 'merge base', '符號連結',
    '子模組', '唯讀', '授權', '報告雜湊', '重審', '--verify']) assert.ok(review.includes(term), term);
  assert.ok(review.includes('無法證明等價就重審，無法界定影響時全部重審'));
  assert.ok(review.includes('新提交的父節點為原 HEAD、提交樹與已審交付樹一致'));
  const entry = read('skills/delivery-review/SKILL.md');
  assert.ok(entry.includes('references/equivalence.md'));
  assert.match(entry, /無寫入授權.*對話.*無法重建.*重審/);
});

test('五類必審依分支和風險決定，實測格式連到對應文件', () => {
  const entry = read('skills/delivery-review/SKILL.md');
  for (const [trigger, reviews] of [
    ['所有開發變更', ['code-review']],
    ['資安變更、hotfix', ['security-review']],
    ['新功能分支', ['security-review', 'iso27001-secure-code-review']],
    ['BDD 情境增刪改、改名、整併或影響規則與歸屬的模組文件', ['bdd-skills:bdd-scenario-audit']],
    ['部署、migration、repair SQL 或產生這些腳本的變更', ['sql-migration-review']],
  ]) {
    const row = entry.split('\n').find(line => line.startsWith('| ' + trigger + ' |'));
    for (const review of reviews) assert.ok(row?.split('|')[2].includes(review), trigger + ' ' + review);
  }
  for (const name of ['review-capabilities', 'comparison', 'health-reports', 'hook-verification']) {
    assert.ok(entry.includes('../agent-roster/references/' + name + '.md'), name);
  }
  assert.match(read('skills/agent-roster/SKILL.md'), /在目標專案目錄.*絕對路徑.*--project/);
  const roster = 'skills/agent-roster';
  const references = readdirSync(resolve(root, roster, 'references'))
    .filter(file => file.endsWith('.md')).map(file => join(roster, 'references', file));
  for (const file of ['skills/delivery-review/SKILL.md', roster + '/SKILL.md', ...references]) {
    assert.doesNotMatch(read(file), /node bin\/(candidate|agent-roster)\.mjs/, file);
  }
});

test('技能入口直接導向拆分文件，README 與技能內的相對連結及章節可解析', () => {
  for (const name of ['agent-roster', 'custom-skills']) {
    const dir = 'skills/' + name;
    const entry = read(dir + '/SKILL.md');
    for (const file of readdirSync(resolve(root, dir, 'references')).filter(f => f.endsWith('.md'))) {
      assert.ok(entry.includes('](references/' + file + ')'), file);
    }
  }
  const files = ['skills', 'docs'].flatMap(dir => readdirSync(join(root, dir), { recursive: true })
    .filter(f => f.endsWith('.md')).map(f => join(dir, f)));
  for (const file of ['README.md', 'AGENTS.md', ...files]) {
    const body = read(file).replace(/^```[^]*?^```/gm, '');
    for (const [, link] of body.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^\w+:/.test(link)) continue;
      const [path, fragment] = link.split('#').map(decodeURIComponent);
      const target = path ? resolve(root, dirname(file), path) : file;
      assert.ok(existsSync(resolve(root, target)), file + ' → ' + link);
      if (fragment) {
        const headings = [...read(target).matchAll(/^#+\s+(.+)$/gm)].map(([, title]) =>
          title.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replaceAll(' ', '-'));
        assert.ok(headings.includes(fragment), file + ' → ' + link);
      }
    }
  }
});
