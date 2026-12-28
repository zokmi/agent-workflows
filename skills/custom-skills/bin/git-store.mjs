import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { Conflict, Invalid, local, validateFiles } from './source.mjs';

/** 鎖定 GitHub.com 私人倉庫的識別碼，拒絕重新導向、公開或封存的來源。 */
export function privateId(repo,details) {
  if (details?.private !== true || details.visibility !== 'private' || details.archived !== false ||
      details.full_name?.toLowerCase() !== repo.toLowerCase() || !Number.isSafeInteger(details.id)) {
    throw new Invalid('無法確認指定 GitHub 私人倉庫');
  }
  return 'github:'+details.id;
}

/** 不接受專案提供的 Git 參數、任意 URL、環境覆寫或自訂傳輸協定。 */
function connection(repo,cwd) {
  const disk = isAbsolute(repo);
  if (!disk && !/^[a-z\d][a-z\d-]*\/[a-z\d_][a-z\d_.-]*$/i.test(repo)) {
    throw new Invalid('請指定 GitHub owner/repo 或本機 bare 倉庫的絕對路徑');
  }
  if (disk) {
    const path = local(repo);
    return {disk,id:path,url:path};
  }
  const result = spawnSync('gh',['api','--hostname','github.com','repos/'+repo],
    {cwd,encoding:'utf8',windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe']});
  if (result.status !== 0) throw new Invalid('請核對 gh 登入與私人倉庫權限');
  return {disk,id:privateId(repo,JSON.parse(result.stdout)),url:'https://github.com/'+repo+'.git'};
}

/** 只從普通 Git blob 重建文件，不 checkout、載入 Git 設定或跟隨連結。 */
function download(git,head,name) {
  const entries = git(['ls-tree','-rlz',head]).split('\0').filter(Boolean);
  let total = 0;
  if (entries.length > 64) throw new Invalid('遠端文件過多');
  const files = entries.map(entry=>{
    const m = /^100644 blob ([a-f0-9]{40}) +([0-9]+)\t(.+)$/.exec(entry);
    if (!m || Number(m[2]) > 512*1024 || (total += Number(m[2])) > 2*1024*1024) {
      throw new Invalid('遠端含不支援的內容');
    }
    return [m[3],git(['cat-file','blob',m[1]])];
  });
  return validateFiles(name,files);
}

/** 只建立已驗證快照的樹，避免加入工作區、索引、使用者資料或其他技能。 */
function upload(git,url,ref,head,source) {
  const root = [], folders = new Map();
  for (const [file,text] of source.files) {
    const oid = git(['hash-object','-w','--stdin'],text).trim();
    const [dir,leaf] = file.split('/');
    if (leaf && !folders.has(dir)) folders.set(dir,[]);
    const target = leaf ? folders.get(dir) : root;
    target.push('100644 blob '+oid+'\t'+(leaf ?? file)+'\0');
  }
  for (const [dir,entries] of folders) {
    const sub = git(['mktree','-z'],entries.join('')).trim();
    root.push('040000 tree '+sub+'\t'+dir+'\0');
  }
  const tree = git(['mktree','-z'],root.join('')).trim();
  const commit = git(['commit-tree',tree,...head?['-p',head]:[],'-m','sync: '+source.name]).trim();
  // 新提交的唯一父節點必為前次核對的 head，租約也防止分支在傳輸前被刪除。
  git(['push','--no-follow-tags','--force-with-lease='+ref+':'+(head??''),url,commit+':'+ref]);
  return commit;
}

/** 在一次性 bare 倉庫中傳輸單一分支，不使用任何專案的 working tree。 */
export function withStore(repo,ref,run) {
  const parent = realpathSync.native(tmpdir());
  const cwd = mkdtempSync(join(parent,'private-skills-'));
  try {
    const {id,disk,url} = connection(repo,cwd);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)));
    Object.assign(env,{GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_CONFIG_NOSYSTEM:'1',
      GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_ALLOW_PROTOCOL:disk?'file':'https',
      GIT_AUTHOR_NAME:'Custom Skills',GIT_COMMITTER_NAME:'Custom Skills',
      GIT_AUTHOR_EMAIL:'skills@localhost.invalid',GIT_COMMITTER_EMAIL:'skills@localhost.invalid'});
    /** 固定參數啟動 Git，失敗不回顯私人路徑、憑證與 Git 訊息。 */
    function git(args,input) {
      const cmd = ['-c','core.hooksPath='+join(cwd,'no-hooks'),'-c','http.followRedirects=false',
        '-c','credential.helper=!gh auth git-credential','-c','gc.auto=0',...args];
      const result = spawnSync('git',cmd,{cwd,env,input,windowsHide:true,timeout:60000,maxBuffer:3*1024*1024});
      if (result.status !== 0) throw new Conflict('Git 傳輸失敗，請核對權限、網路及遠端版本');
      return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(result.stdout);
    }
    git(['init','--bare','--template=','--object-format=sha1']);
    if (disk && git(['--git-dir='+url,'rev-parse','--is-bare-repository']).trim() !== 'true') {
      throw new Invalid('只接受可信的本機 bare 倉庫');
    }
    const line = git(['ls-remote','--refs',url,ref]).trim();
    const head = line ? line.split('\t')[0] : null;
    if (head && (!/^[0-9a-f]{40}$/.test(head) || line !== head+'\t'+ref)) throw new Invalid('遠端識別碼不符');
    return run({id,head,
      pull(name,previous) {
        // 首次匯入或遠端未變時只抓最新提交，追蹤更新才需核對祖先。
        const history = previous && previous !== head;
        git(['fetch','--no-tags','--no-recurse-submodules',...history?[]:['--depth=1'],url,ref]);
        if (git(['rev-parse','FETCH_HEAD']).trim() !== head) throw new Conflict('遠端已更新，請重新預覽');
        if (history) git(['merge-base','--is-ancestor',previous,head]);
        return download(git,head,name);
      },
      push(source) {
        if (!disk && connection(repo,cwd).id !== id) throw new Conflict('遠端身分變更');
        return upload(git,url,ref,head,source);
      },
    });
  } finally {
    if (dirname(cwd) === parent) rmSync(cwd,{recursive:true,force:true});
  }
}
