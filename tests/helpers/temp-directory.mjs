import {lstatSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

/** 從實體根建立專屬目錄。清理前重新核對路徑與檔案身分，不跟隨被置換的連結。 */
export function createTempDirectory(t,prefix,root=tmpdir()){
  if(typeof prefix!=='string'||!prefix.trim()||/[\\/:*?"<>|\x00-\x1f]/.test(prefix)||prefix.startsWith('..')){
    throw new Error('不合法的暫存目錄前綴');
  }
  const path=mkdtempSync(join(realpathSync.native(root),prefix));
  const initial=lstatSync(path,{bigint:true});
  t.after(()=>{
    const current=lstatSync(path,{bigint:true,throwIfNoEntry:false});
    if(!current)return;
    if(!current.isDirectory()||current.isSymbolicLink()||current.dev!==initial.dev||
       current.ino!==initial.ino||realpathSync.native(path)!==path){
      throw new Error('測試目錄已變動，停止清理');
    }
    rmSync(path,{recursive:true,maxRetries:3});
  });
  return path;
}
