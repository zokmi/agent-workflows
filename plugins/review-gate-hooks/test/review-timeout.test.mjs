import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync,writeFileSync} from 'node:fs';
import {fixture} from '../../../tests/delivery-fixture.mjs';
import {digest} from '../../../skills/delivery-review/bin/delivery-tree.mjs';
const runner=()=>import('../hooks/lib/review-runner.mjs');

/** 以受控 Node 子程序模擬工作程序各種結束狀態。 */
async function simulate(code,limit=4000){
  const {supervise}=await runner();
  const outcome=await supervise('commit',JSON.stringify({tool_input:{command:'git commit'}}),
    {args:['-e',code],limit});
  assert.equal(outcome.decision,'deny');
  assert.doesNotMatch(JSON.stringify(outcome),/PRIVATE/);
  return outcome;
}
test('B03 Git 子程序限制可中止卡住的命令',async()=>{
  const {boundedGit}=await import('../hooks/lib/verification.mjs');
  assert.throws(()=>boundedGit([],{},performance.now()+100,process.execPath,
    ['-e','setInterval(()=>{},1000)']),e=>e.reason==='verification-timeout');
});
test('B04 整體預算用盡即拒絕',async()=>{
  const start=performance.now();
  await simulate('setInterval(()=>{},1000)',150);
  assert.ok(performance.now()-start<5000);
});
test('B05 不足一毫秒不啟動 Git',async()=>{
  const {gitTimeout}=await import('../hooks/lib/verification.mjs');
  assert.throws(()=>gitTimeout(100.7,100),e=>e.reason==='verification-timeout');
  assert.equal(gitTimeout(10000,0),5000);
  assert.equal(gitTimeout(67,10),57);
});
test('B06 無法啟動',async()=>{
  const {supervise}=await runner();
  assert.equal((await supervise('commit','{}',{exe:'missing-review-node'})).decision,'deny');
});
for(const [label,code] of [
  ['B07 崩潰','process.exit(3)'],
  ['B08 空輸出','process.exit(0)'],
  ['B09 非 JSON','console.log("PRIVATE")'],
  ['B10 未知決策','console.log(JSON.stringify({decision:"allow"}))'],
  ['B11 未處理例外','throw Error("PRIVATE")'],
  ['B19 成功回覆逾時','setTimeout(()=>console.log(JSON.stringify({decision:"pass"})),1500)'],
]){
  test(label,()=>simulate(code,label.startsWith('B19')?120:4000));
}

/** 直接呼叫 Hook，驗證對外輸出的唯一決策。 */
function invoke(name,input){
  const file=fileURLToPath(new URL('../hooks/'+name+'.mjs',import.meta.url));
  const r=spawnSync(process.execPath,[file],{input:JSON.stringify(input),encoding:'utf8',timeout:15000});
  assert.equal(r.status,0,r.stderr);
  return r.stdout?JSON.parse(r.stdout).hookSpecificOutput.permissionDecision:'pass';
}
test('實際 Git 及舊對話不掩蓋失效證據',async t=>{
  const f=fixture(t);
  const log=f.outside('log',JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'Skill',input:{skill:'code-review'}}]}}));
  const call=(command,tool_name='Bash',codex=false)=>invoke(command.includes('push')?'push-review-guard':'commit-review-gate',
    {cwd:f.cwd,transcript_path:log,tool_name,tool_input:{command},codex});
  await t.test('B15 非目標命令',()=>assert.equal(call('git status'),'pass'));
  await t.test('B16 試跑',()=>assert.equal(call('git push --dry-run origin HEAD','Bash',true),'pass'));
  f.git('switch','-c','feature/check');
  await t.test('B14 Codex 功能分支無證據',()=>assert.equal(call('git commit','Bash',true),'deny'));
  f.git('switch','dev');
  f.save();
  await t.test('B01 正常提交',()=>assert.equal(call('git commit -m ok'),'pass'));
  await t.test('B02 正常推送',()=>assert.equal(call('git push origin HEAD'),'pass'));
  await t.test('B17 混合提交命令不得漏審',()=>assert.equal(call('git commit && git status'),'deny'));
  const {checksum,...body}=JSON.parse(readFileSync(f.evidence));
  body.expires=1;
  writeFileSync(f.evidence,JSON.stringify({...body,checksum:digest(body)}));
  await t.test('B12 過期不得回退',()=>assert.equal(call('git push origin HEAD'),'deny'));
  writeFileSync(f.evidence,'{');
  await t.test('B13 損壞不得回退',()=>assert.equal(call('git commit'),'deny'));
  await t.test('B18 兩種命令介面',()=>{
    for(const tool of ['Bash','PowerShell'])assert.equal(call('git push origin HEAD',tool),'deny');
  });
});
test('B20 宿主契約模擬，工作程序中斷時限內拒絕',async()=>{
  const {supervise}=await runner();
  const config=JSON.parse(readFileSync(new URL('../hooks/hooks.json',import.meta.url)));
  for(const group of config.hooks.PreToolUse){
    for(const hook of group.hooks.slice(1))assert.equal(hook.timeout,15);
  }
  const start=performance.now();
  const r=await supervise('push','{}',{args:['-e','process.kill(process.pid)']});
  assert.equal(r.decision,'deny');
  assert.ok(performance.now()-start<15000);
});
