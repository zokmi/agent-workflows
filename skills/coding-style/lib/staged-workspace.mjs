// @ts-check
import { closeSync, fstatSync, openSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { isWithin, parents } from './formatter.mjs';

/** 核對索引路徑，避免特殊元件、裝置名稱或 Windows 路徑別名。 @param {string} base @param {string} file */
function destination(base,file) {
  const parts=file.split('/');
  if (isAbsolute(file) || win32.isAbsolute(file) || file.includes('\0') ||
      parts.some(p=>!p || p==='.' || p==='..' || /^\.git$/i.test(p)) ||
      (process.platform==='win32' && parts.some(p=>/[\\:<>"|?*\x00-\x1f]|[. ]$/.test(p) || /^(?:con|aux|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)))) {
    throw new Error('索引含無法安全重建的路徑。');
  }
  const target=resolve(base,file);
  if (!isWithin(base,target)) throw new Error('索引路徑超出快照。');
  return target;
}

/**
 * 核對安裝樹的套件連結。工作區套件指回可變的原始碼時，僅略過 ESLint。
 * @param {()=>void} [checkpoint] 核對整體時限。
 * @param {string} installed 已解析的 node_modules。
 */
function checkInstalledPackages(installed,checkpoint) {
  const seen=new Set();
  /** 巡覽套件、scope 與套件內的相依目錄。 @param {string} dir */
  function visit(dir) {
    if (!lstatSync(dir,{throwIfNoEntry:false})) return;
    const actual=realpathSync.native(dir);
    if (!isWithin(installed,actual)) throw new Error('工作區套件連結無法投影到索引。');
    if (seen.has(actual)) return;
    seen.add(actual);
    for(const entry of readdirSync(actual,{withFileTypes:true})) {
      checkpoint?.();
      if (entry.name.startsWith('.') && entry.name!=='.pnpm') continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const path=join(actual,entry.name);
      const target=entry.isSymbolicLink()?realpathSync.native(path):path;
      if (!isWithin(installed,target)) throw new Error('工作區套件連結無法投影到索引。');
      if (entry.name.startsWith('@') || entry.name==='.pnpm' || entry.name==='node_modules') visit(target);
      else if (statSync(target).isDirectory()) visit(join(target,'node_modules'));
    }
  }
  visit(installed);
}

/** 僅連結受測檔案上層專案安裝的 node_modules，避免投影其他工作檔。 @param {string} root @param {string} temp @param {string[]} files @param {()=>void} [checkpoint] 核對整體時限。 */
function linkPackages(root,temp,files,checkpoint) {
  const dirs=new Set(files.flatMap(file=>[...parents(root,destination(root,file))]));
  const checked=new Set();
  for(const directory of dirs) {
    if (!lstatSync(directory,{throwIfNoEntry:false})) continue;
    if (!isWithin(realpathSync.native(root),realpathSync.native(directory))) throw new Error('工具目錄位於工作根外。');
    const installed=join(directory,'node_modules');
    if (!lstatSync(installed,{throwIfNoEntry:false})) continue;
    const actual=realpathSync.native(installed);
    if (basename(actual).toLowerCase()!=='node_modules' || !statSync(actual).isDirectory()) throw new Error('無法確認工具相依目錄。');
    if (!checked.has(actual)) {checkInstalledPackages(actual,checkpoint);checked.add(actual);}
    const link=join(temp,relative(root,directory),'node_modules');
    if (lstatSync(link,{throwIfNoEntry:false})) continue;
    if (!isWithin(temp,realpathSync.native(dirname(link)))) throw new Error('工具連結位置越出快照。');
    mkdirSync(dirname(link),{recursive:true});
    symlinkSync(actual,link,process.platform==='win32'?'junction':'dir');
  }
}

/**
 * 從索引 blob 建立暫存專案，先寫入一般檔，再驗證與建立內部連結。
 * @template T
 * @param {{staged:import('./git.mjs').StagedSnapshot,root:string,neededTools:{eslint:string[],dotnet:string[]},checkpoint?:()=>void}} options
 * @param {(workspace:string,availability:{eslint:boolean,notices:string[],omissions:Map<string,string>})=>T} callback 同步執行外部檢查。
 * @returns {T}
 */
export function withStagedWorkspace({staged,root,neededTools,checkpoint},callback) {
  const temp=mkdtempSync(join(realpathSync.native(tmpdir()), 'coding-style-staged-'));
  try {
    /** @type {Map<string,string>} */
    const links=new Map();
    const files=[];
    /** @type {string[]} */
    const notices=[];
    /** @type {Map<string,string>} 快照相對路徑及省略的 Git 模式。 */
    const omissions=new Map();
    for (const [file,entry] of staged.entries) {
      checkpoint?.();
      destination(temp,file);
      if (!['100644','100755','120000'].includes(entry.mode)) {
        omissions.set(file,entry.mode);
        notices.push('子模組或特殊項目未重建，依賴此路徑的結果未驗：'+file);
        continue;
      }
      files.push(file);
    }
    /** 將大型 blob 直接寫入已驗證的暫存一般檔並核對大小。 @param {string} file @param {number} size @param {(fd:number)=>void} write */
    function materialize(file,size,write) {
      const target=destination(temp,file);
      mkdirSync(dirname(target),{recursive:true});
      const fd=openSync(target,'wx',staged.entries.get(file)?.mode==='100755'?0o755:0o644);
      try {
        write(fd);
        if (fstatSync(fd).size!==size) throw new Error('索引 blob 大小與暫存檔不符。');
      } finally {closeSync(fd);}
    }
    for (const [file,data] of staged.readMany(files,materialize)) {
      checkpoint?.();
      const target=destination(temp,file);
      mkdirSync(dirname(target),{recursive:true});
      const mode=staged.entries.get(file)?.mode;
      if (mode==='120000') {
        const local=new TextDecoder('utf-8',{fatal:true}).decode(data);
        const to=resolve(dirname(target),local);
        if (!local || win32.isAbsolute(local) || isAbsolute(local) || !isWithin(temp,to)) {
          omissions.set(file,mode);
          notices.push('越界符號連結未重建，依賴此路徑的結果未驗：'+file);
          continue;
        }
        links.set(target,to);
      } else writeFileSync(target,data,{flag:'wx',mode:mode==='100755'?0o755:0o644});
    }
    while (links.size) {
      const before=links.size;
      for(const [target,to] of links) {
        checkpoint?.();
        if (!lstatSync(to,{throwIfNoEntry:false})) continue;
        try {
          if (!isWithin(temp,realpathSync.native(to))) throw new Error();
          symlinkSync(to,target,statSync(to).isDirectory()?(process.platform==='win32'?'junction':'dir'):'file');
        } catch {omissions.set(relative(temp,target),'120000');notices.push('符號連結未重建，依賴此路徑的結果未驗：'+relative(temp,target));}
        links.delete(target);
      }
      if (links.size===before) {
        for (const path of links.keys()) {
          omissions.set(relative(temp,path),'120000');
          notices.push('索引符號連結無法解析，依賴此路徑的結果未驗：'+relative(temp,path));
        }
        break;
      }
    }
    let eslint=true;
    try {linkPackages(root,temp,neededTools.eslint,checkpoint);} catch (error) {
      eslint=false;
      notices.push(error instanceof Error && error.message==='工作區套件連結無法投影到索引。'
        ? '工作區套件連結無法投影到索引，ESLint 未驗。' : '無法連結索引快照需要的套件，ESLint 未驗。');
    }
    checkpoint?.();
    return callback(temp,{eslint,notices,omissions});
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
}
