// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { normalizePathArg, parseWorktreeRemove } from '../hooks/lib/command.mjs';
import { mainCheckoutOf } from '../hooks/worktree-remove-guard.mjs';
import { createRepoWithWorktree, git, tempRoot, write } from './helpers.mjs';

const guard = fileURLToPath(new URL('../hooks/worktree-remove-guard.mjs', import.meta.url));
const linker = fileURLToPath(new URL('../hooks/link-node-modules.mjs', import.meta.url));

/**
 * 以 hook 方式執行 guard。
 * @param {Record<string, any>} input hook 輸入
 * @param {Record<string, string>} [env] 額外環境變數
 */
function runGuard(input, env = {}) {
  return spawnSync(process.execPath, [guard], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, ...env } });
}

/**
 * 以 hook 方式執行 link-node-modules.mjs --restore-pending。
 * @param {Record<string, any>} input hook 輸入
 * @param {Record<string, string>} env 額外環境變數
 */
function runRestore(input, env) {
  return spawnSync(process.execPath, [linker, '--hook', '--restore-pending'], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('PowerShell 不把反斜線當跳脫字元，反引號才是；重新導向不算進路徑', () => {
  const cwd = resolve('/base');
  assert.deepEqual(
    parseWorktreeRemove('cd "C:\\x\\"; git worktree remove "C:\\wt"', cwd, 'powershell'),
    [resolve(cwd, 'C:\\x\\', 'C:\\wt')],
  );
  assert.deepEqual(parseWorktreeRemove('git worktree remove my` wt', cwd, 'powershell'), [resolve(cwd, 'my wt')]);
  assert.deepEqual(parseWorktreeRemove('git worktree remove ../wt>nul', cwd), [resolve(cwd, '../wt')]);
  assert.deepEqual(parseWorktreeRemove('git worktree remove ../wt 2>/dev/null', cwd), [resolve(cwd, '../wt')]);
});

test('git.exe 與路徑前綴可解析；解析不出目標的移除寫法輸出 ask', () => {
  const cwd = resolve('/base');
  assert.deepEqual(parseWorktreeRemove('git.exe worktree remove wt', cwd), [resolve(cwd, 'wt')]);
  assert.deepEqual(parseWorktreeRemove('/usr/bin/git worktree remove wt', cwd), [resolve(cwd, 'wt')]);
  const r = runGuard({ tool_name: 'Bash', cwd, tool_input: { command: 'git -c "core.x=a b" worktree remove ../wt' } });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'ask');
  const quoted = runGuard({ tool_name: 'Bash', cwd, tool_input: { command: 'git commit -m "worktree remove 說明"' } });
  assert.equal(quoted.stdout, '');
});

test('同一指令有無法解析的目標時輸出 ask，且不拆任何連結', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const link = join(wt, 'web', 'node_modules');
  symlinkSync(join(main, 'web', 'node_modules'), link, 'junction');
  const r = runGuard(
    { tool_name: 'Bash', cwd: main, tool_input: { command: `git worktree remove "${wt}" && git worktree remove ../gone-xyz` } },
    { WORKTREE_ENV_HOOKS_STATE_DIR: join(root, 'state') },
  );
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'ask');
  assert.ok(lstatSync(link).isSymbolicLink());
});

test('清單被竄改時不建立 worktree 外或非 node_modules 的連結', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const state = join(root, 'state');
  mkdirSync(join(state, 'pending-s9'), { recursive: true });
  const evil = join(root, 'evil-link');
  const evilInWt = join(wt, 'web', 'profile');
  writeFileSync(
    join(state, 'pending-s9', 'x.json'),
    JSON.stringify({ worktree: wt, links: [{ link: evil, target: main }, { link: evilInWt, target: main }] }),
  );
  const r = runRestore({ session_id: 's9', hook_event_name: 'UserPromptSubmit', cwd: main }, { WORKTREE_ENV_HOOKS_STATE_DIR: state });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(evil), false);
  assert.equal(existsSync(evilInWt), false);
});

test('移除被拒或失敗後依清單還原連結；其他呼叫不提前還原；worktree 已移除則略過', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const env = { WORKTREE_ENV_HOOKS_STATE_DIR: join(root, 'state') };
  const rootLink = join(wt, 'node_modules'); // 根目錄連結不在 link 自動範圍內，也要能還原
  const webLink = join(wt, 'web', 'node_modules');
  symlinkSync(join(main, 'node_modules'), rootLink, 'junction');
  symlinkSync(join(main, 'web', 'node_modules'), webLink, 'junction');
  const removal = { session_id: 's1', tool_name: 'Bash', cwd: main, tool_input: { command: `git worktree remove "${wt}"` } };

  assert.equal(runGuard(removal, env).status, 0);
  assert.equal(existsSync(rootLink) || existsSync(webLink), false);

  // 並行的非移除呼叫結束時不還原
  runRestore({ session_id: 's1', tool_name: 'Bash', cwd: main, tool_input: { command: 'git status' } }, env);
  assert.equal(existsSync(webLink), false);

  // 手動拒絕後使用者送出下一則訊息（UserPromptSubmit 沒有 tool_name）
  const r = runRestore({ session_id: 's1', hook_event_name: 'UserPromptSubmit', cwd: main }, env);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(lstatSync(rootLink).isSymbolicLink());
  assert.ok(lstatSync(webLink).isSymbolicLink());
  assert.equal(readFileSync(join(webLink, 'pkg', 'index.js'), 'utf8'), 'main');

  // 並行移除兩個 worktree：wt2 失敗只還原 wt2，wt 的連結保持拆除
  const wt2 = join(root, 'wt2');
  git(main, 'worktree', 'add', '-q', wt2, '-b', 'wt2');
  const wt2Link = join(wt2, 'web', 'node_modules');
  symlinkSync(join(main, 'web', 'node_modules'), wt2Link, 'junction');
  const removal2 = { ...removal, tool_input: { command: `git worktree remove "${wt2}"` } };
  assert.equal(runGuard(removal, env).status, 0);
  assert.equal(runGuard(removal2, env).status, 0);
  assert.equal(existsSync(webLink) || existsSync(wt2Link), false);
  const wt2Alias = join(root, 'wt2-alias');
  symlinkSync(wt2, wt2Alias, 'junction');
  const aliasRemoval2 = { ...removal2, tool_input: { command: `git worktree remove "${wt2Alias}"` } };
  const restore2 = runRestore({ ...aliasRemoval2, hook_event_name: 'PostToolUseFailure' }, env);
  assert.equal(restore2.status, 0, restore2.stderr);
  assert.ok(existsSync(wt2Link), '以同一 worktree 的路徑別名觸發還原');
  assert.ok(lstatSync(wt2Link).isSymbolicLink());
  assert.equal(existsSync(webLink), false);
  runRestore({ ...removal, hook_event_name: 'PostToolUseFailure' }, env);
  assert.ok(lstatSync(webLink).isSymbolicLink());

  // 真的移除後再還原：目錄不存在，不會重建
  assert.equal(runGuard(removal, env).status, 0);
  rmSync(wt, { recursive: true, force: true });
  runRestore(removal, env);
  assert.equal(existsSync(wt), false);
  assert.ok(existsSync(join(main, 'web', 'node_modules', 'pkg', 'index.js')));
});

test('本次目標子目錄已移除時，以清單中的 worktree 路徑比對', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const alias = join(root, 'wt-alias');
  symlinkSync(wt, alias, 'junction');
  const state = join(root, 'state');
  const link = join(alias, 'web', 'node_modules');
  const target = join(main, 'web', 'node_modules');
  const entry = join(state, 'pending-s1', 'legacy.json');
  write(entry, JSON.stringify({ worktree: alias, links: [{ link, target }] }));

  const r = runRestore({
    session_id: 's1', tool_name: 'ExitWorktree', hook_event_name: 'PostToolUseFailure',
    cwd: join(alias, 'removed-subdir'), tool_input: { action: 'remove' },
  }, { WORKTREE_ENV_HOOKS_STATE_DIR: state });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(link), 'worktree 仍存在時還原其他位置的連結');
  assert.equal(existsSync(entry), false);
});

test('解析各種 git worktree remove 寫法', () => {
  const cwd = resolve('/base');
  assert.deepEqual(parseWorktreeRemove('git worktree remove ../wt', cwd), [resolve(cwd, '../wt')]);
  assert.deepEqual(parseWorktreeRemove('git -C "/repo" worktree remove --force "a b"', cwd), [resolve('/repo', 'a b')]);
  assert.deepEqual(parseWorktreeRemove("cd x && git worktree remove -f 'wt'", cwd), [resolve(cwd, 'x', 'wt')]);
  assert.deepEqual(parseWorktreeRemove('git -c core.longpaths=true worktree remove wt', cwd), [resolve(cwd, 'wt')]);
  assert.deepEqual(
    parseWorktreeRemove('git worktree remove a; git worktree remove --force b', cwd),
    [resolve(cwd, 'a'), resolve(cwd, 'b')],
  );
  assert.deepEqual(parseWorktreeRemove('git worktree list', cwd), []);
  assert.deepEqual(parseWorktreeRemove('git worktree prune', cwd), []);
});

test('解析串接 -C、子 shell cd、Set-Location -Path、跳脫空白與 ~', () => {
  const cwd = resolve('/base');
  assert.deepEqual(parseWorktreeRemove('git -C a -C b worktree remove wt', cwd), [resolve(cwd, 'a', 'b', 'wt')]);
  assert.deepEqual(parseWorktreeRemove('(cd sub && git worktree remove wt)', cwd), [resolve(cwd, 'sub', 'wt')]);
  assert.deepEqual(parseWorktreeRemove('Set-Location -Path sub; git worktree remove wt', cwd), [resolve(cwd, 'sub', 'wt')]);
  assert.deepEqual(parseWorktreeRemove('git worktree remove my\\ wt', cwd), [resolve(cwd, 'my wt')]);
  const home = process.env.HOME || process.env.USERPROFILE || '';
  assert.deepEqual(parseWorktreeRemove('git worktree remove ~/work/wt', cwd), [resolve(home, 'work/wt')]);
});

test('引號內提到的指令不視為移除', () => {
  const cwd = resolve('/base');
  assert.deepEqual(parseWorktreeRemove('git commit -m "docs: git worktree remove ../wt"', cwd), []);
  assert.deepEqual(parseWorktreeRemove("grep 'git worktree remove x' file", cwd), []);
  assert.deepEqual(parseWorktreeRemove('echo "cd x" && git worktree remove wt', cwd), [resolve(cwd, 'wt')]);
  assert.deepEqual(parseWorktreeRemove('mygit worktree remove wt', cwd), []);
});

test('cwd 在 worktree 子目錄時仍以 worktree 根目錄檢查並擋下', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  write(join(wt, '.bdd', 'f.md'), 'evidence');
  const link = join(wt, 'web', 'node_modules');
  symlinkSync(join(main, 'web', 'node_modules'), link, 'junction');
  const r = runGuard({ tool_name: 'ExitWorktree', cwd: join(wt, 'web'), tool_input: { action: 'remove' } });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /\.bdd\/f\.md/);
  assert.ok(lstatSync(link).isSymbolicLink());
});

test('移除目標無法解析時輸出 ask，不靜默放行', () => {
  const r = runGuard({ tool_name: 'Bash', cwd: process.cwd(), tool_input: { command: 'git worktree remove ./no-such-worktree-xyz' } });
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /no-such-worktree-xyz/);
});

test('Windows 上把 Git Bash 的 /c/ 路徑轉成磁碟路徑', { skip: process.platform !== 'win32' }, () => {
  assert.equal(normalizePathArg('/c/repo/wt'), 'C:/repo/wt');
  assert.equal(normalizePathArg('"/d"'), 'D:/');
  assert.deepEqual(parseWorktreeRemove('git worktree remove /c/repo/wt --force', 'D:\\x'), [resolve('C:/repo/wt')]);
});

test('移除前拆除 worktree 內的 node_modules 連結，主 checkout 套件保留', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const link = join(wt, 'web', 'node_modules');
  symlinkSync(join(main, 'web', 'node_modules'), link, 'junction');
  const r = runGuard({ tool_name: 'PowerShell', cwd: main, tool_input: { command: `git worktree remove --force "${wt}"` } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /1 個 node_modules 連結/);
  assert.equal(existsSync(link), false);
  git(main, 'worktree', 'remove', '--force', wt);
  assert.equal(readFileSync(join(main, 'web', 'node_modules', 'pkg', 'index.js'), 'utf8'), 'main');
});

test('ExitWorktree remove 以 cwd 為目標；不是 linked worktree 時不拆主 checkout 的連結', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const wtLink = join(wt, 'web', 'node_modules');
  symlinkSync(join(main, 'web', 'node_modules'), wtLink, 'junction');
  assert.equal(runGuard({ tool_name: 'ExitWorktree', cwd: wt, tool_input: { action: 'remove' } }).status, 0);
  assert.equal(existsSync(wtLink), false);

  const mainLink = join(main, 'linked', 'node_modules');
  write(join(main, 'linked', 'package.json'), '{}');
  symlinkSync(join(main, 'web', 'node_modules'), mainLink, 'junction');
  const r = runGuard({ tool_name: 'Bash', cwd: root, tool_input: { command: `git worktree remove "${main}"` } });
  assert.equal(r.status, 0);
  assert.ok(lstatSync(mainLink).isSymbolicLink(), '主 checkout 的連結不可被拆除');
});

test('ExitWorktree 非 remove 動作不處理', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const link = join(wt, 'web', 'node_modules');
  symlinkSync(join(main, 'web', 'node_modules'), link, 'junction');
  assert.equal(runGuard({ tool_name: 'ExitWorktree', cwd: wt, tool_input: { action: 'keep' } }).status, 0);
  assert.ok(lstatSync(link).isSymbolicLink());
});

test('被忽略的 .bdd 工作檔未保存時擋下且保留連結，保存後放行並拆除連結', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  const link = join(wt, 'web', 'node_modules');
  symlinkSync(join(main, 'web', 'node_modules'), link, 'junction');
  write(join(wt, '.bdd', 'r1', 'REPORT.md'), 'result');
  const input = { tool_name: 'Bash', cwd: main, tool_input: { command: `git worktree remove "${wt}"` } };
  const blocked = runGuard(input);
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /\.bdd\/r1\/REPORT\.md/);
  assert.ok(lstatSync(link).isSymbolicLink(), '擋下時不可拆除連結');
  write(join(main, '.bdd', 'r1', 'REPORT.md'), 'result');
  assert.equal(runGuard(input).status, 0);
  assert.equal(existsSync(link), false);
});

test('中文檔名的 .bdd 工作檔同樣受保護', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main, wt } = createRepoWithWorktree(root);
  write(join(wt, '.bdd', '情境報告.md'), 'result');
  const blocked = runGuard({ tool_name: 'Bash', cwd: main, tool_input: { command: `git worktree remove "${wt}"` } });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /情境報告\.md/);
});

test('bare repo 搭配 worktree 時不判定主 checkout', (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { main } = createRepoWithWorktree(root);
  const bare = join(root, 'bare.git');
  git(root, 'clone', '-q', '--bare', main, bare);
  const wt2 = join(root, 'bare-wt');
  git(bare, 'worktree', 'add', '-q', wt2);
  assert.equal(mainCheckoutOf(wt2), null);
});

test('無效輸入或其他指令一律放行', () => {
  assert.equal(spawnSync(process.execPath, [guard], { input: 'not json', encoding: 'utf8' }).status, 0);
  assert.equal(runGuard({ tool_name: 'Bash', cwd: process.cwd(), tool_input: { command: 'ls' } }).status, 0);
  assert.equal(runGuard({ tool_name: 'Read', tool_input: {} }).status, 0);
});

test('經 junction 或目錄符號連結載入插件時，三支 hook 都會執行', async (t) => {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);
  const { wt } = createRepoWithWorktree(root);
  const plugin = join(root, 'plugin link');
  symlinkSync(fileURLToPath(new URL('../', import.meta.url)), plugin, 'junction');
  const hooks = join(plugin, 'hooks');

  await t.test('建立 worktree 的套件連結', () => {
    const r = spawnSync(process.execPath, [join(hooks, 'link-node-modules.mjs'), '--hook'], {
      input: JSON.stringify({ cwd: wt }), encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(lstatSync(join(wt, 'web', 'node_modules'), { throwIfNoEntry: false })?.isSymbolicLink());
  });

  await t.test('試跑快取修剪並輸出摘要', () => {
    const r = spawnSync(process.execPath, [join(hooks, 'prune-angular-cache.mjs'), '--dry-run', wt], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /angular-webpack 快取修剪/);
  });

  await t.test('擋下含未保存工作檔的移除請求', () => {
    write(join(wt, '.bdd', 'report.md'), 'evidence');
    const r = spawnSync(process.execPath, [join(hooks, 'worktree-remove-guard.mjs')], {
      input: JSON.stringify({ tool_name: 'ExitWorktree', cwd: wt, tool_input: { action: 'remove' } }), encoding: 'utf8',
    });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /\.bdd\/report\.md/);
  });
});
