import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

/** 透過注入的暫存根目錄測試別名，不改變其他測試的環境。 */
async function create(...args) {
  return (await import('./helpers/temp-directory.mjs')).createTempDirectory(...args);
}

for(const [i,prefix] of ['plain-','測試-','with space '].entries()){
  test('C0'+(i+1)+' 建立 '+prefix,async t=>{
    const dir=await create(t,prefix);
    assert.equal(dirname(dir),realpathSync.native(tmpdir()));
    assert.ok(basename(dir).startsWith(prefix));
  });
}
test('C04 Windows 短路徑', {skip:process.platform!=='win32'},async t=>{
  const root=await create(t,'long directory name ');
  const short=execFileSync('cmd.exe',['/d','/c','for %I in ("%AW_TEMP%") do @echo %~sI'],
    {windowsVerbatimArguments:true,env:{...process.env,AW_TEMP:root},encoding:'utf8'}).trim();
  if(!short.includes('~')||!existsSync(short))return t.skip('未提供 8.3 別名');
  const name=await create(t,'short-',short);
  assert.equal(dirname(name),root);
});
for(const [id,type] of [['C05','junction'],['C06','dir']]){
  test(id+' 解析目錄連結 '+type,{skip:type==='junction'&&process.platform!=='win32'},async t=>{
    const parent=await create(t,'parent-'), root=await create(t,'root-');
    const alias=join(parent,'alias');
    try{symlinkSync(root,alias,type);}catch(e){
      if(e.code==='EPERM'&&type==='dir')return t.skip('無建立符號連結權限');
      throw e;
    }
    assert.equal(dirname(await create(t,'child-',alias)),root);
  });
}
test('C07 相同前綴並行建立',async t=>{
  const dirs=await Promise.all(Array.from({length:8},()=>create(t,'same-')));
  assert.equal(new Set(dirs).size,8);
});
for(const fail of [false,true]){
  test(fail?'C09 測試拋錯仍執行清理':'C08 完成時清理',async()=>{
    let cleanup;
    const dir=await create({after(fn){cleanup=fn;}},'cleanup-');
    try{
      writeFileSync(join(dir,'child'),'test');
      if(fail)throw Error('fixture');
    }catch(e){assert.equal(e.message,'fixture');}finally{cleanup();}
    assert.ok(!existsSync(dir));
  });
}
test('C10 目標被替換為連結時保留外部檔案',async t=>{
  const root=await create(t,'replacement-');
  const safe=await create(t,'keep-');
  let cleanup;
  const dir=await create({after(fn){cleanup=fn;}},'child-',root);
  writeFileSync(join(safe,'keep'),'test');
  renameSync(dir,dir+'.old');
  symlinkSync(safe,dir,'junction');
  try{assert.throws(cleanup);assert.ok(existsSync(join(safe,'keep')));}
  finally{unlinkSync(dir);}
});
test('C11 拒絕路徑穿越與無效前綴',async t=>{
  for(const name of ['../x','..\\x','x/y','C:bad','','\0'])await assert.rejects(create(t,name),/前綴/);
});
test('C12 實體根與別名可並存',async t=>{
  const root=await create(t,'path-');
  assert.equal(realpathSync.native(root),root);
  assert.ok(existsSync(await create(t,'with space ',root)));
});
