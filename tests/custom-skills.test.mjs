import { installedCli } from './helpers/installed-cli.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/agent-workflows.mjs',import.meta.url));

/** 只使用隔離目錄及合成技能。 */
function fixture(t) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(),'custom-')));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const project = join(home,'repo');
  mkdirSync(project);
  const source = join(home,'.agent-workflows/custom-skills/my-notes');
  const doc = '---\nname: my-notes\ndescription: 使用時機\n---\n# 排查\n依文件操作。\n';
  const put = (path, value) => {
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,value);
  };
  put(join(source,'SKILL.md'),doc);
  const run = (...args) => spawnSync(process.execPath,[cli, 'custom-skills',...args,'--home',home],{cwd:project,encoding:'utf8'});
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  return {home,project,source,doc,put,run,ok};
}


test('doctor 唯讀檢查來源、雙端漂移、歷史和會話衝突', t => {
  const {home,source,doc,ok,run,put} = fixture(t);
  assert.equal(ok('doctor').checked,0);
  assert.equal(run('doctor','--apply').status,2);
  const first = ok('import',source,'--apply').digest;
  ok('enable','my-notes','--apply');
  assert.deepEqual(ok('doctor').findings,[]);
  put(join(source,'SKILL.md'),doc+'updated');
  const second = ok('sync','my-notes').digest;
  ok('sync','my-notes','--agent','claude','--expect',second,'--apply');
  assert.deepEqual(ok('doctor','--agent','claude').findings,[]);
  const config = ok('list');
  put(join(home,'.claude/skills/my-notes/SKILL.md'),doc+'PRIVATE');
  put(join(home,'session.txt'),'external:my-notes');
  rmSync(join(home,'.agent-workflows/versions',first),{recursive:true});
  rmSync(source,{recursive:true});
  const result = run('doctor','--codex-available',join(home,'session.txt'));
  assert.equal(result.status,1);
  assert.doesNotMatch(result.stdout,/PRIVATE|session.txt/);
  const issues = JSON.parse(result.stdout).findings;
  assert.deepEqual(issues.map(i=>i.code).sort(),['copy-changed','history-invalid','name-conflict','source-missing','version-skew']);
  assert.deepEqual(ok('list'),config);
  assert.equal(existsSync(source),false);
});

test('doctor 偵測停用技能同名占用、來源修改與專案副本遺失', t => {
  const {home,project,source,doc,put,run,ok} = fixture(t);
  ok('import',source,'--project',project,'--apply');
  ok('enable','my-notes','--project',project,'--agent','claude','--apply');
  rmSync(join(project,'.claude/skills/my-notes'),{recursive:true});
  put(join(project,'.agents/skills/my-notes/SKILL.md'),doc);
  put(join(source,'SKILL.md'),doc+'edit');
  const res = run('doctor','--project',project);
  assert.equal(res.status,1);
  assert.deepEqual(JSON.parse(res.stdout).findings.map(r=>r.code).sort(),['copy-missing','name-conflict','source-changed']);
  assert.equal(existsSync(join(home,'.claude')),false);
});

test('suggest 僅從待確認清單聚合不同檔案，分開已涵蓋規則並排除敏感與歷史', t => {
  const {home,put,ok,run} = fixture(t);
  const file = join(home,'inventory.json');
  const row = (file,project='PRIVATE',extra={}) => ({project,file,status:'待確認',topic:'other',skillsMatching:[],...extra});
  const records = [
    row('worktree-backup.md'),row('worktree-backup.md'),row('worktree-remove.md','second'),
    row('worktree-skip.md','second',{status:'已封存'}),row('worktree-password.md'),
    row('branch-123-worktree.md'),row('worktree-node.md','second',{skillsMatching:['local-branch-memory']}),
    row('worktree-setup.md','third',{skillsMatching:['local-branch-memory']}),
    row('unknown-unique.md'),row('worktree-key.md','third',{status:'過期'}),
  ];
  put(file,JSON.stringify({records}));
  const result = ok('suggest',file);
  assert.equal(result.total,10);
  assert.deepEqual(result.suggestions.map(r=>[r.action,r.records]),[['review-new',[1,3]],['review-existing',[7,8]]]);
  assert.equal(result.suggestions[0].projects,2);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|backup.md|local-branch-memory/);
  assert.equal(existsSync(join(home,'.agent-workflows/config.json')),false);
  assert.equal(run('suggest',file,'--apply').status,2);
  put(file,JSON.stringify({records:[row('../worktree.md')]}));
  assert.equal(run('suggest',file).status,2);
  put(file,'{}');
  assert.equal(run('suggest',file).status,2);
});

test('backup 和 restore 換機保留兩端不同版本、參考文件及回復歷史', t => {
  const a = fixture(t), b = fixture(t);
  const file = join(a.home,'skills.json');
  const old = a.ok('import',a.source,'--apply').digest;
  a.ok('enable','my-notes','--apply');
  a.put(join(a.source,'references/help.md'),'PRIVATE');
  a.put(join(a.source,'scripts/demo.mjs'),'throw new Error();');
  const next = a.ok('sync','my-notes').digest;
  a.ok('sync','my-notes','--agent','codex','--expect',next,'--apply');
  const plan = a.ok('backup',file);
  assert.equal(existsSync(file),false);
  assert.doesNotMatch(JSON.stringify(plan),/PRIVATE/);
  a.ok('backup',file,'--expect',plan.digest,'--apply');
  assert.equal(a.run('backup',file,'--apply').status,1);
  const saved = readFileSync(file,'utf8');
  assert.ok(!saved.includes(JSON.stringify(a.home).slice(1,-1)));
  const preview = b.ok('restore',file);
  assert.equal(preview.digest,plan.digest);
  assert.deepEqual(b.ok('list').sources,[]);
  assert.equal(existsSync(join(b.home,'.claude')),false);
  assert.equal(b.run('restore',file,'--apply').status,1);
  b.ok('restore',file,'--expect',plan.digest,'--apply');
  const item = b.ok('list').sources[0];
  assert.ok(item.path.startsWith(b.home));
  assert.deepEqual(item.installed,{claude:old,codex:next});
  assert.equal(readFileSync(join(b.home,'.agents/skills/my-notes/references/help.md'),'utf8'),'PRIVATE');
  assert.equal(readFileSync(join(b.home,'.agents/skills/my-notes/scripts/demo.mjs'),'utf8'),'throw new Error();');
  assert.equal(existsSync(join(b.home,'.claude/skills/my-notes/references')),false);
  assert.equal(b.run('restore',file,'--expect',plan.digest,'--apply').status,1);
  b.ok('rollback','my-notes','--version',old,'--apply');
  assert.equal(existsSync(join(b.home,'.agents/skills/my-notes/references')),false);
});

test('restore 隔離專案，拒絕變造內容、外部路徑、範圍錯誤及同名目標', t => {
  const a = fixture(t), b = fixture(t);
  const src = ['--project',a.project], dest = ['--project',b.project];
  const file = join(a.home,'skills.json');
  a.ok('import',a.source,...src,'--agent','codex','--apply');
  a.ok('enable','my-notes',...src,'--apply');
  const {digest} = a.ok('backup',file,...src);
  a.ok('backup',file,...src,'--expect',digest,'--apply');
  const original = readFileSync(file,'utf8');
  const args = ['restore',file,...dest,'--apply','--expect',digest];
  assert.notEqual(b.run('restore',file).status,0);
  for (const change of [v=>v.snapshots[0].files['../escape.md']='PRIVATE',
    v=>v.snapshots[0].files['SKILL.md']+='PRIVATE',v=>v.sources[0].agents=['../escape'],
    v=>v.sources[0].path='../escape',v=>v.sources[0].enabled=['claude']]) {
    const data = JSON.parse(original);
    change(data);
    a.put(file,JSON.stringify(data));
    const preview = b.run('restore',file,...dest);
    assert.notEqual(preview.status,0);
    assert.doesNotMatch(preview.stderr+preview.stdout,/PRIVATE/);
  }
  a.put(file,original+' ');
  assert.equal(b.run(...args).status,1);
  a.put(file,original);
  const target = join(b.project,'.agents/skills/my-notes');
  b.put(join(target,'SKILL.md'),'existing');
  assert.equal(b.run(...args).status,1);
  assert.deepEqual(b.ok('list').sources,[]);
  assert.equal(readFileSync(join(target,'SKILL.md'),'utf8'),'existing');
  rmSync(target,{recursive:true});
  b.ok(...args);
  assert.deepEqual(b.ok('doctor',...dest).findings,[]);
  assert.equal(existsSync(join(b.home,'.agents')),false);
  assert.equal(existsSync(join(b.project,'.claude')),false);
});

test('backup 拒絕來源漂移，restore 設定失敗時撤回所有新增檔案', async t => {
  const a = fixture(t), b = fixture(t);
  const file = join(a.home,'skills.json');
  a.ok('import',a.source,'--apply');
  a.ok('enable','my-notes','--apply');
  const {digest} = a.ok('backup',file);
  a.ok('backup',file,'--apply','--expect',digest);
  a.put(join(a.source,'SKILL.md'),a.doc+'unsynced');
  assert.equal(a.run('backup',join(a.home,'other.json')).status,1);
  const {transfer} = await import('../skills/custom-skills/bin/transfer.mjs');
  assert.throws(()=>transfer({action:'restore',file,home:b.home,project:null,data:{sources:[]},core:new Set(),
    available:{},apply:true,expect:digest,save(){throw new Error('simulated');}}),/simulated/);
  for (const dir of ['.claude','.agents']) assert.equal(existsSync(join(b.home,dir,'skills/my-notes')),false);
  b.ok('restore',file,'--expect',digest,'--apply');
});
test('backup 拒絕將明文寫入其他專案的載入目錄並保留原副本', t => {
  const {home,project,source,ok,run} = fixture(t);
  ok('import',source,'--apply');
  ok('import',source,'--project',project,'--apply');
  ok('enable','my-notes','--project',project,'--apply');
  const {digest} = ok('backup',join(home,'safe.json'));
  for (const folder of ['.claude','.agents']) {
    const file = join(project,folder,'skills/my-notes/private.json');
    assert.equal(run('backup',file,'--expect',digest,'--apply').status,2);
    assert.equal(existsSync(file),false);
  }
  const other = join(home,'other/.codex/skills');
  mkdirSync(other,{recursive:true});
  assert.equal(run('backup',join(other,'backup.json')).status,2);
  assert.deepEqual(ok('doctor','--project',project).findings,[]);
});

/** 在暫存資料夾模擬私人遠端，不讀取任何真實憑證或專案。 */
function privateRepo(home) {
  const path = join(home,'vault.git');
  const git = (...args) => {
    const r = spawnSync('git',args,{cwd:path,encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    return r.stdout.trim();
  };
  mkdirSync(path);
  git('init','--bare','-q');
  return {path,git};
}

test('腳本只作為資料同步，保留版本、清理暫存並拒絕非法來源', async t => {
  const {validateFiles} = await import('../skills/custom-skills/bin/source.mjs');
  const {home,source,doc,put,ok} = fixture(t);
  const file = 'scripts/demo.mjs';
  const script = 'if (![1].includes(2)) throw new Error("不得執行"); // ](非文件)';
  for (const path of ['demo.mjs','scripts/demo.js','scripts/../demo.mjs','scripts/aux.mjs','references/demo.mjs','scripts/a/b.mjs']) {
    assert.throws(()=>validateFiles('my-notes',[['SKILL.md',doc],[path,script]]));
  }
  for (const text of ['password=example','a\0b','x'.repeat(512*1024+1)]) {
    assert.throws(()=>validateFiles('my-notes',[['SKILL.md',doc],[file,text]]));
  }
  put(join(source,'SKILL.md'),doc+'[腳本](scripts/demo.mjs)');
  put(join(source,file),script);
  const first = ok('import',source,'--apply').digest;
  ok('enable','my-notes','--apply');
  put(join(source,file),script+'\n');
  const next = ok('sync','my-notes').digest;
  assert.notEqual(first,next);
  ok('sync','my-notes','--expect',next,'--apply');
  ok('rollback','my-notes','--version',first,'--apply');
  assert.equal(readFileSync(join(home,'.agents/skills/my-notes',file),'utf8'),script);
  ok('disable','my-notes','--apply');
});

test('git-push 與 git-pull 只搬移已核准的技能，首次停用並保留雙端狀態', t => {
  const a = fixture(t), b = fixture(t);
  const {path,git} = privateRepo(a.home);
  const push = ['git-push','my-notes','--repo',path];
  const pull = ['git-pull','my-notes','--repo',path];
  a.put(join(a.source,'references/help.md'),'sample');
  a.put(join(a.source,'scripts/demo.mjs'),'throw new Error();');
  a.ok('import',a.source,'--apply');
  const first = a.ok(...push);
  assert.equal(first.head,null);
  assert.equal(git('branch','--list'),'');
  assert.equal(a.run(...push,'--apply').status,1);
  a.ok(...push,'--apply','--expect',first.expect);
  const ref = 'refs/heads/skills/user/my-notes';
  assert.equal(git('ls-tree','-r','--name-only',ref),'SKILL.md\nreferences/help.md\nscripts/demo.mjs');
  const plan = b.ok(...pull);
  assert.deepEqual(b.ok('list').sources,[]);
  b.ok(...pull,'--apply','--expect',plan.expect);
  const entry = b.ok('list').sources[0];
  assert.deepEqual(entry.enabled,[]);
  assert.equal(readFileSync(join(entry.path,'references/help.md'),'utf8'),'sample');
  assert.equal(readFileSync(join(entry.path,'scripts/demo.mjs'),'utf8'),'throw new Error();');
  b.ok('enable','my-notes','--apply');
  a.put(join(a.source,'SKILL.md'),a.doc+'second');
  assert.equal(a.run(...push).status,1);
  a.ok('sync','my-notes','--apply','--expect',a.ok('sync','my-notes').digest);
  a.ok(...push,'--apply','--expect',a.ok(...push).expect);
  assert.equal(b.run(...pull,'--apply','--expect',plan.expect).status,1);
  assert.equal(b.run(...push).status,1);
  const next = b.ok(...pull);
  b.put(join(b.home,'.agents/skills/my-notes/SKILL.md'),'local');
  assert.equal(b.run(...pull,'--apply','--expect',next.expect).status,1);
  assert.equal(readFileSync(join(entry.path,'SKILL.md'),'utf8'),a.doc);
  b.put(join(b.home,'.agents/skills/my-notes/SKILL.md'),a.doc);
  b.ok(...pull,'--apply','--expect',next.expect);
  assert.deepEqual(b.ok('doctor').findings,[]);
  for (const dir of ['.claude','.agents']) {
    assert.equal(readFileSync(join(b.home,dir,'skills/my-notes/SKILL.md'),'utf8'),a.doc+'second');
  }
  assert.equal(b.ok('history','my-notes').versions.length,2);
  assert.equal(b.ok(...push).changed,false);
});

test('私人 Git 拒絕非私人來源、不安全參數、跨範圍及分歧', t => {
  const a = fixture(t), b = fixture(t);
  const {path,git} = privateRepo(a.home);
  const scope = ['--project',a.project];
  const push = ['git-push','my-notes','--repo',path,...scope];
  a.ok('import',a.source,...scope,'--apply');
  for (const value of ['https://example.org/x/y','../repo','-bad/arg','file:///data']) {
    assert.equal(a.run('git-push','my-notes','--repo',value,...scope,'--channel','demo').status,2);
  }
  assert.equal(a.run(...push).status,2);
  assert.equal(a.run(...push,'--channel','../../demo').status,2);
  push.push('--channel','demo');
  a.ok(...push,'--apply','--expect',a.ok(...push).expect);
  assert.equal(git('branch','--list'),'skills/project-demo/my-notes');
  const pull = ['git-pull','my-notes','--repo',path,'--project',b.project,'--channel','demo'];
  b.ok(...pull,'--expect',b.ok(...pull).expect,'--apply');
  const item = b.ok('list').sources[0];
  for (const [f,dir,suffix] of [[a,a.source,'AA'],[b,item.path,'BB']]) {
    f.put(join(dir,'SKILL.md'),f.doc+suffix);
    const sync = ['sync','my-notes','--project',f.project];
    f.ok(...sync,'--apply','--expect',f.ok(...sync).digest);
  }
  a.ok(...push,'--apply','--expect',a.ok(...push).expect);
  assert.equal(b.run(...pull).status,1);
  assert.equal(readFileSync(join(item.path,'SKILL.md'),'utf8'),b.doc+'BB');
});

test('私人 Git 必須對應指定 GitHub 私人倉庫，拒絕公開、封存與轉址', async () => {
  const {privateId} = await import('../skills/custom-skills/bin/git-store.mjs');
  const info = {id:21,private:true,visibility:'private',archived:false,full_name:'Example/Skills'};
  assert.equal(privateId('example/skills',info),'github:21');
  for (const extra of [{private:false},{visibility:'internal'},{archived:true},{full_name:'other/skills'},{id:undefined}]) {
    assert.throws(()=>privateId('example/skills',{...info,...extra}),/私人倉庫/);
  }
});

test('私人 Git 首次綁定舊登記時補齊核准版本，能繼續推送與拉取', t => {
  const a = fixture(t), b = fixture(t);
  const {path} = privateRepo(a.home);
  for (const [f,action] of [[a,'git-push'],[b,'git-pull']]) {
    const {digest} = f.ok('import',f.source,'--apply');
    const config = join(f.home,'.agent-workflows/config.json');
    f.put(config,JSON.stringify(f.ok('list')));
    rmSync(join(f.home,'.agent-workflows/versions',digest),{recursive:true});
    const args = ['my-notes','--repo',path];
    f.ok(action,...args,'--expect',f.ok(action,...args).expect,'--apply');
    assert.deepEqual(f.ok('history','my-notes').versions,[{digest}]);
    assert.equal(f.ok('git-push',...args).changed,false);
    assert.equal(f.ok('git-pull',...args).changed,false);
    assert.deepEqual(f.ok('doctor').findings,[]);
  }
});

test('私人 Git 檢查倉庫與推送皆從隔離目錄啟動，倉庫轉為公開時中止', async t => {
  const {withStore} = await import('../skills/custom-skills/bin/git-store.mjs');
  const {default:child} = await import('node:child_process');
  const {syncBuiltinESMExports} = await import('node:module');
  const calls = [];
  const mock = t.mock.method(child,'spawnSync',(file,args,options)=>{
    calls.push([file,options.cwd]);
    const details = {id:21,private:calls.length===1,visibility:'private',archived:false,full_name:'example/skills'};
    return {status:0,stdout:file==='gh' ? JSON.stringify(details) : Buffer.alloc(0)};
  });
  syncBuiltinESMExports();
  try {
    assert.throws(()=>withStore('example/skills','refs/heads/skills/user/my-notes',r=>r.push({})),/私人倉庫/);
    assert.deepEqual(calls.map(c=>c[0]),['gh','git','git','gh']);
    const cwd = calls[1][1];
    assert.equal(dirname(cwd),realpathSync.native(tmpdir()));
    assert.ok(calls.every(c=>c[1]===cwd));
    assert.equal(existsSync(cwd),false);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('memory-check 不把空白、截斷或錯誤的歷史報告視為已完成', async t => {
  const {home,put} = fixture(t);
  const {checkup} = await import('../skills/custom-skills/bin/checkup.mjs');
  const file = join(home,'inventory.json');
  put(file,'{"records":[]}');
  const options = {home,file,days:7,apply:true};
  const saved = checkup(options);
  const path = join(home,'.agent-workflows/checkups',saved.report);
  for (const bad of ['', '{"action":', '{}',JSON.stringify({...saved,report:'wrong'})]) {
    put(path,bad);
    assert.throws(()=>checkup(options),/歷史報告/);
    assert.equal(readFileSync(path,'utf8'),bad);
  }
});

test('memory-check 依 UTC 週期產生去識別清單，期內不重複、不動記憶', async t => {
  const {home,put,ok,run} = fixture(t);
  const {createHash} = await import('node:crypto');
  const file = join(home,'inventory.json'), root = join(home,'projects');
  const records = ['worktree-setup.md','worktree-port.md','other.md'].map(name=>({
    project:'PRIVATE',file:name,status:'待確認',skillsMatching:[],
    sha256:createHash('sha256').update('original').digest('hex'),
  }));
  put(file,JSON.stringify({records}));
  const dir = join(root,'PRIVATE/memory');
  put(join(dir,records[0].file),'original');
  put(join(dir,records[1].file),'PRIVATE edit');
  put(join(dir,'extra.md'),'PRIVATE');
  const args = ['memory-check',file,'--memory-root',root,'--days','7'];
  assert.equal(run(...args,'--watch').status,2);
  assert.equal(run('memory-check',file,'--days','0').status,2);
  const preview = ok(...args);
  assert.equal(preview.due,true);
  assert.equal(existsSync(join(home,'.agent-workflows/checkups')),false);
  const saved = ok(...args,'--apply');
  assert.equal(saved.written,true);
  assert.deepEqual(saved.drift,{changed:[2],missing:[3],unverified:[],added:1});
  assert.equal(saved.suggestions.length,1);
  assert.doesNotMatch(JSON.stringify(saved),/PRIVATE|extra.md|setup.md/);
  const path = join(home,'.agent-workflows/checkups',saved.report);
  const report = readFileSync(path,'utf8');
  assert.doesNotMatch(report,/PRIVATE|extra.md|setup.md/);
  assert.equal(ok(...args,'--apply').written,false);
  assert.equal(readFileSync(path,'utf8'),report);
  assert.equal(readFileSync(join(dir,records[1].file),'utf8'),'PRIVATE edit');
  const {checkup} = await import('../skills/custom-skills/bin/checkup.mjs');
  const next = checkup({home,file,root,days:7,apply:true,now:Date.parse(saved.next)});
  assert.equal(next.written,true);
  assert.notEqual(next.report,saved.report);
  assert.equal(existsSync(join(home,'.agent-workflows/config.json')),false);
});

test('memory-check 不跟隨清單夾帶的外部路徑，未指定記憶根只讀清單', t => {
  const {home,put,ok,run} = fixture(t);
  const file = join(home,'inventory.json');
  const row = {project:'../PRIVATE',file:'note.md',status:'待確認',skillsMatching:[]};
  put(file,JSON.stringify({records:[row]}));
  assert.equal(ok('memory-check',file).drift,null);
  const bad = run('memory-check',file,'--memory-root',home,'--apply');
  assert.equal(bad.status,2);
  assert.doesNotMatch(bad.stderr+bad.stdout,/PRIVATE/);
  row.project='p';
  put(file,JSON.stringify({records:[row]}));
  const outside = join(home,'outside');
  mkdirSync(outside);
  symlinkSync(outside,join(home,'p'),process.platform==='win32'?'junction':'dir');
  assert.equal(run('memory-check',file,'--memory-root',home,'--apply').status,2);
});
test('私人歷史依範圍隔離，可在來源遺失時按版本還原並攔截竄改', t => {
  const {home,project,source,doc,run,ok,put} = fixture(t);
  const first = ok('import',source,'--apply').digest;
  ok('enable','my-notes','--apply');
  put(join(source,'SKILL.md'),doc+'new');
  const second = ok('sync','my-notes').digest;
  const archive = join(home,'.agent-workflows/versions',first);
  const before = ok('list');
  put(join(archive,'SKILL.md'),doc+'corrupt');
  assert.equal(run('sync','my-notes','--expect',second,'--apply').status,1);
  assert.deepEqual(ok('list'),before);
  for (const dir of ['.claude','.agents']) {
    assert.equal(readFileSync(join(home,dir,'skills/my-notes/SKILL.md'),'utf8'),doc);
  }
  rmSync(archive,{recursive:true});
  ok('sync','my-notes','--expect',second,'--apply');
  ok('import',source,'--project',project,'--apply');
  assert.deepEqual(ok('history','my-notes').versions.map(v => v.digest),[first,second]);
  assert.equal(run('rollback','my-notes','--version',first,'--project',project,'--apply').status,1);
  rmSync(source,{recursive:true});
  const back = ['rollback','my-notes','--version',first,'--agent','claude'];
  assert.deepEqual(ok(...back).changes,['claude']);
  ok(...back,'--apply');
  assert.equal(readFileSync(join(home,'.claude/skills/my-notes/SKILL.md'),'utf8'),doc);
  assert.equal(readFileSync(join(home,'.agents/skills/my-notes/SKILL.md'),'utf8'),doc+'new');
  put(join(home,'.agent-workflows/versions',first,'SKILL.md'),doc+'tampered');
  assert.equal(run('rollback','my-notes','--version',first,'--apply').status,1);
  assert.equal(readFileSync(join(home,'.agents/skills/my-notes/SKILL.md'),'utf8'),doc+'new');
});

test('本機 Git 來源比對指定提交，拒絕未提交的變更與額外文件', t => {
  const {source,doc,run,ok,put} = fixture(t);
  const git = (...args) => {
    const r = spawnSync('git',args,{cwd:dirname(source),encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    return r.stdout.trim();
  };
  git('init','-q');
  git('config','core.autocrlf','false');
  git('add','my-notes');
  git('-c','user.email=test@example.invalid','-c','user.name=test','commit','-qm','fixture');
  const id = git('rev-parse','HEAD');
  const args = ['--git-commit',id];
  assert.equal(run('import',source,'--git-commit','HEAD','--apply').status,2);
  ok('import',source,...args,'--apply');
  assert.equal(ok('history','my-notes').versions[0].commit,id);
  put(join(source,'SKILL.md'),doc+'dirty');
  assert.equal(run('sync','my-notes',...args).status,1);
  assert.equal(run('sync','my-notes').status,1);
  put(join(source,'SKILL.md'),doc);
  put(join(source,'references/new.md'),'new');
  assert.equal(run('sync','my-notes',...args).status,1);
});

test('同名技能預覽清楚區分使用者與專案目標', t => {
  const {home,source,project,ok} = fixture(t);
  for (const scope of [[],['--project',project]]) {
    const options = [...scope,'--agent','codex'];
    for (const result of [ok('import',source,...options),ok('import',source,...options,'--apply')]) {
      assert.equal(result.project,scope[1] ?? null);
      assert.deepEqual(result.agents,['codex']);
    }
    const preview = ok('enable','my-notes',...options);
    assert.equal(preview.project,scope[1] ?? null);
    assert.deepEqual(preview.targets,[{agent:'codex',target:join(scope[1] ?? home,'.agents/skills/my-notes')}]);
  }
});

test('來源預設停用，預覽不寫入，登記只保存來源資訊', t => {
  const {home,source,ok,run} = fixture(t);
  const config = join(home,'.agent-workflows/config.json');
  assert.deepEqual(ok('list').sources,[]);
  assert.equal(ok('import',source).preview,true);
  assert.equal(existsSync(config),false);
  ok('import',source,'--apply');
  assert.doesNotMatch(readFileSync(config,'utf8'),/依文件操作/);
  const data = ok('list');
  assert.deepEqual(data.sources[0].enabled,[]);
  data.sources[0].note = 'PRIVATE';
  data.sources[0].installed.extra = 'PRIVATE';
  writeFileSync(config,JSON.stringify(data));
  assert.doesNotMatch(JSON.stringify(ok('list')),/PRIVATE/);
  for (const dir of ['.agents','.claude']) assert.equal(existsSync(join(home,dir)),false);
  assert.notEqual(run('enable','my-notes','--project',home,'--apply').status,0);
});

test('驗證拒絕控制欄位、機密、非文件及來源連結，不回顯內容', t => {
  const {home,source,doc,ok,run,put} = fixture(t);
  assert.equal(ok('validate',source).name,'my-notes');
  for (const text of [doc.replace('my-notes','other'),doc.replace('description:', 'hooks: PRIVATE\ndescription:'),
    doc+'\npassword = PRIVATE',doc+'\n執行 !`PRIVATE`',doc+'\n-----BEGIN PRIVATE KEY-----',doc+'\n[外部](../PRIVATE.md)']) {
    put(join(source,'SKILL.md'),text);
    const result = run('import',source,'--apply');
    assert.equal(result.status,2);
    assert.doesNotMatch(result.stderr+result.stdout,/PRIVATE/);
  }
  put(join(source,'SKILL.md'),doc);
  const outside = join(home,'outside');
  mkdirSync(outside);
  symlinkSync(outside,join(source,'references'),process.platform==='win32'?'junction':'dir');
  assert.equal(run('validate',source).status,2);
  put(join(source,'run.js'),'throw Error()');
  assert.equal(run('validate',source).status,2);
});

test('雙端安裝、更新及個別停用保留來源，未授權變動阻擋整批', t => {
  const {home,source,doc,ok,run,put} = fixture(t);
  const paths = ['.claude','.agents'].map(dir => join(home,dir,'skills/my-notes/SKILL.md'));
  put(join(source,'references/demo.md'),'demo');
  ok('import',source,'--apply');
  ok('enable','my-notes');
  assert.equal(existsSync(paths[0]),false);
  ok('enable','my-notes','--apply');
  for(const file of paths) {
    assert.equal(readFileSync(file,'utf8'),doc);
    assert.equal(readFileSync(join(dirname(file),'references/demo.md'),'utf8'),'demo');
  }
  put(join(source,'SKILL.md'),doc+'changed');
  const approved = ok('sync','my-notes').digest;
  put(paths[1],'local');
  assert.equal(run('sync','my-notes','--expect',approved,'--apply').status,1);
  assert.equal(readFileSync(paths[0],'utf8'),doc);
  assert.equal(run('disable','my-notes','--apply').status,1);
  put(paths[1],doc);
  const before = ok('list');
  put(join(source,'SKILL.md'),doc+'after preview');
  assert.equal(run('sync','my-notes','--apply').status,1);
  assert.equal(run('sync','my-notes','--expect',approved,'--apply').status,1);
  assert.deepEqual(ok('list'),before);
  for (const path of paths) assert.equal(readFileSync(path,'utf8'),doc);
  put(join(source,'SKILL.md'),doc+'changed');
  ok('sync','my-notes','--expect',approved,'--apply');
  assert.equal(readFileSync(paths[1],'utf8'),doc+'changed');
  ok('disable','my-notes','--agent','claude','--apply');
  assert.equal(existsSync(paths[0]),false);
  assert.equal(existsSync(paths[1]),true);
  ok('sync','my-notes','--expect',approved,'--apply');
  assert.equal(existsSync(paths[0]),false);
  assert.equal(existsSync(source),true);
});

test('專案與代理範圍分離，預設技能、既有檔案及連結不得覆蓋', t => {
  const {home,source,project,doc,put,ok,run} = fixture(t);
  const core = join(home,'delivery-review');
  put(join(core,'SKILL.md'),doc.replace('my-notes','delivery-review'));
  assert.equal(run('import',core,'--apply').status,1);
  const scope = ['--project',project,'--agent','codex','--apply'];
  ok('import',source,...scope);
  assert.equal(run('enable','my-notes','--apply').status,2);
  assert.equal(run('enable','my-notes','--project',project,'--agent','claude','--apply').status,2);
  ok('enable','my-notes',...scope);
  assert.equal(existsSync(join(project,'.agents/skills/my-notes/SKILL.md')),true);
  assert.equal(existsSync(join(home,'.agents')),false);
  assert.equal(existsSync(join(project,'.claude')),false);
  const other = join(home,'other');
  mkdirSync(other);
  const local = join(other,'.agents/skills/my-notes/SKILL.md');
  put(local,'local');
  ok('import',source,'--project',other,'--apply');
  assert.equal(run('enable','my-notes','--project',other,'--apply').status,1);
  assert.equal(readFileSync(local,'utf8'),'local');
  assert.equal(existsSync(join(other,'.claude')),false);
  symlinkSync(project,join(other,'.claude'),process.platform==='win32'?'junction':'dir');
  assert.notEqual(run('enable','my-notes','--project',other,'--agent','claude','--apply').status,0);
  assert.equal(existsSync(join(project,'skills')),false);
});

test('來源消失仍能停用，拒絕未確認變更和會話同名衝突', t => {
  const {home,source,doc,put,run,ok} = fixture(t);
  const list = join(home,'session.txt');
  put(list,'$external:my-notes');
  ok('import',source,'--apply');
  assert.equal(run('enable','my-notes','--codex-available',list,'--apply').status,1);
  assert.equal(existsSync(join(home,'.claude')),false);
  put(join(source,'SKILL.md'),doc+'extra');
  assert.equal(run('enable','my-notes','--apply').status,1);
  const approved = ok('sync','my-notes').digest;
  ok('sync','my-notes','--expect',approved,'--apply');
  ok('enable','my-notes','--apply');
  rmSync(source,{recursive:true});
  ok('disable','my-notes','--apply');
  assert.deepEqual(ok('list').sources[0].enabled,[]);
});

test('設定寫入失敗時兩端回復原始內容', async t => {
  const {home,source,doc,put,ok} = fixture(t);
  const {publish} = await import('../skills/custom-skills/bin/publish.mjs');
  ok('import',source,'--apply');
  ok('enable','my-notes','--apply');
  const data = ok('list');
  put(join(source,'SKILL.md'),doc+'extra');
  assert.throws(() => publish({expect:ok('sync','my-notes').digest,action:'sync',home,project:null,selected:['claude','codex'],
    existing:data.sources[0],data,apply:true,available:{claude:[],codex:[]},
    save(){ throw new Error('simulated'); }}),/simulated/);
  for (const dir of ['.agents','.claude']) {
    assert.equal(readFileSync(join(home,dir,'skills/my-notes/SKILL.md'),'utf8'),doc);
  }
});

test('直接安裝只提供管理技能，兩端都可以驗證和選擇性載入範例', t => {
  const {home} = fixture(t);
  const installer = fileURLToPath(new URL('../scripts/install.mjs',import.meta.url));
  const example = fileURLToPath(new URL('../custom-skills/examples/example-workflow',import.meta.url));
  const result = spawnSync(process.execPath,[installer,'--install-root',home],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const repo = privateRepo(home);
  for (const dir of ['.claude','.agents']) {
    const root = join(home,dir,'skills');
    assert.equal(existsSync(join(root,'example-workflow')),false);
    assert.equal(existsSync(join(root,'skill-template')),false);
    const installed = installedCli(root);
    const call = (...args) => {
      const r = spawnSync(process.execPath,[installed,'custom-skills',...args,'--home',home],{encoding:'utf8'});
      assert.equal(r.status,0,r.stderr);
      return JSON.parse(r.stdout);
    };
    call('validate',example);
    if (dir === '.claude') call('import',example,'--apply');
    call('enable','example-workflow','--agent',dir === '.agents'?'codex':'claude','--apply');
    assert.equal(existsSync(join(root,'example-workflow/SKILL.md')),true);
    assert.deepEqual(call('doctor').findings,[]);
    const inventory = join(home,'inventory.json');
    writeFileSync(inventory,'{"records":[]}');
    assert.deepEqual(call('suggest',inventory).suggestions,[]);
    const initial = dir === '.claude';
    assert.equal(call('memory-check',inventory,'--apply').written,initial);
    const gitArgs = [initial?'git-push':'git-pull','example-workflow','--repo',repo.path];
    const plan = call(...gitArgs);
    assert.equal(plan.changed,initial);
    call(...gitArgs,'--expect',plan.expect,'--apply');
    const file = join(home,dir+'-backup.json');
    const {digest} = call('backup',file);
    call('backup',file,'--expect',digest,'--apply');
    const other = fixture(t);
    const result = spawnSync(process.execPath,[installed,'custom-skills','restore',file,'--home',other.home,
      '--expect',digest,'--apply'],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    assert.equal(existsSync(join(other.home,dir,'skills/example-workflow/SKILL.md')),true);
  }
});
