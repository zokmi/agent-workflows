import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync,writeFileSync} from 'node:fs';
import {fixture} from './delivery-fixture.mjs';
import {digest} from '../skills/delivery-review/bin/delivery-tree.mjs';

/** 僅接受固定欄位，避免資料洩漏或因未解析 JSON 而誤判成功。 */
function explain(f,status,...extra){
  const r=f.run('--verify','--explain',...extra);
  assert.equal(r.status,status,r.stderr+r.stdout);
  const body=JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(body).sort(),['commitReady','next','pushReady','reasons','status','verified']);
  assert.doesNotMatch(r.stdout+r.stderr,/PRIVATE|team:reader|[a-f0-9]{40}|[\\/]/i);
  return body;
}

test('精確驗證與唯讀說明',async t=>{
  const f=fixture(t);
  const {git,ok,write,proof,evidence,run}=f;
  await t.test('A04 缺少紀錄',()=>assert.deepEqual(explain(f,1).reasons,['evidence-missing']));
  ok('--expect',ok().fingerprint,'--record',proof);
  await t.test('A01 舊版精確驗證不推論就緒狀態',()=>{
    const r=explain(f,0);
    assert.equal(r.verified,true);
    assert.equal(r.commitReady,null);
    assert.equal(r.pushReady,null);
  });
  write('file','PRIVATE');
  f.save();
  await t.test('A17 部分暫存不可提交',()=>{
    assert.equal(explain(f,1).commitReady,false);
    assert.equal(run('--verify').status,1);
  });
  git('add','file');
  f.save();
  const bytes=readFileSync(evidence);
  const {checksum,...body}=JSON.parse(bytes);
  await t.test('A02 v2 有效',()=>assert.equal(explain(f,0).verified,true));
  await t.test('A18 未提交內容不可推送',()=>assert.equal(explain(f,0).pushReady,false));
  for(const [label,change,reason='invalid-evidence'] of [
    ['A05 損壞 JSON',()=>'{PRIVATE'],
    ['A06 未知版本',()=>JSON.stringify({...body,schemaVersion:99})],
    ['A07 錯誤校驗碼',()=>JSON.stringify({...body,checksum:'0'.repeat(64)})],
    ['A08 過期',()=>{const data={...body,expires:1};return JSON.stringify({...data,checksum:digest(data)});},'evidence-expired'],
    ['A19 機密不外洩',()=>JSON.stringify({secret:'PRIVATE'})],
  ]){
    await t.test(label,()=>{
      writeFileSync(evidence,change());
      try{assert.deepEqual(explain(f,1).reasons,[reason]);}
      finally{writeFileSync(evidence,bytes);}
    });
  }
  await t.test('A10 預期指紋不符',()=>assert.deepEqual(explain(f,1,'--expect','a'.repeat(64)).reasons,['fingerprint-mismatch']));
  await t.test('A13 必審增加',()=>assert.deepEqual(explain(f,1,'--security').reasons,['review-scope-changed']));
  await t.test('A20 退出碼一致且紀錄不變',()=>{
    assert.equal(run('--verify').status,0);
    assert.equal(explain(f,0).commitReady,true);
    assert.deepEqual(readFileSync(evidence),bytes);
    for(const args of [[],['--capture'],['--check-equivalence'],['--verify','--explain']]){
      assert.equal(run('--explain',...args).status,2);
    }
  });
  await t.test('A15 內容改變',()=>{
    write('file','unreviewed');
    try{assert.deepEqual(explain(f,1).reasons,['delivery-tree-mismatch']);}
    finally{write('file','PRIVATE');}
  });
  await t.test('A11 目標前進不能自動沿用',()=>{
    const next=git('commit-tree',git('rev-parse','main^{tree}'),'-p','main','-m','next');
    git('update-ref','refs/heads/main',next);
    assert.deepEqual(explain(f,1).reasons,['target-changed']);
    assert.deepEqual(readFileSync(evidence),bytes);
  });
});
test('A09 到期邊界相等即拒絕',async()=>{
  const {expiryReason}=await import('../skills/delivery-review/bin/verification.mjs');
  assert.equal(expiryReason(100,100),'evidence-expired');
  assert.equal(expiryReason(101,100),null);
});
for(const [label,field,reason] of [
  ['A12 共同祖先','mergeBase','merge-base-changed'],
  ['A14 工作樹','worktree','review-scope-changed'],
  ['A16 原始位元組','rawDigest','raw-content-mismatch'],
]){
  test(label,async()=>{
    const {difference}=await import('../skills/delivery-review/bin/verification.mjs');
    const before={head:'same',deliveryTree:'tree',rawDigest:'raw',indexTree:'tree',mergeBase:'base',worktree:'root'};
    assert.equal(difference(before,{...before,[field]:'other'}),reason);
  });
}
