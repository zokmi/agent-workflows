import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, parse, resolve, sep } from 'node:path';
import { isRemotePath, pathKey } from './paths.mjs';

/** 設定及內容錯誤只回報固定原因，避免輸出私人文件。 */
export class Invalid extends Error {}

/** 每一層均拒絕連結及 Windows 裝置路徑，尚未建立的目錄只檢查現有部分。 */
export function local(input) {
  if (!input || isRemotePath(input) || /^[\\/]{2}/.test(input)) throw new Invalid('只接受本機路徑');
  const full = resolve(input);
  const root = parse(full).root;
  let path = root;
  for (const part of full.slice(root.length).split(sep).filter(Boolean)) {
    if (process.platform === 'win32' && /:|[ .]$/.test(part)) throw new Invalid('路徑不合法');
    path = join(path,part);
    const info = lstatSync(path,{throwIfNoEntry:false});
    if (!info) break;
    if (info.isSymbolicLink() || pathKey(realpathSync.native(path)) !== pathKey(path)) {
      throw new Invalid('路徑含有連結或別名');
    }
  }
  return full;
}

/** 限制單檔大小並拒絕特殊檔案、硬連結及錯誤編碼。 */
export function read(path,limit = 512 * 1024) {
  const file = local(path);
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw new Invalid('檔案型別或大小不符');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(file));
}
