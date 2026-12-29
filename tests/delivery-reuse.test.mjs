import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../skills/delivery-review/bin/candidate.mjs',import.meta.url));
/** 產生合成報告及環境摘要。 */
const digest = value => createHash('sha256').update(value).digest('hex');

/** 隔離 Git、會話證據與報告，所有提交都只發生在合成暫存倉庫。 */
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'review '));
  const cwd = join(dir,'work');
  mkdirSync(cwd);
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(dir,'empty')});
  const git = (...args) => execFileSync('git',args,{cwd,env,stdio:'pipe',encoding:'utf8'}).trim();
  const write = (file,text) => writeFileSync(join(cwd,file),text);
  const outside = (name,data) => {
    const path = join(dir,name);
    writeFileSync(path,typeof data === 'string' ? data : JSON.stringify(data));
    return path;
  };
  git('init','-b','main');
  git('config','user.name','Test');
  git('config','user.email','test@example.org');
  write('file','before\n'); write('deleted','old'); write('rename','move');
  git('add','.'); git('commit','-m','initial'); git('switch','-c','dev');
  const run = (...args) => spawnSync(process.execPath,[cli,'main',...args],{cwd,env,encoding:'utf8'});
  const ok = (...args) => {
    const r=run(...args);
    assert.equal(r.status,0,r.stderr+r.stdout);
    return JSON.parse(r.stdout);
  };
  const hook = (command, name='commit-review-gate') => execFileSync(process.execPath,
    [fileURLToPath(new URL('../plugins/review-gate-hooks/hooks/'+name+'.mjs',import.meta.url))],
    {cwd,env,encoding:'utf8',input:JSON.stringify({cwd,tool_name:'Bash',tool_input:{command}})});
  const who={agent:'codex',review:'code-review',provider:'team:reader'};
  const check={...who,sessionId:'test',checkedAt:new Date().toISOString(),outcome:'passed',effectiveTools:['read_file']};
  const report=outside('report','synthetic');
  const context={policyDigest:digest('policy'),scopeDigest:digest('scope'),reports:{'code-review':report}};
  const auth=['--proof-files',outside('context',context),'--session',outside('session','team:reader'),
    '--agent','codex','--session-id','test','--review-checks',outside('checks',[check]),
    '--reviewers',outside('people',[{...who,authorized:true,independent:true,qualified:true,readOnly:true}]),
    '--allow-reviewer','code-review','team:reader'];
  const proof='code-review='+digest('synthetic');
  const evidence=join(cwd,'.git','delivery-review.json');
  const save=()=> {
    const s=ok('--capture');
    ok('--expect',s.fingerprint,'--baseline',s.baseline,...auth,'--record',proof);
    return s.fingerprint;
  };
  return {git,write,cwd,run,ok,save,hook,evidence,auth,outside,context,check,proof};
}

test('完整流程與拒絕分支', async t => {
  const {git,write,cwd,run,ok,save,hook,evidence,auth,outside,context,check}=fixture(t);
  write('file','after\n');
  write('new','one');
  rmSync(join(cwd,'deleted'));
  git('mv','rename','renamed');
  write('binary',Buffer.from([0,255,2]));
  write('-空 白.txt','測試');
  const old=save();
  const before=readFileSync(evidence);
  const index=join(cwd,'.git','index');
  git('add','--all');
  const indexBytes=readFileSync(index);
  const preview=ok('--check-equivalence');
  await t.test('A01 全暫存只讀預覽',()=>{
    assert.equal(preview.transition,'staging-only');
    assert.equal(preview.commitReady,true);
    assert.deepEqual(readFileSync(index),indexBytes);
    assert.deepEqual(readFileSync(evidence),before);
  });
  for(const [name,path] of [['A02 新檔','new'],['A03 刪除','deleted'],['A04 重新命名','renamed'],
    ['D01 二進位','binary'],['D08 特殊路徑','-空 白.txt']]) {
    await t.test(name,()=>{
      assert.ok(git('diff','--cached','--name-only','-z').split('\0').includes(path));
      assert.equal(preview.deliveryTree,git('write-tree'));
    });
  }
  const reuse=['--reuse',old,'--expect',preview.currentFingerprint,...auth];
  await t.test('F01 尚未沿用不得放行',()=>{
    assert.equal(run('--verify').status,1);
    assert.match(hook('git commit -m ok'),/deny/);
  });
  await t.test('E03 報告異動',()=>{
    outside('report','different');
    assert.equal(run(...reuse).status,1);
    outside('report','synthetic');
  });
  await t.test('E04 人選工具或時效變動',()=>{
    for(const patch of [{effectiveTools:['read_file','shell']},{checkedAt:'2020-01-01T00:00:00.000Z'}]){
      outside('checks',[{...check,...patch}]);
      assert.equal(run(...reuse).status,1);
    }
    outside('checks',[check]);
  });
  await t.test('E05 缺少報告',()=>{
    outside('context',{...context,reports:{}});
    assert.equal(run(...reuse).status,1);
    outside('context',context);
  });
  await t.test('E07 預覽後變更同長度二進位，拒絕舊候選',()=>{
    write('binary',Buffer.from([0,255,3]));
    assert.equal(run(...reuse).status,1);
  });
  await t.test('D02 二進位不符',()=>{
    assert.equal(run('--check-equivalence').status,1);
    write('binary',Buffer.from([0,255,2]));
  });
  await t.test('E08 競爭鎖阻擋寫入，舊紀錄完整',()=>{
    writeFileSync(evidence+'.lock','busy');
    assert.equal(run(...reuse).status,2);
    assert.deepEqual(readFileSync(evidence),before);
    rmSync(evidence+'.lock');
  });
  ok(...reuse);
  await t.test('F02 正式沿用後精確驗證',()=>{
    const staged = ok('--verify');
    assert.equal(staged.commitReady,true);
    assert.equal(staged.pushReady,false);
    assert.equal(hook('git commit -m ok'),'');
    assert.match(hook('git push origin HEAD','push-review-guard'),/deny/);
  });
  await t.test('F03 拒絕變更提交範圍的命令',()=>{
    for(const command of ['git commit -a','git commit file','git commit --amend','git add . && git commit']){
      assert.match(hook(command),/deny|ask/);
    }
  });
  await t.test('B01 完整提交後再次沿用，保留原始基準',()=>{
    git('commit','-m','full');
    const post=ok('--check-equivalence');
    assert.equal(post.transition,'full-commit');
    ok('--reuse',preview.currentFingerprint,'--expect',post.currentFingerprint,...auth);
    const committed = ok('--verify');
    assert.equal(committed.commitReady,true);
    assert.equal(committed.pushReady,true);
    assert.equal(hook('git push origin HEAD','push-review-guard'),'');
    assert.equal(JSON.parse(readFileSync(evidence)).original.fingerprint,old);
  });
  await t.test('E06 紀錄損毀或過大',()=>{
    for(const text of ['{',' '.repeat(16385)]){
      writeFileSync(evidence,text);
      assert.equal(run('--check-equivalence').status,1);
    }
  });
});

test('E01 舊紀錄可精確核對但不得沿用', t=>{
  const {ok,run,proof}=fixture(t);
  ok('--expect',ok().fingerprint,'--record',proof);
  ok('--verify');
  assert.equal(run('--check-equivalence').status,1);
});

test('操作指引說明就緒欄位、證據過期及索引模式限制', () => {
  const guide = readFileSync(new URL('../skills/delivery-review/references/reuse.md',import.meta.url),'utf8');
  assert.match(guide,/提交前.*commitReady.*推送前.*pushReady/);
  assert.match(guide,/到期.*--verify.*Hook.*重新/);
  assert.match(guide,/--verify.*失敗.*--check-equivalence.*reasons/);
  assert.match(guide,/core\.fileMode=false.*--chmod.*人工核對/);
});

test('首次記錄時部分暫存不可提交或推送', t => {
  const {git,write,save,run,evidence} = fixture(t);
  write('file','changed');
  git('add','file');
  write('guard','required');
  save();
  const saved = JSON.parse(readFileSync(evidence));
  const partial = run('--verify');
  assert.equal(partial.status,1);
  assert.equal(JSON.parse(partial.stdout).commitReady,false);
  assert.equal(JSON.parse(partial.stdout).pushReady,false);
  assert.deepEqual(JSON.parse(readFileSync(evidence)),saved);
});

test('完整暫存通過後只改實測到期時間，驗證、Hook、預覽與沿用均拒絕', t => {
  const {git,write,save,ok,run,hook,evidence,auth} = fixture(t);
  write('file','changed');
  git('add','file');
  const current = save();
  assert.equal(ok('--verify').commitReady,true);
  assert.equal(hook('git commit -m ok'),'');

  // 保留完整的結構與校驗值，僅讓最早一項實測到期。
  const saved = JSON.parse(readFileSync(evidence));
  const {checksum, ...body} = saved;
  body.expires = Date.now() - 1;
  writeFileSync(evidence,JSON.stringify({...body,checksum:digest(JSON.stringify(body))}));
  assert.equal(run('--verify').status,1);
  const preview = run('--check-equivalence');
  assert.equal(preview.status,1);
  assert.deepEqual(JSON.parse(preview.stdout).reasons,['invalid-or-expired-evidence']);
  const reuse = run('--reuse',current,'--expect',current,...auth);
  assert.equal(reuse.status,1);
  assert.deepEqual(JSON.parse(reuse.stdout).reasons,['invalid-or-expired-evidence']);
  assert.match(hook('git commit -m ok'),/deny/);
});

test('實際部分暫存、目標同樹前進與外部環境改變均不得覆寫紀錄', t => {
  const {git,write,run,ok,save,hook,evidence,auth,outside,context} = fixture(t);
  write('file','after');
  write('extra','keep');
  const old = save();
  const original = readFileSync(evidence);
  assert.match(hook('git commit -m test'), /deny/);
  git('add','file');
  const partial = ok('--check-equivalence');
  assert.equal(partial.status,'incomplete');
  assert.equal(partial.commitReady,false);
  assert.equal(run('--reuse',old,'--expect',partial.currentFingerprint,...auth).status,1);
  git('add','extra');
  const staged = ok('--check-equivalence');
  outside('context',{...context,scopeDigest:digest('different database')});
  const reuse = ['--reuse',old,'--expect',staged.currentFingerprint,...auth];
  assert.equal(run(...reuse).status,1);
  outside('context',context);
  const next = git('commit-tree',git('rev-parse','main^{tree}'),'-p','main','-m','same tree');
  git('update-ref','refs/heads/main',next);
  const moved = run('--check-equivalence');
  assert.equal(moved.status,1);
  assert.deepEqual(JSON.parse(moved.stdout).reasons,['target-changed']);
  const current = ok();
  assert.equal(run('--reuse',old,'--expect',current.fingerprint,...auth).status,1);
  assert.deepEqual(readFileSync(evidence),original);
});

for(const [name,setup] of [
  ['D05 自訂 filter',({write})=>write('.gitattributes','file filter=lfs\n')],
  ['D06 子模組無法核對',({git})=>git('update-index','--add','--cacheinfo','160000,'+git('rev-parse','HEAD')+',sub')],
  ['D07 skip-worktree',({git})=>git('update-index','--skip-worktree','file')],
]){
  test(name,t=>{
    const f=fixture(t);
    setup(f);
    assert.equal(f.run('--capture').status,1);
  });
}
