import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Conflict, Invalid, local, snapshot } from './source.mjs';

/** 固定本機提交，逐檔比對 Git blob，不執行 checkout、篩選器或網路抓取。 */
export function verifyGit(path,source,commit) {
  if (commit === undefined) return;
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Invalid('須指定完整 Git 提交識別碼');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_ALLOW_PROTOCOL = '';
  env.GIT_NO_REPLACE_OBJECTS = '1';
  /** 只讀取本機 Git 物件，不回顯路徑或錯誤內容。 */
  function git(...args) {
    const result = spawnSync('git',args,{cwd:local(path),env,timeout:10000,encoding:'utf8',windowsHide:true});
    if (result.status !== 0) throw new Invalid('無法讀取本機 Git 提交');
    return result.stdout;
  }
  if (git('cat-file','-t',commit).trim() !== 'commit') throw new Invalid('須指定 Git 提交');
  const entries = git('ls-tree','-rz',commit,'--','.').split('\0').filter(Boolean);
  if (entries.length !== source.files.size) throw new Conflict('檔案清單與 Git 提交不符');
  for (const entry of entries) {
    const match = /^100644 blob ([a-f0-9]+)\t(.+)$/.exec(entry);
    if (!match || !source.files.has(match[2])) throw new Conflict('Git 文件路徑或類型不符');
    const bytes = Buffer.from(source.files.get(match[2]));
    const id = createHash(commit.length === 40 ? 'sha1' : 'sha256')
      .update('blob '+bytes.length+'\0').update(bytes).digest('hex');
    if (id !== match[1]) throw new Conflict('文件內容與 Git 提交不符，請核對換行與未提交修改');
  }
}

/** 僅回傳目前範圍已核准的版本及其來源識別。 */
export function versions(item) {
  const rows = item.versions ?? [];
  if (!Array.isArray(rows)) throw new Invalid('版本清單格式錯誤');
  return rows.map(({digest,commit}) => {
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
        (commit !== undefined && (typeof commit !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)))) {
      throw new Invalid('版本格式錯誤');
    }
    return {digest,commit};
  });
}

/** 讀取前先核對版本歸屬，拒絕竄改的私人副本。 */
export function restore(home,item,digest) {
  if (!versions(item).some(row => row.digest === digest)) throw new Conflict('此範圍未登記該版本');
  const source = snapshot(local(join(home,'.agent-workflows/versions',digest)),item.name);
  if (source.digest !== digest) throw new Conflict('私人版本內容已變更');
  return source;
}

/** 先在私人目錄完整寫入並複驗，再以內容雜湊命名，未登記的檔案不能用於回復。 */
export function remember(home,item,source,commit) {
  const {digest,files} = source;
  const rows = versions(item);
  if (!rows.some(row => row.digest === digest && row.commit === commit)) rows.push({digest,commit});
  item.versions = rows;
  const path = local(join(home,'.agent-workflows/versions',digest));
  if (!lstatSync(path,{throwIfNoEntry:false})) {
    mkdirSync(dirname(path),{recursive:true,mode:0o700});
    const temp = mkdtempSync(join(dirname(path),'.pending-'));
    for (const [file,text] of files) {
      const dest = join(temp,file);
      mkdirSync(dirname(dest),{recursive:true,mode:0o700});
      writeFileSync(dest,text,{flag:'wx',mode:0o600});
    }
    if (snapshot(temp,item.name).digest !== digest) throw new Conflict('版本寫入驗證失敗');
    renameSync(temp,path);
  }
  restore(home,item,digest);
}
