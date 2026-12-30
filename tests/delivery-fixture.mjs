import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/agent-workflows.mjs',import.meta.url));
/** 產生合成報告及環境摘要。 */
export const digest = value => createHash('sha256').update(value).digest('hex');

/** 隔離 Git、會話證據與報告，所有提交都只發生在合成暫存倉庫。 */
export function fixture(t) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()),'review '));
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
  const run = (...args) => spawnSync(process.execPath,[cli, 'delivery-review','main',...args],{cwd,env,encoding:'utf8'});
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
  return {git,write,cwd,env,run,ok,save,hook,evidence,auth,outside,context,check,proof};
}
