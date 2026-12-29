// @ts-check
import { lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isWithin, packageBin, parents, scopedFile } from './formatter.mjs';
import { normalizeGlobPath } from './glob.mjs';
import { snapshotSolution, simplePackageAssets } from './snapshot-solution.mjs';
import { runTool } from './runner.mjs';
/** @typedef {import('./reporter.mjs').CheckResult} CheckResult */
/** @typedef {import('./light-checker.mjs').Diagnostic} Diagnostic */
/** @typedef {{files:string[],root:string,run?:typeof runTool,expired?:()=>boolean,omissions?:ReadonlyMap<string,string>}} Options */
const flatConfigs = ['js','mjs','cjs','ts','mts','cts'].map(ext=>'eslint.config.'+ext);

/** 建立當次工具結果。 @returns {CheckResult} */
function empty() { return {diagnostics:[],notices:[],files:[]}; }
/** 確認快取最靠近的已存在上層仍在工作根範圍內。 @param {string} root @param {string} file */
function cacheAllowed(root,file) {
  if (!isWithin(root,file)) return false;
  let dir = file;
  while (!lstatSync(dir,{throwIfNoEntry:false}) && dir!==dirname(dir)) dir = dirname(dir);
  try { return isWithin(realpathSync.native(root),realpathSync.native(dir)); } catch { return false; }
}
/**
 * 索引未重建的項目位於本專案，或設定與受測檔直接引用該項目時，該組無法驗證。
 * 根目錄下的獨立子模組依直接來源參照判斷，以保留同一 repo 其他專案的檢查。
 * @param {string} root
 * @param {{dir:string,entry:string,config:string,files:string[]}} group
 * @param {ReadonlyMap<string,string>} omissions
 */
function missingDependency(root,group,omissions) {
  const paths=[...omissions].map(([file,mode])=>({file,mode,absolute:resolve(root,file)}));
  const local=paths.find(p=>isWithin(group.dir,p.absolute) &&
    (group.dir!==root || p.mode!=='160000' || group.files.some(file=>dirname(file)!==root && isWithin(dirname(file),p.absolute))));
  if (local) return local.file;
  const inputs=new Set([...group.files,group.config||group.entry]);
  for (const name of readdirSync(group.dir)) {
    if (/^(?:tsconfig(?:\..+)?\.json|Directory\.Build\.(?:props|targets))$/i.test(name)) inputs.add(join(group.dir,name));
  }
  for (const input of inputs) {
    const checked=scopedFile(root,input);
    if (!checked) continue;
    const source=readFileSync(checked,'utf8');
    for (const [,literal] of source.matchAll(/["']([^"'\r\n]+)["']/g)) {
      const target=resolve(dirname(input),literal.replace(/\\/g,'/'));
      const missing=paths.find(p=>isWithin(p.absolute,target) || p.absolute.startsWith(target+'.'));
      if (missing) return missing.file;
    }
  }
}

/** 依相同工具入口與設定分組，限於傳入的一般檔案。 @param {Options} options @param {'eslint'|'dotnet'} tool @param {CheckResult} result */
function groups({files,root,omissions,expired},tool,result) {
  /** @type {Map<string,{dir:string,entry:string,config:string,files:string[]}>} */
  const all = new Map();
  for (const input of new Set(files)) {
    if (expired?.()) break;
    const file = scopedFile(root,input);
    if (!file || !(tool==='dotnet' ? /\.cs$/i : /\.(?:[cm]?[jt]sx?|html)$/i).test(file)) continue;
    let dir,entry,config = '';
    if (tool === 'eslint') {
      for (const parent of parents(root,file)) {
        const selected = flatConfigs.find(name => scopedFile(root, join(parent, name)));
        if (selected) { config = join(parent, selected); dir = parent; break; }
      }
      entry = packageBin(root,file,'eslint')?.path;
    } else {
      for (const d of parents(root,file)) {
        const candidates = readdirSync(d).filter(n=>/\.(?:csproj|sln)$/i.test(n) && scopedFile(root,join(d,n)));
        const projects = candidates.filter(n=>/\.csproj$/i.test(n));
        const chosen = projects.length ? projects : candidates;
        if (!chosen.length) continue;
        if (chosen.length===1) {dir=d; entry=join(d,chosen[0]);}
        break;
      }
    }
    if (!dir || !entry) {
      result.notices.push(normalizeGlobPath(relative(root,file))+'：'+(tool==='eslint'?'找不到適用的 ESLint 套件或 flat config。':'找不到可確定的 .NET 專案或方案。'));
      continue;
    }
    const key = JSON.stringify([dir,entry]);
    const group = all.get(key) ?? {dir,entry,config,files:[]};
    if (!group.files.includes(file)) group.files.push(file);
    all.set(key,group);
  }
  if (omissions?.size) {
    for (const [key,group] of all) {
      if (expired?.()) break;
      const missing=missingDependency(root,group,omissions);
      if (missing) {
        result.notices.push((relative(root,group.dir)||'.')+'：'+tool+' 相依的索引項目未重建，略過此專案：'+normalizeGlobPath(missing));
        all.delete(key);
      }
    }
  }
  return all.values();
}
/** 取得有效來源位置，工具未提供時以首行首欄顯示。 @param {unknown} value */
function coordinate(value) { return typeof value==='number' && Number.isInteger(value) && value>0 ? value : 1; }
/** 為失敗提供可用的狀態摘要。 @param {string} name @param {import('./runner.mjs').ToolResult} r */
function failed(name,r) {
  const reasons = {missing:'缺少執行檔',failed:'啟動或輸出失敗',timeout:'執行逾時',exited:'結束碼 '+r.exitCode};
  return name+' 無法完成檢查（'+reasons[r.outcome]+'）。';
}
/**
 * 將工具回報的路徑對應回已驗證的工作檔，接受工具使用實體路徑的結果。
 * @param {{dir:string,files:string[]}} group
 * @param {string} reported
 */
function reportedFile(group, reported) {
  const file = resolve(group.dir, reported);
  if (group.files.includes(file)) return file;
  return group.files.find(candidate => {
    try { return relative(realpathSync.native(candidate), file) === ''; }
    catch { return false; }
  });
}

/** 解析專案 ESLint 的 JSON，保留訊息嚴重度，包含 HTML。 @param {Options & {cacheLocation?:string}} options @returns {CheckResult} */
export function lintEslint({files,root,run=runTool,cacheLocation,omissions,expired}) {
  const result = empty();
  for (const group of groups({files,root,omissions,expired},'eslint',result)) {
    if (expired?.()) break;
    const args = [group.entry,'--config',group.config,'--format','json'];
    if (cacheLocation && cacheAllowed(root,resolve(root,cacheLocation))) args.push('--cache','--cache-location',resolve(root,cacheLocation));
    args.push('--',...group.files);
    const response = run(process.execPath,args,{cwd:group.dir,timeoutMs:30000});
    if (response.outcome !== 'exited' || ![0,1].includes(response.exitCode??-1)) {
      result.notices.push(failed('ESLint',response)); continue;
    }
    try {
      const report = JSON.parse(response.stdout.toString());
      if (!Array.isArray(report)) throw new Error();
      let recognized = 0;
      for (const item of report) {
        if (typeof item?.filePath !== 'string' || !Array.isArray(item.messages)) throw new Error();
        const file = reportedFile(group, item.filePath);
        if (!file) continue;
        const path = normalizeGlobPath(relative(root,file));
        result.files.push(path);
        for (const m of item.messages) {
          if (![1,2].includes(m?.severity)) continue;
          const rule = typeof m.ruleId === 'string' ? m.ruleId : m.fatal ? 'eslint/parse' : 'eslint';
          result.diagnostics.push({path,line:coordinate(m.line),column:coordinate(m.column),rule,severity:m.severity===2?'error':'warning',message:'ESLint 回報 '+rule+'。',source:'ESLint'});
          recognized++;
        }
      }
      if ((response.exitCode===1 && !recognized) || group.files.some(f=>!result.files.includes(normalizeGlobPath(relative(root,f))))) throw new Error();
    } catch { result.notices.push('ESLint JSON 報告無法完整判讀。'); }
  }
  return result;
}

/** 解析 dotnet format style 的暫存報告，使用明確嚴重度並合併重複項。僅隔離快照可選擇還原及合併專案。 @param {Options & {allowRestore?:boolean,combineProjects?:boolean,now?:()=>number,onTimeout?:()=>void}} options @returns {CheckResult} */
export function lintDotnet({files,root,run=runTool,allowRestore=false,combineProjects=false,omissions,expired,now=()=>performance.now(),onTimeout}) {
  const result = empty();
  const projects=[...groups({files,root,omissions,expired},'dotnet',result)];
  const solution=allowRestore && combineProjects && !expired?.() ? snapshotSolution(root,projects) : undefined;
  // 方案檢查成功即結束。若失敗則保留既有診斷，在同一提交期限內重驗各專案。
  /** @type {Map<string,Diagnostic>} 重驗不得以 warning 掩蓋同一位置的 error。 */
  const seen=new Map();
  for (const group of solution?[solution,...projects]:projects) {
    if (expired?.()) break;
    const batch=group===solution ? solution : undefined;
    let temp,created=false;
    try {
      temp = mkdtempSync(join(realpathSync.native(tmpdir()), 'style-report-'));
      // Roslyn 以實體路徑載入文件；專案參數也使用相同前綴，讓 EditorConfig 生效。
      const directory = realpathSync.native(group.dir);
      const project = join(directory, relative(group.dir, group.entry));
      const args = ['format','style',project,...(allowRestore ? [] : ['--no-restore']),'--verify-no-changes','--severity','info','--include',...group.files.map(f=>relative(group.dir,f)),'--report',temp];
      if (batch) {
        writeFileSync(batch.entry,batch.body,{flag:'wx'});
        created=true;
        args.splice(3,0,'--verbosity','diagnostic');
      }
      const started = now();
      let reportDir = temp;
      let response = run('dotnet',args,{cwd:directory,timeoutMs:120000,
        ...(batch?{env:{MSBUILDDISABLENODEREUSE:'1'}}:{})});
      if (batch && response.outcome==='timeout') {
        result.notices.push(failed('dotnet format style 暫存方案',response));
        break;
      }
      // 僅隔離快照已獲准還原。保留首次錯誤，分開重驗並沿用同一組時間上限。
      if (!batch && allowRestore && response.outcome==='exited' && response.exitCode===4) {
        result.notices.push(failed('dotnet format style 首次執行',response));
        const remaining = () => Math.floor(120000 - (now() - started));
        const budget = remaining();
        if (budget <= 0) { onTimeout?.(); result.notices.push('未剩餘還原時間。'); continue; }
        const restore = run('dotnet',['restore',project,'--disable-parallel'],{cwd:directory,timeoutMs:budget});
        if (restore.outcome!=='exited' || restore.exitCode!==0) {
          result.notices.push(failed('dotnet restore',restore)); continue;
        }
        const timeoutMs = remaining();
        if (timeoutMs <= 0) { onTimeout?.(); result.notices.push('未剩餘重驗時間。'); continue; }
        reportDir = mkdtempSync(join(temp,'retry-'));
        args[args.length-1] = reportDir;
        args.splice(3,0,'--no-restore');
        response = run('dotnet',args,{cwd:directory,timeoutMs});
      }
      if (response.outcome!=='exited' || ![0,2].includes(response.exitCode??-1)) {
        result.notices.push(failed('dotnet format style',response)); continue;
      }
      if (batch && !simplePackageAssets(root,batch.manifests)) {
        result.notices.push('無法確認套件建置資產與方案無關，改為逐專案檢查。');
        continue;
      }
      const trace=batch ? response.stdout.toString()+'\n'+response.stderr.toString() : '';
      const covered=!batch || batch.markers.every(marker=>trace.includes(marker));
      if (!covered) result.notices.push('無法確認暫存方案涵蓋所有專案，改為逐專案檢查。');
      const report = scopedFile(reportDir,'format-report.json');
      if (!report) {
        if (response.exitCode===0 && covered) {
          result.files.push(...group.files.map(f=>normalizeGlobPath(relative(root,f))));
          if (batch) break;
        }
        else result.notices.push('dotnet format 缺少報告，無法判讀 IDE1006 等診斷。');
        continue;
      }
      const data = JSON.parse(readFileSync(report,'utf8').replace(/^\uFEFF/,''));
      if (!Array.isArray(data)) throw new Error();
      let recognized=false;
      let uncertain = false;
      for (const item of data) {
        if (typeof item?.FilePath !== 'string' || !Array.isArray(item.FileChanges)) { uncertain=true; continue; }
        const file = reportedFile(group, item.FilePath);
        if (!file) { if (batch) uncertain=true; continue; }
        const path = normalizeGlobPath(relative(root,file));
        for (const change of item.FileChanges) {
          const rule = change?.DiagnosticId;
          if (typeof rule!=='string' || !/^[A-Za-z][A-Za-z0-9._-]*$/.test(rule)) {uncertain=true;continue;}
          const line = coordinate(change.LineNumber), column = coordinate(change.CharNumber);
          const key = JSON.stringify([path,line,column,rule]);
          recognized=true;
          const severity = /^error$/i.test(change.Severity??'') || /^\s*error\b/i.test(change.FormatDescription??'') ? 'error' : 'warning';
          const prior=seen.get(key);
          if (prior) {
            if (severity==='error') prior.severity='error';
            continue;
          }
          /** @type {Diagnostic} */
          const diagnostic={path,line,column,rule,severity,message:'dotnet format style 回報 '+rule+'。',source:'dotnet format style'};
          seen.set(key,diagnostic);
          result.diagnostics.push(diagnostic);
        }
      }
      if (uncertain || (response.exitCode===2 && !recognized)) {
        result.notices.push('dotnet format 報告含無法判讀的結果，請核對 IDE1006 等診斷。');
        if (batch) continue;
      }
      if (!covered) continue;
      result.files.push(...group.files.map(f=>normalizeGlobPath(relative(root,f))));
      if (batch) break;
    } catch { result.notices.push('dotnet format 暫存報告無法完整判讀。'); }
    finally {
      try { if (created && batch) rmSync(batch.entry,{force:true}); }
      catch { result.notices.push('暫存方案清理失敗。'); }
      // 檔案鎖定等清理錯誤不能覆蓋已確認的診斷。
      try { if (temp) rmSync(temp,{recursive:true,force:true}); }
      catch { result.notices.push('dotnet format 暫存報告清理失敗。'); }
    }
  }
  return result;
}
