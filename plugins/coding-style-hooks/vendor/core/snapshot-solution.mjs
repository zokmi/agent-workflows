// @ts-check
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { parents, scopedFile } from './formatter.mjs';

/** @typedef {{dir:string,entry:string,files:string[]}} ProjectGroup */

/** 在快照根層產生只包含選定專案的方案，各專案顯示名稱與 GUID 唯一。 @param {string[]} projects */
function solutionText(projects) {
  const lines=['Microsoft Visual Studio Solution File, Format Version 12.00'];
  const configs=[];
  for (const [index,path] of projects.entries()) {
    const id='{00000000-0000-4000-8000-'+String(index+1).padStart(12,'0')+'}';
    lines.push('Project("{9A19103F-16F7-4668-BE54-9A1E7A4F7556}") = "Check'+index+'", "'+path.replaceAll('/','\\')+'", "'+id+'"','EndProject');
    configs.push('\t\t'+id+'.Debug|Any CPU.ActiveCfg = Debug|Any CPU','\t\t'+id+'.Debug|Any CPU.Build.0 = Debug|Any CPU');
  }
  return [...lines,'Global','\tGlobalSection(SolutionConfigurationPlatforms) = preSolution','\t\tDebug|Any CPU = Debug|Any CPU','\tEndGlobalSection','\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',...configs,'\tEndGlobalSection','EndGlobal',''].join('\r\n');
}

/**
 * 只接受可確認為單一目標、預設編譯項目的 SDK 專案。遇到自訂 MSBuild 語法即沿用逐專案模式。
 * @param {string} entry
 */
function simpleTarget(entry) {
  const source=readFileSync(entry,'utf8').trim();
  if (!/^<Project\s+Sdk=["']Microsoft\.NET\.Sdk["']\s*>/.test(source)) return;
  const targets=[...source.matchAll(/<TargetFramework>\s*(net\d+\.\d+)\s*<\/TargetFramework>/g)];
  if (targets.length!==1) return;
  const rest=source.replace(/^<Project\s+Sdk=["']Microsoft\.NET\.Sdk["']\s*>/,'')
    .replace(/<\/Project>$/,'').replace(targets[0][0],'')
    .replace(/<\/?(?:PropertyGroup|ItemGroup)>/g,'')
    .replace(/<(Nullable|ImplicitUsings)>\s*(?:enable|disable)\s*<\/\1>/g,'')
    .replace(/<PackageReference\s+Include="[\w.-]+"\s+Version="[\w.+-]+"\s*\/>/g,'');
  if (!rest.trim()) return {framework:targets[0][1],packages:source.includes('<PackageReference')};
}

/**
 * 依已核對過相依項與檔案歸屬的群組規劃暫存方案，絕不借用索引內可能漏列專案的方案。
 * @param {string} root 快照根目錄。
 * @param {ProjectGroup[]} groups 受測專案。
 */
export function snapshotSolution(root,groups) {
  if (groups.length<2) return;
  const projects=[],markers=[],manifests=[];
  const directories=new Set(groups.map(group=>group.dir));
  const checked=new Set();
  try {
    for (const group of groups) {
      const path=relative(root,group.entry).split(sep).join('/');
      if (!/^[\p{L}\p{N}_. /-]+\.csproj$/u.test(path) || path.includes('../') ||
          relative(group.entry,realpathSync.native(group.entry))!=='' ||
          group.files.some(file=>relative(root,file).startsWith('-'))) return;
      for (const dir of parents(root,group.entry)) {
        // 父專案的預設 Compile 可能同時納入子專案檔案。
        if (dir!==group.dir && directories.has(dir)) return;
        if (checked.has(dir)) break;
        checked.add(dir);
        if (readdirSync(dir).some(name=>/^Directory\..*\.(props|targets|rsp)$/i.test(name) ||
            (dir!==root && /^(global\.json|nuget\.config)$/i.test(name)))) return;
      }
      const target=simpleTarget(group.entry);
      if (!target) return;
      if (target.packages) manifests.push(join(group.dir,'obj','project.assets.json'));
      projects.push(path);
      const name=basename(group.entry).slice(0,-7);
      // 驗證每個專案都出現在 Roslyn 載入的設定中，避免僅依退出碼判定涵蓋。
      markers.push(join(group.dir,'obj','Debug',target.framework,name+'.GeneratedMSBuildEditorConfig.editorconfig'));
    }
    return {dir:root,entry:join(root,'CodingStyle-'+randomUUID()+'.sln'),files:groups.flatMap(g=>g.files),
      body:solutionText(projects),markers,manifests};
  } catch { return; }
}

/**
 * 還原後檢查直接與間接套件。建置匯入、分析器或來源檔可能依方案環境改變檢查範圍。
 * @param {string} root 暫存快照。
 * @param {string[]} manifests 有套件參照的專案還原清單。
 */
export function simplePackageAssets(root,manifests) {
  return manifests.every(path=>{
    const file=scopedFile(root,path);
    if (!file) return false;
    const {libraries}=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    const packages=Object.values(libraries);
    return packages.length>0 && packages.every(pkg=>pkg.type==='package' &&
      Array.isArray(pkg.files) && pkg.files.length>0 &&
      pkg.files.every((/** @type {string} */ name)=>typeof name==='string' &&
        !/^(?:build[^/\\]*|analyzers|contentFiles)[/\\]/i.test(name)));
  });
}
