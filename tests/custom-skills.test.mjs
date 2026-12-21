import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../skills/custom-skills/bin/custom-skills.mjs',import.meta.url));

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
  const run = (...args) => spawnSync(process.execPath,[cli,...args,'--home',home],{cwd:project,encoding:'utf8'});
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  return {home,project,source,doc,put,run,ok};
}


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
  for (const dir of ['.claude','.agents']) {
    const root = join(home,dir,'skills');
    assert.equal(existsSync(join(root,'example-workflow')),false);
    assert.equal(existsSync(join(root,'skill-template')),false);
    const installed = join(root,'custom-skills/bin/custom-skills.mjs');
    const call = (...args) => {
      const r = spawnSync(process.execPath,[installed,...args,'--home',home],{encoding:'utf8'});
      assert.equal(r.status,0,r.stderr);
    };
    call('validate',example);
    if (dir === '.claude') call('import',example,'--apply');
    call('enable','example-workflow','--agent',dir === '.agents'?'codex':'claude','--apply');
    assert.equal(existsSync(join(root,'example-workflow/SKILL.md')),true);
  }
});
