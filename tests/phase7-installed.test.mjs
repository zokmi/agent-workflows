import { installedCli } from './helpers/installed-cli.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('兩端安裝副本共用核准清單，審查、會話和 Hook 證據分端核對',t=>{
  const home=mkdtempSync(join(realpathSync.native(tmpdir()),'p7-installed-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  /** 在合成家目錄執行已安裝的 CLI，所有證據只供本次測試。 */
  function invoke(file,...args) {
    const r=spawnSync(process.execPath,[...file,...args],{cwd:home,encoding:'utf8',
      env:{...process.env,HOME:home,USERPROFILE:home}});
    assert.equal(r.status,0,r.stderr);
    return r.stdout;
  }
  const put=(name,data)=>{
    const path=join(home,name);
    writeFileSync(path,typeof data==='string'?data:JSON.stringify(data));
    return path;
  };
  invoke([fileURLToPath(new URL('../scripts/install.mjs',import.meta.url))],'--install-root',home);
  const root=join(home,'projects');
  mkdirSync(join(root,'demo/memory'),{recursive:true});
  put('projects/demo/memory/a.md','A');
  const file=put('original.json',{records:[{project:'demo',file:'a.md',status:'待確認',skillsMatching:[]}]});
  const names=put('names','team:reader');
  const people=['claude','codex'].map(agent=>({agent,review:'code-review',provider:'team:reader',
    authorized:true,qualified:true,independent:true,readOnly:true}));
  const probes=people.map(({agent,provider,review})=>({agent,provider,review,checkedAt:new Date().toISOString(),
    effectiveTools:agent==='claude'?['Read']:['read_file'],sessionId:agent==='claude'?'cc-new':'cx-old',outcome:'passed'}));
  const reviewers=put('reviewers',people);
  const checks=put('checks',probes);
  const hooks=put('hooks',[{agent:'codex',purpose:'push-review',cases:[
    {expected:'allow',triggered:true,actual:'allow'},{expected:'ask',triggered:true,actual:'ask'}]}]);
  let active;
  for(const folder of ['.claude','.agents']){
    const skills=join(home,folder,'skills');
    const memory=(action,...args)=>JSON.parse(invoke([installedCli(skills),'custom-skills'],
      action,file,'--home',home,'--memory-root',root,...args));
    const report=JSON.parse(invoke([installedCli(skills),'agent-roster'],'compare','--project',home,
      '--home',home,'--claude-available',names,'--available',names,'--reviewers',reviewers,'--review-checks',checks,
      '--claude-session-id','cc-new','--codex-session-id','cx-new','--hook-checks',hooks));
    assert.equal(report.claude.reviewPlan[0].route,'equivalent');
    assert.equal(report.codex.reviewPlan[0].reason,'session-mismatch');
    const push=report.hookCoverage.purposes.find(p=>p.purpose==='push-review');
    assert.equal(push.verifiedOnly,'codex');
    assert.equal(push.claude.triggered,null);
    assert.equal(push.codex.triggered,true);
    if (!active) {
      const updated=memory('memory-update','--apply','--expect',memory('memory-update').digest);
      const args=['memory-baseline','--next',join(home,updated.output)];
      active=memory(...args,'--apply','--expect',memory(...args).digest).output;
    }
    const result=memory('memory-check');
    assert.ok(result.active && active.endsWith(result.active+'.json'));
    assert.deepEqual(result.drift.unverified,[]);
  }
});
