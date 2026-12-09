// @ts-check
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { runTool } from './runner.mjs';

const prettierExtensions = new Set(['.ts','.tsx','.js','.jsx','.mjs','.cjs','.html','.scss','.css','.less','.json','.md','.yml','.yaml']);
/** 檢查路徑是否位於指定目錄內。 @param {string} root @param {string} path */
export function isWithin(root,path) {
  const local = relative(root,path);
  return local !== '..' && !local.startsWith('..'+sep) && !isAbsolute(local);
}
/** 取得工作根內的一般檔案，檢查實際路徑以避免連結越界。 @param {string} root @param {string} name */
export function scopedFile(root,name) {
  try {
    const file = resolve(root,name);
    return isWithin(resolve(root),file) && isWithin(realpathSync(root),realpathSync(file)) && statSync(file).isFile() ? file : null;
  } catch { return null; }
}
/** 從檔案的父目錄向上巡覽到工作根。 @param {string} root @param {string} file */
export function* parents(root,file) {
  for (let dir = dirname(file); isWithin(root,dir); dir = dirname(dir)) {
    yield dir;
    if (dir === resolve(root) || dir === dirname(dir)) break;
  }
}
/** 讀取最近安裝之套件指定的 JavaScript 執行入口。 @param {string} root @param {string} file @param {string} name */
export function packageBin(root,file,name) {
  for (const dir of parents(root,file)) {
    const installed = join(dir,'node_modules');
    const pkg = scopedFile(installed,join(installed,name,'package.json'));
    if (!pkg) continue;
    try {
      const metadata = JSON.parse(readFileSync(pkg,'utf8'));
      const bin = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.[name];
      if (typeof bin !== 'string') return null;
      const path = scopedFile(dirname(pkg),bin);
      return path ? {dir,path} : null;
    } catch { return null; }
  }
  return null;
}
const configFiles = ['package.json','package.yaml','.prettierrc',
  ...['json','yml','yaml','json5'].map(ext=>'.prettierrc.'+ext),
  ...['js','ts','mjs','mts','cjs','cts'].flatMap(ext=>['.prettierrc.'+ext,'prettier.config.'+ext]),
  '.prettierrc.toml'];

/** 確認套件描述檔具有頂層 prettier 設定。 @param {string} path @param {string} name */
function hasPackageConfig(path,name) {
  const content = readFileSync(path,'utf8').replace(/^\uFEFF/,'');
  try { return Boolean(JSON.parse(content)?.prettier); }
  catch { if (name === 'package.json') return false; }
  const lines = content.split(/\r?\n/).filter(line=>line.trim() && !/^\s*(?:#|---\s*$|\.\.\.\s*$)/.test(line));
  const indent = lines[0]?.match(/^ */)?.[0] ?? '';
  for (const [index,line] of lines.entries()) {
    if (!line.startsWith(indent)) continue;
    const match = /^(?:prettier|"prettier"|'prettier'):\s*(.*)$/.exec(line.slice(indent.length));
    if (!match) continue;
    const value = match[1].replace(/(?:^|\s+)#.*$/,'').trim();
    return value ? !/^(?:false|null|~|''|"")$/i.test(value) : (lines[index+1]??'').startsWith(indent+' ');
  }
  return false;
}
/** 在工作根內找出 Prettier 使用的設定，避免繼續向上搜尋。 @param {string} root @param {string} file */
function prettierConfig(root,file) {
  for (const dir of parents(root,file)) {
    for (const name of configFiles) {
      const config = scopedFile(root,join(dir,name));
      if (!config) continue;
      if ((name === 'package.json' || name === 'package.yaml') && !hasPackageConfig(config,name)) continue;
      return config;
    }
  }
  return null;
}
/** 排版工作根內支援的檔案，無工具或無適用格式時略過。 @param {{root:string,file:string,run?:typeof runTool}} input */
export function formatFile({file,root,run=runTool}) {
  const path = scopedFile(root,file);
  if (!path || /(?:^|[\\/])(?:node_modules|bin|obj|dist|\.angular|\.git)(?:[\\/]|$)/i.test(relative(root,path))) return null;
  const extension = extname(path).toLowerCase();
  if (extension === '.cs') {
    const cwd = dirname(path);
    return run('dotnet',['format','whitespace',cwd,'--folder','--include',basename(path)],{cwd,timeoutMs:120000});
  }
  if (!prettierExtensions.has(extension)) return null;
  const bin = packageBin(root,path,'prettier');
  if (!bin) return null;
  let temporary;
  try {
    let config = prettierConfig(root,path);
    if (!config) {
      temporary = mkdtempSync(join(tmpdir(),'style-prettier-'));
      config = join(temporary,'empty.json');
      writeFileSync(config,'{}',{flag:'wx'});
    }
    return run(process.execPath,[bin.path,'--config',config,'--write','--ignore-unknown','--log-level','warn',path],{cwd:bin.dir,timeoutMs:30000});
  } finally {
    if (temporary) rmSync(temporary,{recursive:true,force:true});
  }
}
