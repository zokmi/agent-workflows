import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {cpSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createTempDirectory} from '../../../tests/helpers/temp-directory.mjs';
import {fixture} from '../../../tests/delivery-fixture.mjs';
import {digest} from '../../../skills/delivery-review/bin/delivery-tree.mjs';
import {missingReviews} from '../hooks/commit-review-gate.mjs';
import {missingPushReviews} from '../hooks/push-review-guard.mjs';
import {supervise} from '../hooks/lib/review-runner.mjs';

const hooks=fileURLToPath(new URL('../hooks/',import.meta.url));
const entries={commit:'commit-review-gate.mjs',push:'push-review-guard.mjs'};
const shells=['Bash','PowerShell'];
const commands=['git status','git status -s','git status -sb','git status --short',
  'git status --porcelain','git status --branch','git --version','git branch --show-current',
  'git rev-parse HEAD','git diff --stat','git diff --cached --stat','git diff --check'];
const other=['git commit','git push origin HEAD','git status && git commit','git status ; git push',
  'git status\ngit commit','& git commit','git.exe push','git -C x status','git -c x=y status',
  'SKIP_REVIEW_GATE=1 git commit','git status $(git push)','git "status"','git status | git push',
  'git st','git push --dry-run origin HEAD','npm test'];
const input=(command,tool_name='Bash')=>({tool_name,tool_input:{command}});
const classifier=()=>import('../hooks/lib/review-input.mjs');

/** 只執行 Hook，從不執行待判定的命令文字。 */
function invoke(kind,data,{root=hooks,preload,env=process.env}={}){
  const args=preload?['--require',preload]:[];
  const result=spawnSync(process.execPath,[...args,join(root,entries[kind])],{
    input:typeof data==='string'?data:JSON.stringify(data),encoding:'utf8',timeout:15000,env,
  });
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stderr,'');
  return result.stdout?JSON.parse(result.stdout).hookSpecificOutput.permissionDecision:'pass';
}

/** 在測試程序觀測實際啟動、Git 與審查資料讀取，不在產品提供略過旗標。 */
function probe(t){
  const dir=createTempDirectory(t,'hook-probe-');
  const preload=join(dir,'probe.cjs');
  writeFileSync(preload,[
    "const cp=require('node:child_process'),fs=require('node:fs');",
    "for(const [mod,key] of [[cp,'spawn'],[cp,'execFileSync'],[cp,'spawnSync'],[fs,'readFileSync'],[fs,'existsSync']]){",
    " const orig=mod[key];mod[key]=function(path,...args){",
    " if(mod===cp||String(path).includes('probe-log')||String(path).endsWith('delivery-review.json'))process.stderr.write(key);",
    " return orig.call(this,path,...args);};}",
    "require('node:module').syncBuiltinESMExports();",
  ].join('\n'));
  return preload;
}
for(const [i,command] of commands.entries()){
  test('A'+String(i+1).padStart(2,'0')+' '+command,t=>{
    const preload=probe(t);
    for(const tool of shells)for(const kind of Object.keys(entries)){
      assert.equal(invoke(kind,{...input(command,tool),transcript_path:'probe-log'},{preload}),'pass');
    }
  });
}
for(const [i,command] of other.entries()){
  test('B'+String(i+1).padStart(2,'0')+' 完整流程 '+command.replace('\n',' '),async()=>{
    const {isSimpleQuery}=await classifier();
    for(const tool of shells)assert.equal(isSimpleQuery(input(command,tool)),false);
  });
}
for(const [i,data] of ['', '{','{}','{"tool_input":{}}',input(42),JSON.stringify(input('git status'))+' '.repeat(8*1024*1024)].entries()){
  test('C0'+(i+1)+' 不合法輸入',()=>assert.equal(invoke('commit',data),'deny'));
}
test('C07 長指令不走快速判定',async()=>{
  assert.equal((await classifier()).isSimpleQuery(input('git status'+' '.repeat(247))),false);
});
test('C08 缺少或未知工具保留完整流程',async()=>{
  const {isSimpleQuery}=await classifier();
  for(const tool of ['unknown',null,42,'bash'])assert.equal(isSimpleQuery(input('git status',tool)),false);
  assert.equal(isSimpleQuery({tool_input:{command:'git status'}}),false);
});
test('C09 未知 Hook 類型拒絕',async()=>{
  const {parseInput}=await classifier();
  assert.throws(()=>parseInput('invalid',JSON.stringify(input('git status'))));
});
test('C10 交叉核對失敗不得放行',async()=>{
  const {isSimpleQuery}=await classifier();
  assert.throws(()=>isSimpleQuery(input('git status'),()=>{throw Error('parser');}),/parser/);
  for(const action of ['commit','push']){
    assert.equal(isSimpleQuery(input('git status'),(_,kind)=>kind===action?[{}]:[]),false);
  }
});
test('C11 輸入未結束仍在宿主預算內拒絕',async()=>{
  const child=spawn(process.execPath,[join(hooks,entries.push)],{timeout:15000,windowsHide:true});
  let output='';
  child.stdout.on('data',data=>output+=data);
  child.stdin.write(JSON.stringify(input('git status')));
  const status=await new Promise((resolve,reject)=>{child.on('close',resolve);child.on('error',reject);});
  assert.equal(status,0);
  assert.equal(JSON.parse(output).hookSpecificOutput.permissionDecision,'deny');
});
test('C12 缺少工作程序或相依入口不可快速通過',t=>{
  const root=join(createTempDirectory(t,'hook-copy-'),'hooks');
  cpSync(hooks,root,{recursive:true});
  for(const path of ['lib/review-worker.mjs',entries.push]){
    const file=join(root,path);
    renameSync(file,file+'.old');
    assert.equal(invoke('commit',input('git status'),{root}),'deny');
    renameSync(file+'.old',file);
  }
});
for(const [i,[key,name]] of Object.entries({codeReview:'code-review',securityReview:'security-review',isoReview:'iso27001-secure-code-review'}).entries()){
  test('D0'+(i+1)+' 缺少 '+name,()=>assert.deepEqual(missingReviews('feature/test',
    {sawEdit:true,codeReview:true,securityReview:true,isoReview:true,[key]:false}),[name]));
}
test('D04 hotfix 必審',()=>assert.deepEqual(missingPushReviews('hotfix/test',{codeReview:true}),['security-review']));
test('真實隔離倉庫的阻擋決策',async t=>{
  const f=fixture(t);
  const call=(kind,command)=>invoke(kind,{...input(command),codex:true,cwd:f.cwd},{env:f.env});
  const commit=()=>call('commit','git commit');
  const push=()=>call('push','git push origin HEAD');
  await t.test('D05 Codex 無證據',()=>assert.equal(push(),'deny'));
  f.save();
  const original=readFileSync(f.evidence);
  const {checksum,...body}=JSON.parse(original);
  await t.test('D06 過期',()=>{
    body.expires=1;
    writeFileSync(f.evidence,JSON.stringify({...body,checksum:digest(body)}));
    assert.equal(commit(),'deny');
  });
  await t.test('D07 損壞',()=>{
    writeFileSync(f.evidence,'{');
    assert.equal(push(),'deny');
  });
  writeFileSync(f.evidence,original);
  await t.test('D11 來源不符',()=>assert.equal(call('push','git push origin other'),'ask'));
  f.write('file','change');
  await t.test('D08 指紋不符',()=>assert.equal(commit(),'deny'));
  f.save();
  await t.test('D09 索引不完整',()=>assert.equal(commit(),'deny'));
  f.git('add','file');
  f.save();
  await t.test('D10 HEAD 尚未包含交付樹',()=>assert.equal(push(),'deny'));
  const next=f.git('commit-tree','HEAD^{tree}','-p','main','-m','empty');
  f.git('update-ref','refs/heads/main',next);
  await t.test('D12 目標前進不得自動沿用',()=>assert.equal(commit(),'deny'));
});
for(const [id,options] of [
  ['D13 無法啟動',{exe:'missing-hook-node'}],
  ['D14 輸出損壞',{args:['-e','console.log("broken")']}],
  ['D16 工作程序逾時',{args:['-e','setInterval(()=>{},1000)'],limit:150}],
]){
  test(id,async()=>assert.equal((await supervise('push',JSON.stringify(input('git push')),options)).decision,'deny'));
}
test('D15 Git 逾時仍阻擋',async()=>{
  const {boundedGit}=await import('../hooks/lib/verification.mjs');
  assert.throws(()=>boundedGit(['-e','setInterval(()=>{},1000)'],{},performance.now()+150,process.execPath),
    err=>err.reason==='verification-timeout');
});
for(const [id,platform,major] of [['E01','win32',20],['E02','win32',24],['E03','linux',20],['E04','linux',24]]){
  if(process.platform===platform&&Number(process.versions.node.split('.')[0])===major){
    test(id+' '+platform+' Node '+major,t=>assert.equal(invoke('commit',input('git status'),{preload:probe(t)}),'pass'));
  }
}
test('E05 不啟動工作程序',t=>assert.equal(invoke('push',input('git status'),{preload:probe(t)}),'pass'));
test('E06 不讀取證據、對話或啟動 Git',t=>{
  assert.equal(invoke('commit',{...input('git status','PowerShell'),transcript_path:'probe-log'},{preload:probe(t)}),'pass');
});
test('E07 快速判定與完整工作程序結果一致',async()=>{
  const {isSimpleQuery}=await classifier();
  for(const command of commands)for(const tool of shells){
    const data=input(command,tool);
    assert.equal(isSimpleQuery(data),true);
    for(const kind of Object.keys(entries)){
      assert.equal((await supervise(kind,JSON.stringify(data))).decision,'pass');
    }
  }
});
test('E08 重複核對不保留跨次狀態',async()=>{
  const {isSimpleQuery}=await classifier();
  const handles=process.getActiveResourcesInfo();
  for(let i=0;i<1000;i++){
    assert.equal(isSimpleQuery(input(commands[i%commands.length])),true);
    assert.equal(isSimpleQuery(input(other[i%other.length])),false);
  }
  assert.deepEqual(process.getActiveResourcesInfo(),handles);
});

// 模擬模組尚未完成初始化，避免事件迴圈提早結束而無拒絕決策。
test('工作模組初始化停滯不得靜默通過',t=>{
  const root=join(createTempDirectory(t,'hook-blocked-'),'hooks');
  cpSync(hooks,root,{recursive:true});
  writeFileSync(join(root,'lib/review-worker.mjs'),'await new Promise(()=>{});');
  assert.equal(invoke('push',input('git status'),{root}),'deny');
});

test('查詢前後夾帶其他語法、換行或不可見字元均須完整判定',async()=>{
  const {isSimpleQuery}=await classifier();
  for(const text of [' ', '\r','\n','\0','\t','\u200b',';git push','| git commit','> file','&& git push']){
    for(const command of commands)for(const tool of shells){
      assert.equal(isSimpleQuery(input(text+command,tool)),false);
      assert.equal(isSimpleQuery(input(command+text,tool)),false);
    }
  }
});
