// @ts-check
import { mkdtempSync, readFileSync } from 'node:fs';
import { display, hookLines } from '../vendor/core/reporter.mjs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @typedef {typeof import('../vendor/core/runner.mjs').runTool} Run */
/** @typedef {{stderr:string[],stdout?:{hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision?:'deny'|'ask',permissionDecisionReason?:string,additionalContext?:string}}}} HookResult */

/** 檢查事件輸入為物件。 @param {unknown} value @returns {Record<string,unknown>} */
function object(value) {
  return value && typeof value==='object' && !Array.isArray(value) ? /** @type {Record<string,unknown>} */(value) : {};
}

/**
 * 依工具語法辨識提交並檢查凍結索引，將已確認的違規與工具未驗訊息分開。
 * @param {unknown} input
 * @param {{run?:Run,launchDir?:string,defaultFile?:string,userFile?:string|null}} [options]
 * @returns {Promise<HookResult>}
 */
export async function runCommitGate(input,options={}) {
  const event=object(input), command=object(event.tool_input).command;
  /** @type {HookResult} */
  const result={stderr:[]};
  if(event.hook_event_name!=='PreToolUse' || (event.tool_name!=='Bash' && event.tool_name!=='PowerShell') || typeof event.cwd!=='string' ||
      !isAbsolute(event.cwd) || event.cwd.includes('\0') || typeof command!=='string') return result;
  let operation='判定提交指令';
  try {
    const {parseCommit}=await import('../vendor/core/commit-command.mjs');
    const parsed=parseCommit(command,event.tool_name);
    if (!parsed || parsed.skip) return result;
    if (parsed.kind==='unknown-repo') {
      result.stdout={hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'ask',
        permissionDecisionReason:'無法確認目標倉庫的索引。請在目標倉庫執行，或使用明確的 git -C 路徑。'}};
      return result;
    }
    const {hookProjectScope,readStaged}=await import('../vendor/core/git.mjs');
    const {runTool}=await import('../vendor/core/runner.mjs');
    /** @type {Run} */
    const run=(exe,args,opts)=>{
      const response=(options.run??runTool)(exe,args,exe==='git'?{timeoutMs:10000,...opts}:opts);
      if (exe==='git' && response.outcome==='missing') result.stderr.push('缺少 Git，未執行提交檢查。');
      return response;
    };
    operation='取得提交索引';
    // 無法推導動態目錄時只能在事件目錄判定是否提供操作提示。
    const cwd=resolve(event.cwd,...parsed.cwdParts);
    const scope=hookProjectScope(options.launchDir??event.cwd,event.cwd,cwd,run);
    if (!scope) {
      if (result.stderr.length === 0) result.stderr.push('提交位置超出啟動專案範圍，未執行外部檢查。');
      return result;
    }
    const root=scope.git;
    if (!root) return result;
    const staged=readStaged(root,run);
    if (!staged.entries.has('docs/coding-style.md')) return result;
    if (parsed.kind==='unsupported') {
      result.stdout={hookSpecificOutput:{hookEventName:'PreToolUse',additionalContext:'此提交形式無法確認索引內容。本次放行，請分開暫存，再執行 git commit。'}};
      return result;
    }
    operation='讀取索引規範';
    const {loadConfig}=await import('../vendor/core/config-loader.mjs');
    const userFile=options.userFile===undefined ? process.env.CODING_STYLE_USER_FILE || join(homedir(),'.config','agent-workflows','coding-style.md') : options.userFile;
    /** 從凍結索引讀取一般檔案，特殊項目不能視為缺檔。 @param {string} path */
    function read(path) {
      const bytes=staged.read(path);
      if (bytes===null && staged.entries.has(path)) throw new Error('無法讀取索引項目。');
      return bytes;
    }
    const config=loadConfig({root,defaultFile:options.defaultFile??fileURLToPath(new URL('../vendor/references/default-coding-style.md',import.meta.url)),userFile,readProject:read});
    const {isExcluded}=await import('../vendor/core/glob.mjs');
    const {planSync}=await import('../vendor/core/sync-config.mjs');
    const {checkNaming}=await import('../vendor/core/light-checker.mjs');
    const {summarize}=await import('../vendor/core/reporter.mjs');
    const {lintDotnet,lintEslint}=await import('../vendor/core/lint-tools.mjs');
    const {withStagedWorkspace}=await import('../vendor/core/staged-workspace.mjs');
    /** @type {import('../vendor/core/reporter.mjs').CheckResult} */
    const report={files:[],diagnostics:[],notices:[]};
    /** @type {string[]} */
    const drift=[];
    operation='比對索引中的同步產物';
    try {
      for (const item of planSync({root,config,files:{paths:staged.entries.keys(),read}})) {
        if (item.status!=='unchanged') drift.push(display(item.path)+'：索引產物尚未同步。');
      }
    } catch {result.stderr.push('索引產物比對未完成。');}
    const eslint=[],dotnet=[];
    for (const path of staged.paths) {
      const cs=/\.cs$/i.test(path);
      if (cs && Object.hasOwn(event,'agent_id') || (!cs && !/\.(?:[cm]?[jt]sx?|html)$/i.test(path)) ||
          isExcluded(path,cs?'csharp':'typescript',config) || /(?:^|\/)eslint\.naming\.generated\.js$/.test(path)) continue;
      if (!['100644','100755'].includes(staged.entries.get(path)?.mode??'')) {
        result.stderr.push('索引中的特殊原始檔未檢查。');
        continue;
      }
      if (cs) {
        try {
          const bytes=read(path);
          if(bytes) report.diagnostics.push(...checkNaming({path,text:bytes.toString('utf8'),config}));
        } catch {result.stderr.push(display(path)+'：輕量命名檢查無法讀取索引內容。');}
        dotnet.push(path);
      } else eslint.push(path);
    }
    operation='檢查索引中的專案檔';
    const paths=[...staged.entries.keys()];
    if (eslint.length && !paths.some(p=>/(?:^|\/)eslint\.config\.(?:[cm]?[jt]s)$/.test(p))) {
      result.stderr.push('索引缺少 ESLint flat config，未執行 ESLint。');
      eslint.length=0;
    }
    if (dotnet.length && !paths.some(p=>/\.(?:sln|csproj)$/i.test(p))) {
      result.stderr.push('索引缺少 .NET 專案或方案，未執行 dotnet format。');
      dotnet.length=0;
    }
    if(eslint.length || dotnet.length) {
      try {
        withStagedWorkspace({staged,root,neededTools:{eslint,dotnet}},(workspace,availability)=>{
          result.stderr.push(...hookLines(availability.notices));
          /** 立即保留各工具已確認的結果。 @param {import('../vendor/core/reporter.mjs').CheckResult} check */
          function record(check) {
            report.diagnostics.push(...check.diagnostics);
            result.stderr.push(...hookLines(check.notices));
          }
          if(eslint.length && availability.eslint) {
            try {record(lintEslint({root:workspace,files:eslint,run,omissions:availability.omissions}));}
            catch {result.stderr.push('ESLint 未完成索引檢查。');}
          }
          if(dotnet.length) try {
            const home=mkdtempSync(join(workspace,'.style-dotnet-'));
            /** 將 SDK 首次啟動與套件快取限制在本次快照。 @type {Run} */
            const isolatedRun=(exe,args,opts)=>run(exe,args,{...opts,env:{...opts?.env,DOTNET_CLI_HOME:home,NUGET_PACKAGES:join(home,'packages'),NUGET_HTTP_CACHE_PATH:join(home,'http'),DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_NOLOGO:'1'}});
            const options={root:workspace,files:dotnet,run:isolatedRun,allowRestore:true,omissions:availability.omissions};
            record(lintDotnet(options));
          } catch {result.stderr.push('dotnet format 未完成索引檢查。');}
        });
      } catch {result.stderr.push('無法完整重建或檢查索引快照，外部工具未驗。');}
    }
    report.notices.push(...drift);
    if(report.diagnostics.length || drift.length) {
      const ordered={...report,diagnostics:[...report.diagnostics].sort((a,b)=>Number(b.severity==='error')-Number(a.severity==='error'))};
      const first=[...drift.slice(0,8),summarize({...ordered,notices:[]},12)].filter(Boolean);
      const message=hookLines(first.join('\n').split('\n')).join('\n');
      const deny=drift.length>0 || report.diagnostics.some(d=>d.severity==='error');
      result.stdout={hookSpecificOutput:{hookEventName:'PreToolUse',...(deny?{permissionDecision:'deny',permissionDecisionReason:message}:{additionalContext:message})}};
    }
  } catch {result.stderr.push(operation+'失敗，未完成提交檢查。');}
  result.stderr=hookLines(result.stderr);
  return result;
}

/** 讀取單筆事件並以零退出碼回覆 Claude。 */
async function main() {
  if (Number(process.versions.node.split('.')[0])<20) {
    process.stderr.write('程式碼風格 hook 需要 Node.js 20 或更新版本。\n');
    return;
  }
  if (!process.argv[2] || !isAbsolute(process.argv[2])) {
    process.stderr.write('缺少啟動專案範圍，未執行自動檢查。\n');
    return;
  }
  let input;
  try {input=JSON.parse(readFileSync(0,'utf8'));} catch {return;}
  const result=await runCommitGate(input,{launchDir:process.argv[2]});
  if (result.stderr.length) process.stderr.write(result.stderr.join('\n')+'\n');
  if (result.stdout) process.stdout.write(JSON.stringify(result.stdout)+'\n');
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await main();
