// @ts-check
/**
 * review-gate-hooks 的單元與端對端測試：commit-number-guard、commit-review-gate、push-review-guard 與 transcript 掃描。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { realpathSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { branchNumber, commitSubject, gitDirArg, judge } from '../hooks/commit-number-guard.mjs';
import { isFeatureBranch, missingReviews, parseCommit } from '../hooks/commit-review-gate.mjs';
import { missingPushReviews, parsePush } from '../hooks/push-review-guard.mjs';
import { resolveGitDir } from '../hooks/lib/common.mjs';
import { reviewsAfterLastEdit } from '../hooks/lib/review-scan.mjs';

const hooksDir = fileURLToPath(new URL('../hooks/', import.meta.url));

test('PowerShell 與 Bash 都登記四支把關腳本，只有 Bash 使用 if', () => {
  for (const name of ['commit-number-guard','commit-review-gate','push-review-guard','commit-gate']) {
    const plugin = name === 'commit-gate' ? 'coding-style-hooks' : 'review-gate-hooks';
    const groups = JSON.parse(readFileSync(join(hooksDir,'../..',plugin,'hooks/hooks.json'),'utf8')).hooks.PreToolUse;
    for (const shell of ['Bash','PowerShell']) {
      const hooks = groups.filter(g => g.matcher === shell).flatMap(g => g.hooks)
        .filter(h => h.command === 'node' && h.args[0].endsWith('/'+name+'.mjs'));
      assert.equal(hooks.length,1,shell+name);
      assert.equal(hooks[0].if,shell === 'PowerShell' ? undefined : name.startsWith('push') ? 'Bash(*git*push*)' : 'Bash(*git*commit*)');
    }
  }
});

test('PowerShell 指派右側與停止解析標記的文字範例不能隱藏後續命令', () => {
  const cwd = repoOn('ps ', 'feature/123'), transcript_path = transcript([edit()]);
  /** 將指令當成資料送至指定入口。 */
  const check = (name, command) => runHook(name+'.mjs',{cwd,transcript_path,tool_name:'PowerShell',tool_input:{command}});
  for (const prefix of ["Write-Output '--%' ; ", 'Write-Output `--% ; ', '$null = ', '$result=']) {
    assert.match(check('commit-review-gate',prefix+'& git.exe commit'),/deny/,prefix);
    assert.match(check('push-review-guard',prefix+'git push origin other'),/ask/,prefix);
  }
  for (const command of ['git push --dry-run --force origin HEAD','git push --verbose --tags']) {
    assert.equal(check('push-review-guard',command),'',command);
  }
});

test('PowerShell 目標不明時不可套用目前分支或部分路徑的審查', () => {
  const cwd = repoOn('ps current ', 'feature/123');
  for (const options of ['-C "$repo"', '-C . -C $other', '-C$repo', '--git-dir=other/.git',
    '-C ${repo}', '-C ${env:REPO}', '-C ($repo)', '-C $($repo)', '--work-tree other', '--namespace=dev']) {
    for (const [hook,action] of [['commit-number-guard','commit -m "#123"'],
      ['commit-review-gate','commit'],['push-review-guard','push origin HEAD']]) {
      const command = 'git '+options+' '+action;
      const output = runHook(hook+'.mjs',{cwd,tool_name:'PowerShell',tool_input:{command}});
      assert.match(output,/ask/,command);
      assert.match(output,/目標倉庫/,command);
    }
  }
  for (const command of ['git -C . commit -m "$msg"','git -C . commit -m "#123 ok"']) {
    assert.equal(runHook('commit-number-guard.mjs',{cwd,tool_name:'PowerShell',tool_input:{command}}),'');
  }
});

test('PowerShell 單號取自字面參數，保留路徑、跳脫及多行訊息', () => {
  const cwd = repoOn('ps repo ', 'feature/123');
  const other = repoOn('ps other ', 'feature/456');
  /** 以真實入口核對單號。 */
  const check = command => runHook('commit-number-guard.mjs',{cwd,tool_name:'PowerShell',tool_input:{command}});
  for (const command of [
    "git.exe commit -m @'\n#456 錯誤\n正文\n'@", 'git commit -m @"\r\n#456 錯誤\r\n"@',
    '& "C:\\Program Files\\Git\\cmd\\git.exe" -C "'+other+'" commit -m "#123"',
    'git --% commit -m "#456"', 'git `\r\n commit -am "#456"', 'if ($true) { & git commit --message="#456" }',
    'git commit -m "a`"; git commit -m `"#123"', "git commit -m 'a''b'", 'git commit -m "a""b"',
    'Set-Location "'+other+'"; git commit -m "#456"',
  ]) assert.match(check(command),/ask/,command);
  for (const command of [
    "git commit -m @'\n#123 正確\ngit commit -m bad\n'@", 'git commit -m @"\n#123 正確\n"@',
    'git commit -m "$msg"', 'git commit -m $msg', 'git commit -m @"\n$msg\n"@',
    "git commit -m '#123 a''; git commit -m bad'", 'git commit -m "#123 a""; git commit -m bad"',
    'git -C "'+other+'" commit -m "#456"', 'cd "'+other+'"; git commit -m "#123"',
    'Write-Output git commit -m bad', '"git commit -m bad"', "<# git commit -m bad #>", '# git commit -m bad',
    "Write-Output @'\ngit commit -m bad\n'@",
  ]) assert.equal(check(command),'',command);
});

test('PowerShell 審查只允許明確前置略過，逐段辨識 Git', () => {
  const cwd = repoOn('ps ', 'feature/123'), transcript_path = transcript([edit()]);
  /** 送入同一份缺審查的對話。 */
  const check = (command, name='commit-review-gate',tool_name='PowerShell') =>
    runHook(name+'.mjs',{cwd,transcript_path,tool_name,tool_input:{command}});
  const skip = "$env:SKIP_REVIEW_GATE='1'";
  assert.equal(check(skip+'; & git.exe commit'),'');
  for (const prefix of ['git status;', 'git status &&', 'git status ||', 'Write-Output x |', 'git status\n',
    '# '+skip+'\n','<# '+skip+' #>', 'Write-Output "'+skip+'";',skip+"; $env:SKIP_REVIEW_GATE=0;",skip+'; git commit;']) {
    assert.match(check(prefix+' & git.exe commit'),/deny/,prefix);
  }
  assert.match(check('git commit; '+skip),/\$env:SKIP_REVIEW_GATE/);
  for (const command of ['Write-Output git commit', "'git commit'", '# git commit','<# ; git commit #>']) assert.equal(check(command),'');
  for (const command of ['& git.exe push origin HEAD','if ($ok) { git push }','git --% push origin HEAD',
    "git push --tags origin ('other')", 'git push origin :old ($ref)',
    'git push --dry-run; & git push', 'git push origin $ref','git push -o "--dry-run" origin HEAD']) {
    assert.match(check(command,'push-review-guard'),/ask/,command);
  }
  for (const command of ['git.exe push -n','& git push --tags','git push origin :old','Write-Output "git push"']) {
    assert.equal(check(command,'push-review-guard'),'',command);
  }
  for (const [name,command,expected] of [['commit-number-guard','git commit -m bad','ask'],
    ['commit-number-guard','git commit -m "#123"','allow'],['commit-review-gate','git commit','deny'],
    ['push-review-guard','git push origin HEAD','ask'],['push-review-guard','git push --dry-run','allow']]) {
    for (const shell of ['PowerShell','Bash']) assert.equal(JSON.parse(check(command,name,shell)||'{}').hookSpecificOutput?.permissionDecision??'allow',expected);
  }
});

/** 測試建立的暫存目錄，全部測試結束後刪除 */
const tempDirs = /** @type {string[]} */ ([]);
test.after(() => tempDirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/**
 * 建立會在測試結束後清除的暫存目錄。
 * @param {string} prefix 目錄名稱前綴
 */
function tempDir(prefix) {
  const d = mkdtempSync(join(realpathSync.native(tmpdir()), prefix));
  tempDirs.push(d);
  return d;
}

/**
 * 產生 assistant tool_use 項目。
 * @param {string} name 工具名稱
 * @param {Record<string, unknown>} [input] 工具輸入
 */
const tool = (name, input = {}) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
/**
 * 產生真人訊息項目。
 * @param {string} text 訊息內容
 */
const human = (text) => ({ type: 'user', message: { content: text } });
const edit = () => tool('Edit', { file_path: 'a.ts' });
/**
 * 產生 Skill 呼叫項目。
 * @param {string} name 技能名稱
 */
const skill = (name) => tool('Skill', { skill: name });
const ALL = ['code-review', 'security-review', 'iso27001-secure-code-review'];

/**
 * 把 transcript 項目寫成暫存 JSONL 檔並回傳路徑。
 * @param {object[]} entries transcript 項目
 */
function transcript(entries) {
  const p = join(tempDir('rgh-'), 't.jsonl');
  writeFileSync(p, entries.map((e) => JSON.stringify(e)).join('\n'));
  return p;
}

/**
 * 建立指定分支名稱的空 git repo。
 * @param {string} prefix 目錄名稱前綴
 * @param {string} branch 分支名稱
 */
function repoOn(prefix, branch) {
  const repo = tempDir(prefix);
  spawnSync('git', ['init', '-q', '-b', branch, repo]);
  return repo;
}

/**
 * 以子程序實際執行 hook，回傳 stdout。
 * @param {string} file hook 檔名
 * @param {object} input hook stdin JSON
 */
function runHook(file, input) {
  return spawnSync(process.execPath, [join(hooksDir, file)], { input: JSON.stringify(input), encoding: 'utf8' }).stdout;
}

test('branchNumber：末段可帶 #、連字號或底線說明，排除日期及版本', () => {
  for (const [b, n] of [['93471', '93471'], ['feature/#93471', '93471'], ['hotfix/6584', '6584']]) assert.equal(branchNumber(b), n, b);
  for (const b of ['6587-grid', '6587_grid', 'feature/6587-grid', 'codex/#6587_grid', 'hotfix/6587-fix']) {
    assert.equal(branchNumber(b), '6587', b);
    assert.equal(judge(b, '#123 變更').decision, 'ask');
    assert.equal(judge(b, '#6587 變更'), null);
  }
  for (const b of ['release/20261008', 'release/2026-10-08', 'release/2026-10-08.1', 'release/2026-10-08T1200', 'release/#2026-10-08', '2026_10_08', 'feature/1234567-grid', '6587abc', '6587-', 'develop', '', null]) assert.equal(branchNumber(b), null, String(b));
});

test('commitSubject：-m、--message、heredoc 取第一行；-F 與無訊息回 null', () => {
  assert.equal(commitSubject('git commit -m "#1 修正"'), '#1 修正');
  assert.equal(commitSubject("git commit -m '#2 x'"), '#2 x');
  assert.equal(commitSubject('git commit --message="#3 y"'), '#3 y');
  assert.equal(commitSubject(`git commit -m "$(cat <<'EOF'\n#4 標題\n\n內文\nEOF\n)"`), '#4 標題');
  assert.equal(commitSubject('git -C "C:/a b" commit -m "#5 z"'), '#5 z');
  assert.equal(commitSubject('git commit -am "#6 合併旗標"'), '#6 合併旗標');
  assert.equal(commitSubject('git -c user.name=x --no-pager commit -m "#7 全域選項"'), '#7 全域選項');
  assert.equal(commitSubject('git commit --amend --no-edit'), null);
  assert.equal(commitSubject('git commit -F msg.txt'), null);
  assert.equal(commitSubject('git commit --no-edit'), null);
  assert.equal(gitDirArg('git -C "C:/a b" commit -m x'), '"C:/a b"');
  assert.equal(gitDirArg('git commit -m x'), null);
  assert.equal(gitDirArg('git -c a=b -C rel commit -m x'), 'rel');
});

test('judge：分支有單號時比對；沒有單號時依訊息提醒或 ask', () => {
  assert.equal(judge('feature/#7', '#7 x'), null);
  assert.equal(judge('feature/#7', '#8 x')?.decision, 'ask');
  assert.match(judge('7', 'x')?.message ?? '', /應使用 #7/);
  assert.deepEqual(judge('main', '#9 x')?.decision, null);
  assert.match(judge('main', '#9 x')?.message ?? '', /請先確認/);
  assert.equal(judge('main', 'feat: x')?.decision, 'ask');
  assert.equal(judge('main', null), null);
});

test('commit-number-guard main：以 -C 目錄的分支判定並輸出 ask', () => {
  const repo = repoOn('rgh-num-', 'feature/#12');
  const ask = JSON.parse(runHook('commit-number-guard.mjs', { cwd: tmpdir(), tool_input: { command: `git -C "${repo}" commit -m "#13 x"` } }));
  assert.equal(ask.hookSpecificOutput.permissionDecision, 'ask');
  assert.equal(runHook('commit-number-guard.mjs', { cwd: repo, tool_input: { command: 'git commit -m "#12 x"' } }), '');
  assert.equal(runHook('commit-number-guard.mjs', { cwd: repo, tool_input: { command: 'git status' } }), '');
});

test('isFeatureBranch：feature/* 與數字開頭才算', () => {
  for (const b of ['feature/#7225', '7268', '6587-grid', '93471_x']) assert.equal(isFeatureBranch(b), true, b);
  for (const b of ['develop', 'main', 'hotfix/#7214', 'release/2026.07.01', 'QA', '7268abc', '']) assert.equal(isFeatureBranch(b), false, b);
});

test('missingReviews：非功能分支、未改檔、讀不到 transcript 都放行', () => {
  const none = { codeReview: false, securityReview: false, isoReview: false, sawEdit: true };
  assert.deepEqual(missingReviews('develop', none), []);
  assert.deepEqual(missingReviews('7268', { ...none, sawEdit: false }), []);
  assert.deepEqual(missingReviews('7268', null), []);
  assert.deepEqual(missingReviews('7268', none), ALL);
  assert.deepEqual(missingReviews('7268', { ...none, codeReview: true, isoReview: true }), ['security-review']);
});

test('since=first：審查後再改檔（修正）不清除；改檔前的審查不算', () => {
  const t = transcript([skill('code-review'), edit(), ...ALL.map(skill), edit()]);
  assert.deepEqual(reviewsAfterLastEdit(t, { since: 'first' }), { codeReview: true, securityReview: true, isoReview: true, sawEdit: true });
  const t2 = transcript([...ALL.map(skill), edit()]);
  assert.deepEqual(missingReviews('7268', reviewsAfterLastEdit(t2, { since: 'first' })), ALL);
});

test('since=last（預設，push-review-guard）：審查後再改檔要重審', () => {
  const t = transcript([edit(), ...ALL.map(skill), edit()]);
  assert.equal(reviewsAfterLastEdit(t)?.codeReview, false);
});

test('ISO 檢核：Skill 呼叫與 /指令都認得，且不誤判為 code-review；插件前綴也認得', () => {
  const r = reviewsAfterLastEdit(transcript([edit(), skill('agent-workflows:iso27001-secure-code-review')]), { since: 'first' });
  assert.equal(r?.isoReview, true);
  assert.equal(r?.codeReview, false);
  const t2 = transcript([edit(), human('<command-name>/iso27001-secure-code-review</command-name>')]);
  assert.equal(reviewsAfterLastEdit(t2)?.isoReview, true);
});

test('審查技能派出的子代理不算改檔；真人新訊息後再派子代理算改檔', () => {
  const t = transcript([edit(), skill('code-review'), tool('Agent', { subagent_type: 'general-purpose' }), skill('security-review'), skill('iso27001-secure-code-review')]);
  assert.deepEqual(missingReviews('7268', reviewsAfterLastEdit(t)), []);
  const t2 = transcript([edit(), skill('code-review'), human('繼續'), tool('Agent', { subagent_type: 'general-purpose' })]);
  assert.equal(reviewsAfterLastEdit(t2)?.codeReview, false);
});

test('Explore 子代理不算改檔，Workflow 算', () => {
  assert.equal(reviewsAfterLastEdit(transcript([tool('Agent', { subagent_type: 'Explore' })]))?.sawEdit, false);
  assert.equal(reviewsAfterLastEdit(transcript([tool('Workflow')]))?.sawEdit, true);
  assert.equal(reviewsAfterLastEdit(join(tmpdir(), 'no-such-transcript.jsonl')), null);
});

test('parseCommit：只認指令位置的 git commit，取出 -C 與 SKIP 前綴', () => {
  assert.deepEqual(parseCommit('git commit -m x'), { dir: null, skip: false });
  assert.deepEqual(parseCommit('git -C "C:/a b" commit -m x'), { dir: '"C:/a b"', skip: false });
  assert.deepEqual(parseCommit("git -C 'rel/dir' commit"), { dir: "'rel/dir'", skip: false });
  assert.deepEqual(parseCommit('git add . && git commit -m x'), { dir: null, skip: false });
  assert.deepEqual(parseCommit('SKIP_REVIEW_GATE=1 git commit -m x'), { dir: null, skip: true });
  assert.deepEqual(parseCommit('git -c user.name=x --no-pager -C "C:/r" commit -am x'), { dir: '"C:/r"', skip: false });
  assert.equal(parseCommit('git commit -m "說明 SKIP_REVIEW_GATE=1 參數"')?.skip, false);
  for (const c of ['git commit-graph write', 'git commit-tree abc', 'git log --grep "git commit"', 'echo git commit', 'git status']) {
    assert.equal(parseCommit(c), null, c);
  }
});

test('resolveGitDir：去引號、相對路徑以 cwd 為基準', () => {
  const cwd = resolve(tmpdir(), 'w');
  const absolute = resolve(tmpdir(), 'a b');
  assert.equal(resolveGitDir(null, cwd), cwd);
  assert.equal(resolveGitDir(`"${absolute}"`, cwd), absolute);
  assert.equal(resolveGitDir('../o', join(cwd, 'x')), join(cwd, 'o'));
});

test('commit-review-gate main：功能分支缺審查時 deny；子代理、SKIP、非 commit 放行', () => {
  const repo = repoOn('rgh-repo-', 'feature/#1');
  const base = { cwd: repo, transcript_path: transcript([edit()]), tool_input: { command: 'git commit -m "#1 x"' } };
  const out = JSON.parse(runHook('commit-review-gate.mjs', base));
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /iso27001-secure-code-review/);
  assert.equal(runHook('commit-review-gate.mjs', { ...base, agent_id: 'sub' }), '');
  assert.equal(runHook('commit-review-gate.mjs', { ...base, tool_input: { command: 'SKIP_REVIEW_GATE=1 git commit -m x' } }), '');
  assert.equal(runHook('commit-review-gate.mjs', { ...base, tool_input: { command: 'git status' } }), '');
  assert.notEqual(runHook('commit-review-gate.mjs', { ...base, tool_input: { command: 'git commit -m "提到 SKIP_REVIEW_GATE=1"' } }), '');
  assert.notEqual(runHook('commit-review-gate.mjs', { ...base, cwd: tmpdir(), tool_input: { command: `git -C "${repo}" commit -m x` } }), '');
  assert.equal(runHook('commit-review-gate.mjs', { ...base, transcript_path: transcript([edit(), ...ALL.map(skill)]) }), '');
});

test('parsePush 與 missingPushReviews：刪除、tag、dry-run 不檢查；hotfix 另需 security-review', () => {
  assert.deepEqual(parsePush('git push origin HEAD'), { dir: null });
  assert.deepEqual(parsePush('git -C "C:/a b" push'), { dir: '"C:/a b"' });
  assert.deepEqual(parsePush('git -c http.extraHeader=x push origin HEAD'), { dir: null });
  for (const c of ['git push --delete origin x', 'git push origin :x', 'git push --tags', 'git push --dry-run', 'git status']) {
    assert.equal(parsePush(c), null, c);
  }
  const none = { codeReview: false, securityReview: false, isoReview: false, sawEdit: true };
  assert.deepEqual(missingPushReviews('feature/1', none), ['code-review']);
  assert.deepEqual(missingPushReviews('hotfix', { ...none, codeReview: true }), ['security-review']);
  assert.deepEqual(missingPushReviews('hotfix/1', { ...none, codeReview: true }), ['security-review']);
  assert.deepEqual(missingPushReviews('main', { ...none, codeReview: true }), []);
});

test('push-review-guard main：-C 含空白路徑可辨識並以該目錄判斷 hotfix 分支；--delete、--dry-run 放行', () => {
  const repo = repoOn('rgh push ', 'hotfix/#1');
  const base = { cwd: tmpdir(), transcript_path: transcript([edit(), skill('code-review')]) };
  const out = JSON.parse(runHook('push-review-guard.mjs', { ...base, tool_input: { command: `git -C "${repo}" push origin HEAD` } }));
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /security-review/);
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /hotfix\/#1/);
  assert.equal(runHook('push-review-guard.mjs', { ...base, tool_input: { command: `git -C "${repo}" push --delete origin x` } }), '');
  assert.equal(runHook('push-review-guard.mjs', { ...base, tool_input: { command: 'git push --dry-run' } }), '');
});

test('經 junction／符號連結的插件路徑執行時 hook 仍會生效', () => {
  const link = join(tempDir('rgh-link-'), 'hooks-link');
  symlinkSync(hooksDir, link, 'junction');
  const repo = repoOn('rgh-linked-', 'feature/#3');
  const r = spawnSync(process.execPath, [join(link, 'commit-review-gate.mjs')], {
    input: JSON.stringify({ cwd: repo, transcript_path: transcript([edit()]), tool_input: { command: 'git commit -m "#3 x"' } }),
    encoding: 'utf8',
  });
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('無效 JSON 僅單號提醒放行，審查入口保守拒絕', () => {
  for (const file of ['commit-number-guard.mjs', 'commit-review-gate.mjs', 'push-review-guard.mjs']) {
    const r = spawnSync(process.execPath, [join(hooksDir, file)], { input: '{ not json', encoding: 'utf8' });
    assert.equal(r.status, 0, file);
    if(file==='commit-number-guard.mjs')assert.equal(r.stdout,'',file);
    else assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision,'deny',file);
  }
});

test('push 只判斷指令位置，逐段排除刪除操作', () => {
  assert.equal(parsePush('git commit -m "說明 git push"'), null);
  assert.equal(parsePush('echo "範例 && git push origin HEAD"'), null);
  assert.deepEqual(parsePush('git push --delete origin old && git -C next push origin HEAD'), { dir: 'next' });
});

test('唯讀代理保留已完成的審查', () => {
  for (const subagent_type of ['readonly-auditor', 'sdd-reviewer', 'screenshot-verifier']) {
    const log = transcript([edit(), skill('code-review'), human('繼續'), tool('Agent', { subagent_type })]);
    assert.equal(reviewsAfterLastEdit(log)?.codeReview, true, subagent_type);
  }
});

test('push 未辨識到改檔仍核對審查，包含 Bash 改檔及 hotfix', () => {
  const main = repoOn('rgh main ', 'main');
  const hotfix = repoOn('rgh hotfix ', 'hotfix/123');
  const bash = tool('Bash', { command: 'echo test > example' });
  const code = skill('code-review');
  const security = skill('security-review');
  /** 用模擬對話檢查推送決策，不執行推送。 */
  const push = (cwd, entries) => runHook('push-review-guard.mjs', {
    cwd, transcript_path: transcript(entries), tool_input: { command: 'git push origin HEAD' },
  });
  for (const entries of [[], [human('推送')], [bash]]) {
    const output = JSON.parse(push(main, entries)).hookSpecificOutput;
    assert.equal(output.permissionDecision, 'ask');
    assert.match(output.permissionDecisionReason, /code-review/);
  }
  assert.equal(push(main, [code]), '');
  const output = JSON.parse(push(hotfix, [code])).hookSpecificOutput;
  assert.equal(output.permissionDecision, 'ask');
  assert.match(output.permissionDecisionReason, /security-review/);
  assert.equal(push(hotfix, [code, security]), '');
  assert.equal(runHook('push-review-guard.mjs', { cwd: main, tool_input: { command: 'git push' } }), '');
});

test('commit 訊息不得取自範例或下一段指令', () => {
  assert.equal(commitSubject('echo git commit -m fake'), null);
  assert.equal(commitSubject('git commit --no-edit && echo -m fake'), null);
  assert.equal(commitSubject('git commit -m "#3 a && b" && git push'), '#3 a && b');
});

test('前段略過審查或單號正確，後段仍須獨立判定', () => {
  const cwd = repoOn('rgh-chain-', 'feature/1');
  const command = 'SKIP_REVIEW_GATE=1 git commit -m "#1 x" && git commit -m "#2 y"';
  const input = { cwd, transcript_path: transcript([edit()]), tool_input: { command } };
  assert.match(runHook('commit-review-gate.mjs', input), /"deny"/);
  assert.match(runHook('commit-number-guard.mjs', input), /"ask"/);
});

test('只有未加引號的 ~ 展開為家目錄', () => {
  assert.equal(resolveGitDir('~/repo', tmpdir()), join(homedir(), 'repo'));
  assert.equal(resolveGitDir('~', tmpdir()), homedir());
  assert.equal(resolveGitDir('"~/repo"', tmpdir()), resolve(tmpdir(), '~/repo'));
});

test('混合推送仍要審查分支', () => {
  for (const command of ['git push origin :old HEAD', 'git push origin HEAD --tags', 'git push --tags origin HEAD']) {
    assert.deepEqual(parsePush(command), { dir: null }, command);
  }
  assert.equal(parsePush('git push origin :a :b'), null);
  assert.equal(parsePush('git push origin --tags'), null);
});

test('忽略詞首註解，保留分支名與訊息中的井號', () => {
  assert.deepEqual(parsePush("git push # don't forget"), { dir: null });
  assert.equal(parsePush('echo x # example && git push'), null);
  assert.deepEqual(parsePush("# don't\ngit push origin feature/#3"), { dir: null });
  assert.equal(commitSubject('git commit -m "#3 x" # note'), '#3 x');
});

test('引號內的推送選項值不會誤判為試跑', () => {
  assert.deepEqual(parsePush('git push --push-option="check --dry-run value" origin HEAD'), { dir: null });
  assert.deepEqual(parsePush("git push -o 'note --delete old' origin HEAD"), { dir: null });
});
