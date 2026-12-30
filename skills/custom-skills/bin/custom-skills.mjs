import { rejectDirectEntry } from '../../agent-roster/lib/cli-entry.mjs';
import { lifecycle } from './lifecycle.mjs';
import { caseCheck } from './case-index.mjs';
import { memoryUpdate } from './incremental.mjs';
import { checkup, watchCheckups } from './checkup.mjs';
import { gitSync } from './git-sync.mjs';
import { transfer } from './transfer.mjs';
import { suggest } from './suggest.mjs';
import { doctor } from './doctor.mjs';
import { remember, verifyGit, versions } from './versions.mjs';
import { homedir } from 'node:os';
import { basename, join, dirname, isAbsolute, parse } from 'node:path';
import { lstatSync, mkdirSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { checkName, Conflict, Invalid, local, read, snapshot } from './source.mjs';
import { isWithin, pathKey } from '../../agent-roster/lib/paths.mjs';

import { agents, publish } from './publish.mjs';
import { sessionNames } from '../../agent-roster/lib/review-routes.mjs';
const core = new Set(['custom-skills','agent-roster','coding-style','delivery-review','development-workflow',
  'generating-third-party-package-report','iso27001-secure-code-review','propose-workflow-rule',
  'session-handoff','sql-migration-review','workflow-config']);

/** 不接受根目錄、遠端或以目前目錄為基準的設定路徑。 */
function root(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || local(path) === parse(path).root ||
      !lstatSync(path).isDirectory()) throw new Invalid('請指定既有本機絕對目錄');
  return local(path);
}

/** 使用者設定是唯一登記來源，不從待處理專案讀取授權。 */
function registry(path) {
  if (!lstatSync(local(path),{throwIfNoEntry:false})) return {version:1,sources:[]};
  const data = JSON.parse(read(path));
  if (data?.version !== 1 || !Array.isArray(data.sources)) throw new Invalid('設定格式錯誤');
  const seen = new Set();
  for (const item of data.sources) {
    checkName(item.name);
    if (typeof item.path !== 'string' || !isAbsolute(item.path) || basename(item.path) !== item.name ||
        (item.project !== null && (typeof item.project !== 'string' || !isAbsolute(item.project))) ||
        !Array.isArray(item.agents) || !item.agents.length || item.agents.some(a => typeof a !== 'string' || !Object.hasOwn(agents,a)) ||
        !Array.isArray(item.enabled) || item.enabled.some(a => !item.agents.includes(a)) ||
        !/^[a-f0-9]{64}$/.test(item.digest) || !item.installed ||
        item.enabled.some(a => !/^[a-f0-9]{64}$/.test(item.installed[a]))) throw new Invalid('來源設定不完整');
    const key = JSON.stringify([item.project && pathKey(item.project),item.name]);
    if (seen.has(key)) throw new Conflict('設定中有同範圍重複名稱');
    seen.add(key);
  }
  return data;
}

/** 在私人目錄以原子替換保存設定。 */
function save(path,data) {
  const text = JSON.stringify(data,null,2)+'\n';
  if (Buffer.byteLength(text) > 512*1024) throw new Invalid('設定過大');
  const tmp = path+'.'+randomUUID();
  writeFileSync(tmp,text,{flag:'wx',mode:0o600});
  try { renameSync(tmp,path); } catch (error) { unlinkSync(tmp); throw error; }
}

/** 預設預覽，明確要求寫入才加互斥鎖及更新清單。 */
function main() {
  const {values,positionals} = parseArgs({allowPositionals:true,options:{
    'claude-available':{type:'string'},'codex-available':{type:'string'},
    policy:{type:'string'},baseline:{type:'string'},catalog:{type:'string'},topic:{type:'string'},
    days:{type:'string'},watch:{type:'boolean'},'memory-root':{type:'string'},next:{type:'string'},
    repo:{type:'string'},channel:{type:'string'},
    version:{type:'string'},'git-commit':{type:'string'},expect:{type:'string'},home:{type:'string',default:homedir()},project:{type:'string'},agent:{type:'string'},apply:{type:'boolean'},
  }});
  const [action,arg] = positionals;
  if ((action==='memory-baseline')!==(values.next!==undefined) || values.next==='') {
    throw new Invalid('只有切換排程基準時須指定 --next');
  }
  if (action==='lifecycle') {
    if (positionals.length!==1 || Object.keys(values).some(k=>!['home','policy'].includes(k))) {
      throw new Invalid('生命週期檢查只接受 --home 和 --policy');
    }
    const home = root(values.home);
    return lifecycle({home,data:registry(join(home,'.agent-workflows/config.json')),core,policy:values.policy});
  }
  if (values.policy!==undefined) throw new Invalid('只有生命週期檢查可指定 --policy');
  const caseFlags = ['baseline','catalog','topic'];
  if (action==='case-check' || action==='case-preview') {
    if (positionals.length!==2 || Object.keys(values).some(k=>k!=='home' && !caseFlags.includes(k))) {
      throw new Invalid('案例索引健檢僅接受清單、前版、主題和索引');
    }
    return caseCheck(local(arg),values,action==='case-preview');
  }
  if (caseFlags.some(k=>Object.hasOwn(values,k))) throw new Invalid('案例索引選項不可用於其他操作');
  const schedule = ['days','watch','memory-root'];
  if (action === 'memory-update' || action === 'memory-baseline') {
    const allowed = ['home','apply','expect','memory-root','next'];
    if (positionals.length!==2 || Object.keys(values).some(k=>!allowed.includes(k))) {
      throw new Invalid('請核對清單更新參數');
    }
    return memoryUpdate({home:root(values.home),file:local(arg),root:root(values['memory-root']),
      apply:values.apply,expect:values.expect,next:values.next});
  }
  if (action === 'memory-check') {
    const allowed = ['home','apply',...schedule];
    if (positionals.length !== 2 || Object.keys(values).some(k=>!allowed.includes(k)) ||
        (values.watch && !values.apply) || !/^[1-9][0-9]{0,2}$/.test(values.days ?? '7')) {
      throw new Invalid('請核對健檢參數，持續檢查須明確啟用寫入');
    }
    const options = {home:root(values.home),file:local(arg),days:Number(values.days ?? 7),
      root:values['memory-root'] === undefined ? undefined : root(values['memory-root']),apply:values.apply};
    const report = checkup(options);
    if (values.watch) watchCheckups(options,report,fail);
    return report;
  }
  if (schedule.some(k=>Object.hasOwn(values,k))) throw new Invalid('健檢選項不可用於其他操作');
  if (action === 'suggest') {
    if (positionals.length !== 2 || Object.keys(values).some(k=>k !== 'home')) throw new Invalid('suggest 僅接受一份清單');
    return suggest(local(arg));
  }
  const remote = action === 'git-push' || action === 'git-pull';
  if (remote ? (!values.repo || values.agent !== undefined) : (values.repo !== undefined || values.channel !== undefined)) {
    throw new Invalid('同步請指定 --repo，不支援單端 Git 同步');
  }
  const portable = action === 'backup' || action === 'restore';
  if (portable && values.agent !== undefined) throw new Invalid('備份與還原以完整使用者或專案範圍執行');
  const inspect = action === 'doctor' || action === 'history' || action === 'validate' || action === 'list';
  const commit = values['git-commit'];
  if ((action === 'rollback') !== (values.version !== undefined) ||
      (commit !== undefined && !['sync','validate','import'].includes(action)) ||
      !['git-push','git-pull','backup','restore','doctor','history','rollback','list','validate','import','enable','disable','sync'].includes(action) ||
      positionals.length !== (['doctor','list'].includes(action) ? 1 : 2) || (inspect && values.apply) ||
      (values.agent !== undefined && !Object.hasOwn(agents,values.agent))) throw new Invalid('請核對指令及參數');
  const home = root(values.home);
  const project = values.project === undefined ? null : root(values.project);
  if (project && pathKey(home) === pathKey(project)) throw new Invalid('專案不可等於家目錄');
  if (action === 'validate') {
    const bundle = snapshot(local(arg));
    verifyGit(arg,bundle,commit);
    const {name,digest,files} = bundle;
    return {name,digest,files:files.size};
  }
  const path = local(join(home,'.agent-workflows/config.json'));
  const lock = path+'.lock';
  if (values.apply) {
    mkdirSync(dirname(path),{recursive:true,mode:0o700});
    writeFileSync(lock,'',{flag:'wx',mode:0o600});
  }
  try {
    const data = registry(path);
    const available = {};
    for (const side of Object.keys(agents)) {
      const file = values[side+'-available'];
      if (file !== undefined) available[side] = sessionNames(read(local(file)));
    }
    if (portable) return transfer({action,file:arg,home,project,data,core,available,apply:values.apply,
      expect:values.expect,save:()=>save(path,data)});
    if (action === 'doctor') {
      const result = doctor({home,project,agent:values.agent,data,core,available});
      if (result.findings.length) process.exitCode = 1;
      return result;
    }
    if (action === 'list') return {
      version:data.version,
      sources:data.sources.map(({name,path,project,agents,enabled,digest,installed}) => ({
        name,path,project,agents,enabled,digest,
        installed:Object.fromEntries(enabled.map(a => [a,installed[a]])),
      })),
    };
    const name = action === 'import' ? basename(local(arg)) : arg;
    checkName(name);
    if (core.has(name)) throw new Conflict('名稱與正式技能衝突');
    const existing = data.sources.find(s => s.name === name &&
      (s.project && pathKey(s.project)) === (project && pathKey(project)));
    if (remote) return gitSync({action,name,home,project,repo:values.repo,channel:values.channel,existing,
      data,available,apply:values.apply,expect:values.expect,save:()=>save(path,data)});
    const selected = values.agent ? [values.agent] : existing?.agents ?? Object.keys(agents);
    if (action === 'import') {
      const source = local(arg);
      const bundle = snapshot(source);
      verifyGit(source,bundle,commit);
      const {digest} = bundle;
      if (existing) throw new Conflict('此範圍已登記同名技能');
      for (const base of [home,project].filter(Boolean)) {
        if (isWithin(source,['.agents','.claude','.codex'].map(folder => join(base,folder,'skills')))) {
          throw new Conflict('請使用載入目錄以外的獨立來源');
        }
      }
      data.sources.push({name,path:source,project,agents:selected,enabled:[],digest,installed:{}});
      if (values.apply) {
        remember(home,data.sources.at(-1),bundle,commit);
        save(path,data);
      }
      return {action,name,digest,commit,project,agents:selected,source,preview:!values.apply};
    }
    if (!existing || selected.some(agent => !existing.agents.includes(agent))) throw new Invalid('未登記此範圍或代理');
    if (action === 'history') return {name,project,versions:versions(existing)};
    return publish({commit,version:values.version,expect:values.expect,available,action,home,project,selected,existing,data,apply:values.apply,save:() => save(path,data)});
  } finally {
    if (values.apply) unlinkSync(lock);
  }
}

rejectDirectEntry(import.meta, 'custom-skills');

/** 由統一 CLI 呼叫，保留工具原有的輸出和結束碼。 */
export function runCommand() {
  try {
    console.log(JSON.stringify(main(),null,2));
  } catch (error) { fail(error); }
}

/** 單次與持續健檢使用相同的去識別錯誤訊息和結束碼。 */
function fail(error) {
  console.error(error instanceof Invalid ? error.message : '操作失敗，請核對本機來源、設定、權限及鎖定狀態');
  process.exitCode = error instanceof Conflict ? 1 : 2;
}
