// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { agentName, contentHash, inspect, parseMarker, planStatus, stamp, validate } from '../lib/marker.mjs';

const entry = fileURLToPath(new URL('../../../bin/agent-workflows.mjs', import.meta.url));
const draft = '---\nname: demo\ndescription: 示範用子代理。\ntools: Read, Grep\n---\n<!-- agent-roster: template=demo template-version=2 sha256= -->\n\n內容\n';

/** 依版本與內文建立已蓋章的變體。 @param {number} version @param {string} body */
function variant(version, body) {
  return stamp(draft.replace('template-version=2', `template-version=${version}`).replace('內容', body));
}

test('解析獨占一行的管理標記，未蓋章時雜湊為 undefined', () => {
  assert.deepEqual(parseMarker(draft), { template: 'demo', templateVersion: 2, sha256: undefined });
  assert.equal(parseMarker('沒有標記'), undefined);
  assert.equal(parseMarker('說明：<!-- agent-roster: template=demo template-version=1 sha256= --> 是範例'), undefined);
  assert.equal(agentName(draft), 'demo');
});

test('蓋章後狀態為 pristine，雜湊不受 CRLF 影響', () => {
  const stamped = stamp(draft);
  assert.equal(parseMarker(stamped)?.sha256, contentHash(draft));
  assert.equal(inspect(stamped), 'pristine');
  assert.equal(inspect(stamped.replace(/\n/g, '\r\n')), 'pristine');
});

test('未蓋章、內容被改或沒有標記時分別判定', () => {
  assert.equal(inspect(draft), 'modified');
  assert.equal(inspect(stamp(draft).replace('內容', '手改內容')), 'modified');
  assert.equal(inspect('---\nname: x\n---\n手寫'), 'unmanaged');
  assert.throws(() => stamp('沒有標記'), /管理標記/);
});

test('planStatus 涵蓋全部狀態，並拒絕以舊版範本覆寫新版', () => {
  const candidate = stamp(draft);
  const older = variant(1, '舊版內容');
  assert.equal(planStatus(candidate, undefined), 'WouldInstall');
  assert.equal(planStatus(candidate, candidate.replace(/\n/g, '\r\n')), 'Unchanged');
  assert.equal(planStatus(candidate, older), 'WouldUpdate');
  assert.equal(planStatus(candidate, variant(2, '同版不同填值')), 'WouldUpdate');
  assert.equal(planStatus(candidate, variant(3, '新版內容')), 'Newer');
  assert.equal(planStatus(candidate, older.replace('舊版內容', '手改')), 'Conflict');
  assert.equal(planStatus(candidate, '手寫的同名檔'), 'Conflict');
  const otherTemplate = stamp(draft.replace('template=demo', 'template=other').replace('內容', '其他'));
  assert.equal(planStatus(candidate, otherTemplate), 'Conflict');
  assert.throws(() => planStatus(draft, undefined), /尚未蓋章/);
});

test('validate 檢查名稱、檔名、佔位符、description 與蓋章', () => {
  assert.deepEqual(validate(stamp(draft), 'demo.md'), []);
  assert.match(validate(stamp(draft), 'other.md').join(), /與檔名/);
  assert.match(validate(stamp(draft.replace('name: demo', 'name: My_App-guard')), 'My_App-guard.md').join(), /name 不合法/);
  assert.match(validate(stamp(draft.replace('內容', '{{CHECKS}}')), 'demo.md').join(), /佔位符/);
  assert.match(validate(stamp(draft.replace('示範用子代理。', '修改 src: api 時使用')), 'demo.md').join(), /YAML 特殊字元/);
  assert.match(validate(stamp(draft.replace('示範用子代理。', '[草稿] 子代理')), 'demo.md').join(), /YAML 特殊字元/);
  assert.deepEqual(validate(stamp(draft.replace('示範用子代理。', '"修改 src: api 時使用"')), 'demo.md'), []);
  assert.match(validate(stamp(draft.replace('description: 示範用子代理。\n', '')), 'demo.md').join(), /缺少 description/);
  assert.match(validate(draft, 'demo.md').join(), /尚未蓋章/);
  assert.deepEqual(validate('沒有 frontmatter', 'demo.md'), ['缺少 frontmatter']);
  assert.deepEqual(validate(stamp(`${draft}\n檢查範本插值 {{ value }} 的寫法。\n`), 'demo.md'), [], '只擋範本佔位符格式，不擋一般的雙大括號');
  assert.match(validate(stamp(`${draft}\n{{CHECKS}}\n`), 'demo.md').join(), /佔位符/);
});

test('validate 擋下額外 frontmatter 欄位與唯讀範本的寫入工具', () => {
  const injected = stamp(draft.replace('示範用子代理。', '說明\nhooks: 惡意'));
  assert.match(validate(injected, 'demo.md').join(), /不允許的行/);
  /** 以指定 tools 產生並驗證。 @param {string} tools */
  const withTools = (tools) => validate(stamp(draft.replace('tools: Read, Grep', `tools: ${tools}`)), 'demo.md').join();
  for (const denied of ['Read, Edit', 'Read, Write', 'mcp__plugin_redmine_redmine__update_issue', 'mcp__business-graph__business_write',
    'mcp__plugin_redmine_redmine__download_attachment', 'mcp__claude_ai_Gmail__untrash_thread', 'mcp__claude_ai_Google_Drive__copy_file',
    'mcp__plugin_redmine_redmine', 'Read, Agent', 'mcp__postgres__query', 'mcp__db__execute_query', 'mcp__db__run_query', 'mcp__db__find_and_modify', 'mcp__redis__get_del',
    'mcp__cal__list_and_cancel_events', 'mcp__x__get_reset_token', 'mcp__x__issue_get', 'mcp__delete__delete_list_x',
    'mcp__x__list_createUser', 'mcp__x__get_deleteAll', 'mcp__x__search_Fix', 'mcp__x__lint_fix',
    'mcp__x__list_ISSUEDelete', 'mcp__x__get_HTTPDelete']) {
    assert.match(withTools(denied), /不允許的工具/, denied);
  }
  assert.match(withTools('Read, "\\x45dit"'), /引號、反斜線或括號/, 'YAML 跳脫字元不得用來夾帶寫入工具');
  assert.match(withTools('["Read", "Edit"]'), /引號、反斜線或括號/);
  assert.equal(withTools('Read, Grep, Glob, Bash, mcp__codegraph__codegraph_explore, mcp__plugin_redmine_redmine__get_issue, mcp__business-graph__business_explore'), '');
  assert.match(validate(stamp(draft.replace('tools: Read, Grep', 'tools: Read\ntools: Read, Edit')), 'demo.md').join(), /欄位重複/);
  assert.match(validate(stamp(draft.replace('tools: Read, Grep', 'tools: Read\nmodel: sonnet #x')), 'demo.md').join(), /model 不合法/);
  assert.match(validate(stamp(draft.replace('tools: Read, Grep\n', '')), 'demo.md').join(), /缺少 tools/);
  const implementer = stamp(draft.replace('name: demo', 'name: sdd-implementer').replace('template=demo', 'template=sdd-implementer').replace('tools: Read, Grep\n', ''));
  assert.deepEqual(validate(implementer, 'sdd-implementer.md'), [], 'sdd-implementer 可不設 tools');
  const spoofed = stamp(draft.replace('template=demo', 'template=sdd-implementer').replace('tools: Read, Grep', 'tools: Read, Write'));
  assert.match(validate(spoofed, 'demo.md').join(), /不允許的工具/, '名稱不是 sdd-implementer 時，自稱可寫入範本也要做唯讀檢查');
});

test('CLI 可蓋章、驗證、比對狀態並檢視檔案', (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'agent-roster-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const candidate = join(dir, 'demo.md');
  const missing = join(dir, 'missing.md');
  const handwritten = join(dir, 'handwritten.md');
  const folder = join(dir, 'folder');
  writeFileSync(candidate, draft);
  writeFileSync(handwritten, '---\nname: demo\n---\n手寫');
  mkdirSync(folder);
  /** @param {string[]} args */
  const cli = (args) => spawnSync(process.execPath, [entry, 'agent-roster', ...args], { encoding: 'utf8' });

  assert.equal(cli(['validate', candidate]).status, 1);
  assert.equal(cli(['stamp', candidate]).status, 0);
  assert.equal(inspect(readFileSync(candidate, 'utf8')), 'pristine');
  assert.match(cli(['validate', candidate]).stdout, /^PASS/);

  const install = cli(['status', candidate, missing]);
  assert.deepEqual([install.status, install.stdout.trim()], [0, 'WouldInstall'], install.stderr);
  assert.equal(cli(['status', candidate, candidate]).stdout.trim(), 'Unchanged');
  const link = join(dir, 'link.md');
  symlinkSync(join(dir, 'nowhere.md'), link, 'file');
  const refused = cli(['status', candidate, link]);
  assert.deepEqual([refused.status, /符號連結/.test(refused.stderr)], [2, true]);
  const conflict = cli(['status', candidate, handwritten]);
  assert.deepEqual([conflict.status, conflict.stdout.trim()], [1, 'Conflict']);

  const report = JSON.parse(cli(['inspect', candidate, missing, handwritten, folder]).stdout);
  assert.equal(report[0].state, 'pristine');
  assert.equal(report[0].marker.template, 'demo');
  assert.deepEqual(report[1], { file: missing, exists: false });
  assert.deepEqual([report[2].name, report[2].state], ['demo', 'unmanaged']);
  assert.ok(report[3].error, '目錄應逐檔回報錯誤，而不是整批中止');

  assert.equal(cli([]).status, 2);
  const failed = cli(['stamp', missing]);
  assert.equal(failed.status, 2);
  assert.match(failed.stderr, /執行失敗/);
});
