import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitPaths } from '../skills/delivery-review/bin/git-context.mjs';
import { fixture } from './delivery-fixture.mjs';

const cli = fileURLToPath(new URL('../bin/agent-workflows.mjs', import.meta.url));

/** 只在隔離的 CLI 程序記錄實際 Git 次數，不將完整參數或路徑寫入報告。 */
function measure(f, args, { cwd = f.cwd, onGit = '' } = {}) {
  const probe = [
    "import cp from 'node:child_process';",
    "import fs from 'node:fs';",
    "import {syncBuiltinESMExports} from 'node:module';",
    "const run = cp.execFileSync, counters = { calls: 0, diffs: 0, chdir: 0 };",
    "const move = process.chdir;",
    "process.chdir = path => { counters.chdir++; move(path); };",
    "cp.execFileSync = (exe,args,options) => {",
    "  const result = run(exe,args,options);",
    "  if (exe === 'git') {",
    "    counters.calls++;",
    "    if (args.includes('diff')) counters.diffs++;",
    onGit,
    "  }",
    "  return result;",
    "};",
    "syncBuiltinESMExports();",
    "process.on('exit', () => console.error(JSON.stringify(counters)));",
  ].join('\n');
  const start = performance.now();
  const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(probe),
    cli, 'delivery-review', 'main', ...args], { cwd, env: f.env, encoding: 'utf8' });
  assert.ifError(result.error);
  const elapsed = Math.round(performance.now() - start);
  const counters = JSON.parse(result.stderr.trim().split('\n').at(-1));
  return { ...result, ...counters, elapsed };
}

test('乾淨候選驗證只建立一次快照，寫入時仍在鎖內重新確認', t => {
  const f = fixture(t);
  const initial = measure(f, []);
  assert.equal(initial.status, 0, initial.stderr);
  const { fingerprint } = JSON.parse(initial.stdout);
  const record = measure(f, ['--expect', fingerprint, '--record', f.proof]);
  assert.equal(record.status, 0, record.stderr);
  const verify = measure(f, ['--verify', '--expect', fingerprint]);
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(JSON.parse(verify.stdout).fingerprint, fingerprint);
  f.save();
  const detailed = measure(f, ['--verify', '--explain']);
  assert.equal(detailed.status, 0, detailed.stdout);
  assert.equal(JSON.parse(detailed.stdout).verified, true);
  for (const [name, item] of Object.entries({ initial, record, verify, detailed })) {
    t.diagnostic(name + ' Git ' + item.calls + ' 次，' + item.elapsed + ' ms');
  }
  assert.equal(record.diffs, 4);
  assert.equal(verify.diffs, 2);
  assert.equal(detailed.diffs, 2);
  assert.ok(initial.calls <= 9);
  assert.ok(verify.calls <= 15);
  assert.ok(detailed.calls <= 25);
});

test('從子目錄規劃、固定及驗證都不切換全域工作目錄', t => {
  const f = fixture(t);
  const cwd = join(f.cwd, '中文 sub');
  mkdirSync(cwd);
  f.write('session.txt', 'code-review');
  f.write('中文 sub/session.txt', 'different');
  f.write('中文 sub/extra', 'extra');
  const root = f.ok('--capture');
  const plan = measure(f, ['--session','session.txt'], { cwd });
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(JSON.parse(plan.stdout).plan[0].provider, 'code-review');
  const nested = measure(f, ['--capture'], { cwd });
  assert.equal(nested.status, 0, nested.stderr);
  assert.deepEqual(JSON.parse(nested.stdout), root);
  f.git('add','.');
  f.save();
  const verification = measure(f, ['--verify'], { cwd });
  assert.equal(verification.status, 0, verification.stdout);
  for (const item of [plan, nested, verification]) assert.equal(item.chdir, 0);
});

test('寫入期間工作檔改變必須拒絕，保留原證據並解除鎖', t => {
  const f = fixture(t);
  const hash = f.save();
  const before = readFileSync(f.evidence);
  const changed = measure(f, ['--expect',hash,'--record',f.proof], {
    onGit: "if (counters.diffs === 2 && args.includes('ls-files')) fs.writeFileSync('file','changed');",
  });
  assert.equal(changed.status, 1);
  assert.deepEqual(JSON.parse(changed.stdout).reasons, ['candidate-changed']);
  assert.deepEqual(readFileSync(f.evidence), before);
  assert.equal(existsSync(f.evidence + '.lock'), false);
});

test('驗證中替換紀錄不得使用舊證據放行', t => {
  const f = fixture(t);
  f.save();
  const changed = measure(f, ['--verify','--explain'], {
    onGit: "if (args.includes('diff')) fs.writeFileSync('.git/delivery-review.json','{}');",
  });
  assert.equal(changed.status, 1);
  assert.equal(JSON.parse(changed.stdout).verified, false);
});

test('不同 worktree 的私有證據互相隔離，保留舊版同 commit 基準別名', t => {
  const f = fixture(t);
  const hash = f.ok().fingerprint;
  f.ok('--expect', hash, '--record', f.proof);
  const other = join(dirname(f.cwd), 'linked worktree');
  f.git('worktree','add','-b','linked',other,'main');
  const missing = measure(f, ['--verify','--explain'], { cwd: other });
  assert.equal(missing.status, 1);
  assert.deepEqual(JSON.parse(missing.stdout).reasons, ['evidence-missing']);
  const alias = spawnSync(process.execPath,[cli,'delivery-review','HEAD','--verify'],
    {cwd:f.cwd,env:f.env,encoding:'utf8'});
  assert.equal(alias.status,0,alias.stderr);
  assert.equal(JSON.parse(alias.stdout).fingerprint,hash);
  assert.equal(f.run('--security','--verify').status,1);
});

test('舊版驗證讀完差異後發生修改不得放行', t => {
  const f = fixture(t);
  f.ok('--expect',f.ok().fingerprint,'--record',f.proof);
  const changed = measure(f, ['--verify','--explain'], {
    onGit: "if (counters.diffs === 2 && args.includes('ls-files')) fs.writeFileSync('file','changed');",
  });
  assert.equal(changed.status, 1, changed.stdout);
  assert.equal(JSON.parse(changed.stdout).verified, false);
});

test('完成快照後分支更名，即使提交未變也須拒絕', t => {
  const f = fixture(t);
  f.save();
  const changed = measure(f, ['--verify','--explain'], {
    onGit: "if (counters.diffs === 2 && args.includes('--others') && !fs.existsSync('.git/refs/heads/renamed')) run('git',['branch','-m','renamed']);",
  });
  assert.equal(changed.status, 1, changed.stdout);
  assert.equal(JSON.parse(changed.stdout).verified, false);
});

test('合併查詢遇到換行時分別解析，不猜測路徑邊界或接受相對目錄', () => {
  const paths = [join(process.cwd(), 'line\nbreak'), join(process.cwd(), 'trailing ')];
  const queries = [['--show-toplevel'], ['--absolute-git-dir']];
  const calls = [];
  const line = (...args) => {
    calls.push(args);
    return args.length === 4 ? paths.join('\n') : paths[args[2] === '--show-toplevel' ? 0 : 1];
  };
  assert.deepEqual(gitPaths(line, queries), paths);
  assert.equal(calls.length, 3);
  assert.throws(() => gitPaths(() => 'relative', queries), /Git 路徑/);
});

test('舊版未提交的候選仍重新比對兩組差異，不能只看檔名', t => {
  const f = fixture(t);
  f.write('file', 'reviewed');
  f.ok('--expect', f.ok().fingerprint, '--record', f.proof);
  const same = measure(f, ['--verify']);
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.diffs, 4);
  const changed = measure(f, ['--verify'], {
    onGit: "if (counters.diffs === 2 && args.includes('ls-files')) fs.writeFileSync('file','different');",
  });
  assert.equal(changed.status, 1);
});

for (const format of ['舊版', '新版']) {
  test('身分複查期間修改' + format + '乾淨候選也須拒絕', t => {
    const f = fixture(t);
    if (format === '舊版') f.ok('--expect', f.ok().fingerprint, '--record', f.proof);
    else f.save();
    const changed = measure(f, ['--verify','--explain'], {
      onGit: "if (counters.diffs === 2 && args.includes('branch')) fs.writeFileSync('file','changed');",
    });
    assert.equal(changed.status, 1, changed.stdout);
    assert.equal(JSON.parse(changed.stdout).verified, false);
  });
}

test('相同分支、提交及內容的工作樹改指另一私有 Git 目錄時拒絕舊紀錄', t => {
  const f = fixture(t);
  const cwd = join(dirname(f.cwd), 'first');
  const other = join(dirname(f.cwd), 'second');
  for (const dir of [cwd, other]) f.git('worktree','add','--force',dir,'dev');
  const hash = JSON.parse(measure(f, [], { cwd }).stdout).fingerprint;
  const saved = measure(f, ['--expect', hash, '--record', f.proof], { cwd });
  assert.equal(saved.status, 0, saved.stderr);
  const changed = measure(f, ['--verify','--explain'], {
    cwd,
    onGit: "if (args.includes('diff')) fs.copyFileSync('../second/.git','.git');",
  });
  assert.equal(changed.status, 1, changed.stdout);
  assert.equal(JSON.parse(changed.stdout).verified, false);
});
