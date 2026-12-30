import { createTempDirectory } from './helpers/temp-directory.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = join(root, 'bin', 'agent-workflows.mjs');
const routes = {
  'agent-roster': 'agent-roster/bin/agent-roster',
  'coding-style': 'coding-style/bin/coding-style',
  'custom-skills': 'custom-skills/bin/custom-skills',
  'workflow-config': 'workflow-config/bin/workflow-config',
  'delivery-review': 'delivery-review/bin/candidate',
  'session-handoff': 'session-handoff/bin/handoff',
  'ci-watch': 'development-workflow/bin/ci-watch',
  'cleanup-check': 'development-workflow/bin/cleanup-check',
  'release-check': 'development-workflow/bin/release-check',
  worktree: 'development-workflow/bin/worktree',
};

/** 以獨立程序擷取原始輸出與結束碼。 */
function run(args, options = {}) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, args, {
    encoding: 'utf8', timeout: 15000, ...options,
  });
  assert.ifError(error);
  return { status, stdout, stderr };
}

test('預設說明列出所有工具，版本獨立於插件', () => {
  const help = run([cli]);
  assert.equal(help.status, 0, help.stderr);
  assert.deepEqual(run([cli, '--help']), help);
  for (const name of [...Object.keys(routes), 'collect-packages']) assert.ok(help.stdout.includes(name));
  assert.deepEqual(run([cli, '--version']), { status: 0, stdout: '2.0.0\n', stderr: '' });
});

test('拒絕路徑及繼承屬性', () => {
  for (const name of ['../scripts/install.mjs', 'constructor', '__proto__']) {
    const result = run([cli, name]);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /--help/);
  }
});

test('從其他目錄呼叫所有 Node 工具，保留參數、JSON 及錯誤輸出', t => {
  const cwd = createTempDirectory(t, 'CLI 測試 ');
  writeFileSync(join(cwd, '中文 範例.md'), '# 測試');
  for (const [name, path] of Object.entries(routes)) {
    const args = name === 'coding-style' ? ['check', '--json', '中文 範例.md'] : ['--invalid-cli-option'];
    const direct = run([join(root, 'skills', path + '.mjs'), ...args], { cwd });
    assert.equal(direct.status, 2, name);
    assert.equal(direct.stdout, '');
    assert.ok(direct.stderr.includes('agent-workflows ' + name), name);
    const result = run([cli, name, ...args], { cwd });
    assert.doesNotMatch(result.stderr, /請改用 agent-workflows|無法啟動工具，請檢查 CLI 安裝/, name);
    if (name === 'coding-style') {
      assert.equal(result.status, 0, result.stderr);
      JSON.parse(result.stdout);
    } else {
      assert.ok([1, 2].includes(result.status), name);
      assert.ok(result.stderr, name);
    }
  }
});

test('找不到 Python 時提供安裝提示', () => {
  const result = run([cli, 'collect-packages'], { env: { PATH: '' } });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Python 3/);
});

test('Python 3 可用時從相對路徑收集證據，保留部分失敗的 JSON', t => {
  const cwd = createTempDirectory(t, 'CLI Python ');
  const file = '測試 專案.csproj';
  writeFileSync(join(cwd, file), '<Project Sdk="Microsoft.NET.Sdk" />');
  const result = run([cli, 'collect-packages', file, 'missing.csproj'], { cwd });
  if (result.status === 2 && result.stderr.includes('找不到可執行的 Python 3')) {
    return t.skip('未安裝 Python 3');
  }
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).skipped.length, 1);
  assert.match(result.stderr, /missing\.csproj/);
});
