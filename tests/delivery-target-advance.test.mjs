import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, digest } from './delivery-fixture.mjs';
import { compareDelivery } from '../skills/delivery-review/bin/equivalence.mjs';

/** 建立反向排列的同樹直線歷程，不受本機帳號與 Git 設定影響。 */
function history(count) {
  return Array.from({length:count+1}, (_,i) => ({
    id:String(count-i), tree:'same', parents:[String(count-i-1)],
  }));
}

/** 在純判定層逐一檢查拒絕原因。 */
function expectReason(fn, reason) {
  assert.throws(fn, error => error.reason === reason, reason);
}

for (const [label,count,change,reason,previous='0'] of [
  ['A02 單一空提交',1],
  ['A03 連續空提交',3],
  ['A04 最多六十四筆',64],
  ['A05 超過上限',65,null,'target-history-limit'],
  ['A07 歷程改寫',2,rows=>rows[1].parents=['other'],'target-not-fast-forward'],
  ['A08 退回前一核准目標之前',1,null,'target-not-fast-forward','2'],
  ['A09 中間含合併',3,rows=>rows[1].parents.push('side'),'target-merge-commit'],
  ['A10 物件缺失',2,rows=>rows.pop(),'target-history-incomplete'],
  ['B01 空提交訊息不影響樹',2,rows=>rows[0].message='build only'],
  ...['README','共用程式','lockfile','SQL','中間改過又還原','執行位元','符號連結或 gitlink'].map((kind,i)=>
    ['B0'+(i+2)+' '+kind,2,rows=>rows[i===4?1:0].tree=kind,'target-tree-changed']),
  ['D07 累積前進仍含上次目標',5,null,null,'3'],
  ['D08 累積超限不能重設',65,null,'target-history-limit','64'],
]) {
  test(label,async()=>{
    const { historyDistance } = await import('../skills/delivery-review/bin/target-advance.mjs');
    const rows=history(count);
    change?.(rows);
    const run=()=>historyDistance(rows,'0',previous,'same');
    if(reason) expectReason(run,reason);
    else assert.equal(run(),count);
  });
}

/** 建立原始、上次及本次三份可獨立修改的結構化候選。 */
function candidates() {
  const a={ base:'main',target:'0',mergeBase:'base',head:'h',parents:['parent'],headTree:'before',
    indexTree:'delivery',deliveryTree:'delivery',rawDigest:'raw',flags:[],reviews:['code-review'],
    repository:'repo',worktree:'work',branch:'dev',fingerprint:'original',
    targetState:{ref:'refs/heads/main',tree:'same',integrationTree:'merged',strategyDigest:'strategy',
      historyEvidenceDigest:'stable',advanceCount:0,assessmentReportDigest:'report0'} };
  const b=structuredClone(a), c=structuredClone(a);
  c.target='1'; c.fingerprint='current';
  Object.assign(c.targetState,{advanceCount:1,assessmentReportDigest:'report1'});
  return [a,b,c];
}

/** 模擬唯一父節點的完整提交。 */
function committed(s) {
  Object.assign(s,{head:'child',headTree:'delivery',parents:['h']});
}

for (const [label,change,outcome] of [
  ['A01 目標不變沿用舊流程',(_,b,c)=>Object.assign(c,structuredClone(b)),'staging-only'],
  ['A06 目標別名不可代替原 ref',(_,b,c)=>c.base='alias','target-ref-mismatch'],
  ['C01 合併基準整合樹相同',()=>{},'target-advance'],
  ['C02 共同祖先前進',(_,b,c)=>c.mergeBase='new','merge-base-changed'],
  ['C06 整合樹不同',(_,b,c)=>c.targetState.integrationTree='different','integration-tree-mismatch'],
  ['D01 僅目標前進',()=>{},'target-advance'],
  ['D02 先提交再前進',(_,b,c)=>{committed(b);committed(c);},'target-advance'],
  ['D03 先前進再提交',(_,b,c)=>{Object.assign(b,structuredClone(c));committed(c);},'full-commit'],
  ['D04 暫存與前進混合',(_,b)=>b.indexTree='before','combined-transition'],
  ['D05 提交與前進混合',(_,b,c)=>committed(c),'combined-transition'],
  ['D06 未審程式碼改變',(_,b,c)=>c.deliveryTree='new','delivery-tree-mismatch'],
  ['E04 必審改變',(_,b,c)=>c.reviews.push('security-review'),'review-scope-changed'],
  ['E07 外部部署輸入改變',(_,b,c)=>c.targetState.historyEvidenceDigest='new','target-evidence-changed'],
]) {
  test(label,async()=>{
    const { compareAdvanced } = await import('../skills/delivery-review/bin/equivalence.mjs');
    const states=candidates();
    change(...states);
    const result=compareAdvanced(...states);
    if(['staging-only','full-commit','target-advance'].includes(outcome)){
      assert.equal(result.status,'eligible');
      assert.equal(result.transition,outcome);
    } else {
      assert.equal(result.equivalent,false);
      assert.deepEqual(result.reasons,[outcome]);
    }
  });
}

test('F03 預設仍拒絕同樹前進',()=>{
  const [a,,c]=candidates();
  assert.deepEqual(compareDelivery(a,c).reasons,['target-changed']);
});

test('C03 多個共同祖先不產生基準',t=>{
  const f=fixture(t);
  const {git,run}=f;
  const root=git('rev-parse','HEAD'), tree=git('rev-parse','HEAD^{tree}');
  const make=(id,...parents)=>git('commit-tree',tree,'-m',id,...parents.flatMap(p=>['-p',p]));
  const a=make('a',root),b=make('b',root);
  git('update-ref','refs/heads/dev',make('left',a,b));
  git('update-ref','refs/heads/main',make('right',b,a));
  assert.equal(git('merge-base','--all','main','dev').split('\n').length,2);
  assert.equal(run('--capture',...targetArgs(f,git('rev-parse','main'))).status,2);
});

test('C04 無共同祖先不產生基準',t=>{
  const f=fixture(t);
  const {git,run}=f;
  const orphan=git('commit-tree',git('rev-parse','main^{tree}'),'-m','orphan');
  git('update-ref','refs/heads/main',orphan);
  assert.equal(run('--capture',...targetArgs(f,orphan)).status,2);
});

/** 每個目標各自提供受控報告，所有內容只供測試。 */
function assessment(f,target,impact='independent') {
  const data={ target, ref:'refs/heads/main', historyImpact:impact, policyDigest:f.context.policyDigest,
    integrationStrategyDigest:digest('strategy'), buildInputsDigest:digest('build'), deploymentInputsDigest:digest('db') };
  const report=JSON.stringify({...data,assessor:'fixture',assessedAt:new Date().toISOString(),basis:'checked build, CI and deployment'});
  const assessmentReport=f.outside('assessment-'+target,report);
  return f.outside('target-'+target,{...data,assessmentReport,assessmentReportDigest:digest(report)});
}

/** 以合成 CLI 證據執行 v3 預覽、記錄或沿用。 */
function targetArgs(f,sha) {
  return ['--allow-target-advance','--target-evidence',assessment(f,sha)];
}

test('明確啟用的 CLI、精確核對及 Hook',async t=>{
  const f=fixture(t);
  const {git,write,ok,run,auth,evidence,proof,hook,cwd}=f;
  const root=git('rev-parse','main');
  const tree=git('rev-parse','main^{tree}');
  const advance=(parent,id)=>git('commit-tree',tree,'-p',parent,'-m',id);
  const next=advance(root,'next'), last=advance(next,'last');
  write('file','approved');
  git('add','file');
  const start=targetArgs(f,root);
  const before=ok('--capture',...start);
  assert.equal(before.targetState.integrationTree,before.deliveryTree);
  ok('--expect',before.fingerprint,'--baseline',before.baseline,...start,...auth,'--record',proof);
  const saved=readFileSync(evidence);
  git('update-ref','refs/heads/main',next);
  const args=targetArgs(f,next);
  const index=join(cwd,'.git','index'), indexBytes=readFileSync(index);
  const preview=ok('--check-equivalence',...args);
  assert.equal(preview.transition,'target-advance');
  assert.equal(preview.targetAdvance.commitCount,1);
  const reuse=['--reuse',before.fingerprint,'--expect',preview.currentFingerprint,...args,...auth];
  await t.test('F06 預覽及拒絕後索引、檔案和紀錄不變',()=>{
    assert.equal(run('--verify').status,1);
    assert.deepEqual(readFileSync(index),indexBytes);
    assert.equal(readFileSync(join(cwd,'file'),'utf8'),'approved');
    assert.deepEqual(readFileSync(evidence),saved);
  });
  await t.test('E05 失效的資格不得寫入',()=>{
    f.outside('checks',[{...f.check,effectiveTools:['shell']}]);
    assert.equal(run(...reuse).status,1);
    f.outside('checks',[f.check]);
    assert.deepEqual(readFileSync(evidence),saved);
  });
  await t.test('E08 預覽後目標再次移動',()=>{
    git('update-ref','refs/heads/main',last);
    assert.equal(run(...reuse).status,1);
    assert.deepEqual(readFileSync(evidence),saved);
    git('update-ref','refs/heads/main',next);
  });
  await t.test('F04 v3 沿用後精確驗證',()=>{
    ok(...reuse);
    assert.equal(ok('--verify').commitReady,true);
    assert.equal(ok('--verify','--explain').verified,true,'A03 v3 精確驗證');
    assert.equal(hook('git commit -m ok'),'');
    assert.equal(JSON.parse(readFileSync(evidence)).schemaVersion,3);
  });
  await t.test('F05 再前進兩種 Hook 均拒絕',()=>{
    git('update-ref','refs/heads/main',last);
    assert.match(hook('git commit -m ok'),/deny/);
    assert.match(hook('git push origin HEAD','push-review-guard'),/deny/);
  });
});

test('F01 舊紀錄精確驗證',t=>{
  const f=fixture(t);
  f.ok('--expect',f.ok().fingerprint,'--record',f.proof);
  f.ok('--verify');
});

test('F02 禁止 v2 回填',t=>{
  const f=fixture(t);
  f.save();
  f.ok('--verify');
  const main=f.git('rev-parse','main');
  const next=f.git('commit-tree',f.git('rev-parse','main^{tree}'),'-p',main,'-m','empty');
  f.git('update-ref','refs/heads/main',next);
  const r=f.run('--check-equivalence',...targetArgs(f,next));
  assert.equal(r.status,1);
  assert.deepEqual(JSON.parse(r.stdout).reasons,['target-evidence-missing']);
});

test('C05 真實衝突不得建立基準',t=>{
  const f=fixture(t);
  f.git('switch','main'); f.write('file','target');
  f.git('commit','-am','target');
  f.git('switch','dev'); f.write('file','feature');
  const r=f.run('--capture',...targetArgs(f,f.git('rev-parse','main')));
  assert.equal(r.status,1);
  assert.deepEqual(JSON.parse(r.stdout).reasons,['integration-conflict']);
});

test('C07 自訂合併驅動一律停止',t=>{
  const f=fixture(t);
  f.git('config','merge.private.driver','false');
  const r=f.run('--capture',...targetArgs(f,f.git('rev-parse','main')));
  assert.equal(r.status,1);
  assert.deepEqual(JSON.parse(r.stdout).reasons,['unsupported-merge-driver']);
});

test('C08 不支援的 Git 結果不得當作整合樹',async()=>{
  const { integrationResult }=await import('../skills/delivery-review/bin/integration-tree.mjs');
  expectReason(()=>integrationResult('usage: git merge-tree',40),'integration-unavailable');
});

for (const [label,impact,reason] of [
  ['E01 缺少報告','missing','target-evidence-missing'],
  ['E02 未知影響','unknown','history-impact-unknown'],
  ['E03 版本號相依','dependent','history-dependent'],
  ['E06 報告內容遭變更','tampered','target-evidence-changed'],
]) {
  test(label,async t=>{
    const { readAssessment }=await import('../skills/delivery-review/bin/target-advance.mjs');
    const f=fixture(t);
    const path=assessment(f,'tip',impact==='tampered'?'independent':impact);
    if(impact==='tampered') f.outside('assessment-tip','changed');
    const read=file=>readFileSync(file);
    expectReason(()=>readAssessment(impact==='missing'?null:path,'tip','refs/heads/main',read),reason);
  });
}

test('實際 Git 歷程拒絕中途還原及同樹合併',t=>{
  const f=fixture(t);
  const {git,ok,run}=f;
  const root=git('rev-parse','main'),tree=git('rev-parse','main^{tree}');
  const start=targetArgs(f,root);
  const before=ok('--capture',...start);
  ok('--expect',before.fingerprint,'--baseline',before.baseline,...start,...f.auth,'--record',f.proof);
  f.write('file','change');
  git('add','file');
  const changed=git('commit-tree',git('write-tree'),'-p',root,'-m','change');
  git('restore','--staged','--worktree','file');
  const restored=git('commit-tree',tree,'-p',changed,'-m','restore');
  const merge=git('commit-tree',tree,'-p',root,'-p',changed,'-m','merge');
  for(const [tip,reason] of [[restored,'target-tree-changed'],[merge,'target-merge-commit']]){
    git('update-ref','refs/heads/main',tip);
    const r=run('--check-equivalence',...targetArgs(f,tip));
    assert.equal(r.status,1);
    assert.deepEqual(JSON.parse(r.stdout).reasons,[reason]);
  }
});

for(const source of ['-merge','core.attributesFile']){
  test('外部或非文字合併屬性拒絕 '+source,t=>{
    const f=fixture(t);
    const {git,write}=f;
    git('switch','main');
    const lines='one\n2\n3\n4\n5\n6\n7\n8\n9\nten\n';
    write('file',lines);
    if(source==='-merge') write('.gitattributes','file -merge\n');
    else git('config','core.attributesFile',f.outside('attr','file merge=union\n'));
    git('add','.');
    git('commit','-m','baseline');
    git('branch','-f','dev','HEAD');
    write('file',lines.replace('one','target'));
    git('commit','-am','target');
    git('switch','dev');
    write('file',lines.replace('ten','source'));
    const r=f.run('--capture',...targetArgs(f,git('rev-parse','main')));
    assert.equal(r.status,1,r.stderr+r.stdout);
    assert.deepEqual(JSON.parse(r.stdout).reasons,['unsupported-merge-driver']);
  });
}

for(const key of ['diff.renames','diff.renamelimit','pull.twohead','branch.main.mergeoptions']){
  test('非預設整合設定拒絕 '+key,async()=>{
    const { inspectTarget }=await import('../skills/delivery-review/bin/target-advance.mjs');
    const line=(cmd,arg)=>{
      if(cmd==='config') return key;
      if(cmd==='for-each-ref') return '';
      if(arg==='--symbolic-full-name') return 'refs/heads/main';
      if(arg==='--is-shallow-repository') return 'false';
      if(arg==='--git-path') return 'absent-test-path';
      return '';
    };
    expectReason(()=>inspectTarget({line},{base:'main',target:'tip'}),'unsupported-merge-driver');
  });
}
