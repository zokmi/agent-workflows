// @ts-check
import { copyFileSync, lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { runTool } from './runner.mjs';

/** @typedef {typeof runTool} Run */
/**
 * @typedef {object} IndexEntry
 * @property {string} oid Git 物件識別碼。
 * @property {string} mode Git 索引中的檔案模式。
 */
/**
 * @typedef {object} StagedSnapshot
 * @property {Map<string, IndexEntry>} entries 候選索引中的項目，包含未異動的版控檔案。
 * @property {string[]} paths 候選中仍存在且具有暫存異動的路徑。
 * @property {(paths:string[],large?:(file:string,size:number,write:(fd:number)=>void)=>void) => IterableIterator<[string,Buffer]>} readMany 逐批讀取一般檔及符號連結的固定 blob。
 * @property {(path: string) => Buffer|null} read 以 Git blob 位元組讀取候選中的一般檔案。
 */

const gitOptions = ['--no-replace-objects', '-c', 'core.fsmonitor=false'];
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * 以 Git 子指令及程序結果組成錯誤訊息，避免帶入 Git 的輸出內容。
 * @param {string} command Git 子指令。
 * @param {import('./runner.mjs').ToolResult} result 程序執行結果。
 * @returns {Error}
 */
function gitFailure(command, result) {
  const detail = {
    exited: `結束碼 ${result.exitCode}`,
    missing: '找不到 Git',
    timeout: '逾時',
    failed: '無法執行',
  };
  return new Error(`Git ${command} 執行失敗（${detail[result.outcome]}）。`);
}

/**
 * 取得指定 Git 指令的完整輸出，失敗時帶出指令與結果。
 * @param {string} root Git 工作目錄根路徑。
 * @param {Run} run 工具執行器。
 * @param {string[]} args Git 子指令及參數。
 * @param {import('./runner.mjs').ToolOptions} [options] 工具選項。
 * @returns {Buffer}
 */
function readGit(root, run, args, options) {
  const result = run('git', [...gitOptions, ...args], { cwd: root, ...options });
  if (result.outcome !== 'exited' || result.exitCode !== 0) {
    throw gitFailure(args[0], result);
  }
  return result.stdout;
}

/**
 * 解碼 NUL 分隔的 Git 輸出，保留名稱中間的空格和換行。
 * @param {Buffer} bytes Git 指令輸出的原始位元組。
 * @returns {string[]}
 */
function splitRecords(bytes) {
  try {
    const records = utf8.decode(bytes).split('\0');
    if (records.pop() === '') return records;
  } catch (error) {
    throw new Error('Git 路徑無法以 UTF-8 解碼。', { cause: error });
  }
  throw new Error('Git 路徑清單缺少 NUL 結尾。');
}

/**
 * 取得目前所在的 Git 工作目錄根路徑。
 * @param {string} cwd 呼叫時所在的目錄。
 * @param {Run} [run] 工具執行器。
 * @returns {string|null} 根路徑。缺少 Git 或沒有 Git 工作目錄時回傳 null。
 * @throws {Error} 無法執行 Git 或判定工作目錄根路徑時拋出。
 */
export function gitRoot(cwd, run = runTool) {
  const result = run('git', [...gitOptions, 'rev-parse', '--show-toplevel'], {
    cwd,
    env: { LC_ALL: 'C', LANGUAGE: 'C' },
  });
  if (result.outcome === 'missing') return null;
  if (result.outcome === 'exited' && result.exitCode === 0) {
    const top = result.stdout.toString('utf8').replace(/\r?\n$/, '');
    if (!isAbsolute(top)) throw new Error('Git 回傳的工作目錄根路徑有誤。');
    return resolve(cwd, top);
  }
  const noWorktree = /^fatal: (?:not a git repository \(|this operation must be run in a work tree(?:\r?\n|$))/;
  if (result.outcome === 'exited' && result.exitCode === 128 &&
      noWorktree.test(result.stderr.toString('utf8'))) return null;
  throw gitFailure('rev-parse', result);
}

/**
 * 確認檔案存在且解析後仍位於工作目錄內。
 * @param {string} root 已解析的工作目錄根路徑。
 * @param {string} path Git 回傳的相對路徑。
 * @returns {boolean}
 */
function isWorktreeFile(root, path) {
  const target = resolve(root, path);
  try {
    if (!lstatSync(target, { throwIfNoEntry: false })?.isFile()) return false;
    const within = relative(root, realpathSync.native(target));
    return within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within);
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/**
 * 聯集暫存、未暫存及未忽略的新檔，篩出可從工作目錄讀取的檔案。
 * @param {string} root Git 工作目錄根路徑。
 * @param {Run} [run] 工具執行器。
 * @returns {string[]} 按路徑排序的現存檔案。
 */
export function changedPaths(root, run = runTool) {
  const args = ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'];
  const records = splitRecords(readGit(root, run, args, { env: { GIT_OPTIONAL_LOCKS: '0' } }));
  const paths = records.map((record) => record.slice(3));
  const realRoot = realpathSync.native(root);
  return [...new Set(paths)].filter((path) => isWorktreeFile(realRoot, path)).sort();
}

/**
 * 從 Git raw diff 取出路徑，記錄與路徑以 NUL 成對分隔。
 * @param {Buffer} bytes Git raw diff 輸出。
 * @returns {Set<string>}
 */
function changedIndexPaths(bytes) {
  const records = splitRecords(bytes);
  if (records.length % 2 !== 0) throw new Error('Git 索引差異記錄不完整。');
  const paths = new Set();
  for (let i = 0; i < records.length; i += 2) {
    if (!records[i].startsWith(':')) throw new Error('Git 索引差異記錄格式有誤。');
    paths.add(records[i + 1]);
  }
  return paths;
}

/**
 * 逐批讀取固定識別碼的 blob，核對每個標頭與長度後才交付。
 * @param {string} root
 * @param {Run} run
 * @param {string[]} oids
 * @param {number} [maxBuffer] 已查證的單一物件所需容量。
 */
function batchBlobs(root, run, oids, maxBuffer=32*1024*1024) {
  const bytes = readGit(root, run, ['cat-file','--batch'], {input:Buffer.from(oids.join('\n')+'\n'),maxBuffer});
  let offset=0;
  return oids.map(oid=>{
    const newline=bytes.indexOf(10,offset);
    const header=bytes.subarray(offset,newline).toString('ascii').split(' ');
    const size=Number(header[2]), end=newline+1+size;
    if (newline<0 || header[0]!==oid || header[1]!=='blob' || !Number.isSafeInteger(size) || size<0 || bytes[end]!==10) {
      throw new Error('Git blob 不存在或長度與標頭不符。');
    }
    offset=end+1;
    return bytes.subarray(newline+1,end);
  });
}

/**
 * 依固定 OID 查詢物件長度，以決定批次或直接串流。
 * @param {string} root @param {Run} run @param {string[]} oids
 */
function blobSizes(root,run,oids) {
  const bytes=readGit(root,run,['cat-file','--batch-check'],{input:Buffer.from(oids.join('\n')+'\n')});
  const rows=bytes.toString('ascii').trimEnd().split('\n');
  return oids.map((oid,i)=>{
    const [actual,type,length]=rows[i]?.split(' ')??[];
    const size=Number(length);
    if (actual!==oid || type!=='blob' || !Number.isSafeInteger(size) || size<0) throw new Error('無法確認索引 blob 長度。');
    return size;
  });
}

/**
 * 固定索引比較的 HEAD。尚無提交時以 Git 計算空樹的識別碼。
 * @param {string} root Git 工作目錄根路徑。
 * @param {Run} run 工具執行器。
 * @returns {string}
 */
function readHeadComparator(root, run) {
  const head = run('git', [...gitOptions, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd: root });
  if (head.outcome !== 'exited' || (head.exitCode !== 0 && head.exitCode !== 1)) {
    throw gitFailure('rev-parse', head);
  }
  const bytes = head.exitCode === 0
    ? head.stdout
    : readGit(root, run, ['hash-object', '-t', 'tree', '--stdin'], { input: Buffer.alloc(0) });
  const oid = bytes.toString('ascii').trim();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) {
    throw new Error('Git 回傳的索引比較基準有誤。');
  }
  return oid;
}

/**
 * 複製目前索引，從同一副本取得候選差異與固定的 blob 識別碼。
 * @param {string} root Git 工作目錄根路徑。
 * @param {Run} [run] 工具執行器。
 * @returns {StagedSnapshot} 索引候選及其原始內容的讀取介面。
 */
export function readStaged(root, run = runTool) {
  const indexPath = readGit(root, run, ['rev-parse', '--git-path', 'index'])
    .toString('utf8').replace(/\r?\n$/, '');
  const directory = mkdtempSync(join(tmpdir(), 'coding-style-index-'));
  const index = join(directory, 'index');
  /** @type {Map<string, IndexEntry>} */
  const entries = new Map();
  /** @type {string[]} */
  let paths;
  try {
    try {
      copyFileSync(resolve(root, indexPath), index);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
    }
    const options = { env: { GIT_INDEX_FILE: index } };
    const stage = splitRecords(readGit(root, run, ['ls-files', '--stage', '-z'], options));
    for (const item of stage) {
      const entry = /^([0-7]{6}) ([0-9a-f]+) ([0-3])\t([\s\S]+)$/.exec(item);
      if (!entry) throw new Error('Git 索引項目格式有誤。');
      const [, mode, oid, stageNumber, file] = entry;
      if (stageNumber !== '0') throw new Error('Git 索引存在未解決的合併衝突，無法取得完整候選。');
      entries.set(file, { oid, mode });
    }

    const diff = ['diff', '--cached', '--raw', '-z', '--no-renames', '--no-abbrev', '--no-ext-diff'];
    const comparator = readHeadComparator(root, run);
    const changed = changedIndexPaths(readGit(root, run, [...diff, '--ita-invisible-in-index', comparator, '--'], options));
    const visible = changedIndexPaths(readGit(root, run, [...diff, '--ita-visible-in-index', comparator, '--'], options));
    for (const file of visible) {
      if (!changed.has(file)) entries.delete(file);
    }
    paths = [...changed].filter((file) => entries.has(file)).sort();
  } finally {
    // 此目錄由本次呼叫的 mkdtempSync 建立，僅容納索引副本。
    rmSync(directory, { recursive: true, force: true });
  }

  return {
    entries,
    paths,
    /**
     * 依快照中的模式及物件識別碼讀取一般檔案，保留原始位元組。
     * @param {string} path Git 相對路徑。
     * @returns {Buffer|null}
     */
    read(path) {
      const entry = entries.get(path);
      if (entry?.mode !== '100644' && entry?.mode !== '100755') return null;
      return batchBlobs(root,run,[entry.oid])[0];
    },
    /**
     * 依物件長度分批讀取；大型一般檔案可由呼叫方提供已驗證的目的檔描述元。
     * @param {string[]} files
     * @param {(file:string,size:number,write:(fd:number)=>void)=>void} [large]
     */
    *readMany(files,large) {
      const limit=8*1024*1024;
      for(let i=0;i<files.length;i+=128) {
        const chunk=files.slice(i,i+128);
        const oids=chunk.map(file=>{
          const entry=entries.get(file);
          if (!entry || !['100644','100755','120000'].includes(entry.mode)) throw new Error('無法取得索引檔案。');
          return entry.oid;
        });
        const sizes=blobSizes(root,run,oids);
        let start=0;
        while(start<chunk.length) {
          const size=sizes[start], file=chunk[start], oid=oids[start];
          const symlink=entries.get(file)?.mode==='120000';
          if (symlink && size>128*1024) {
            // 超過任何可投影的連結路徑長度時，交由快照以空目標記錄為省略。
            yield /** @type {[string,Buffer]} */ ([file,Buffer.alloc(0)]);
            start++;
            continue;
          }
          if (size>limit && large && entries.get(file)?.mode!=='120000') {
            large(file,size,fd=>{readGit(root,run,['cat-file','blob',oid],{stdoutFd:fd});});
            start++;
            continue;
          }
          if (size+160>32*1024*1024) throw new Error('單一索引檔案超出記憶體讀取上限。');
          let end=start+1, total=size+160;
          while(end<chunk.length && (entries.get(chunk[end])?.mode!=='120000' || sizes[end]<=128*1024) && total+sizes[end]+160<=limit) {total+=sizes[end]+160;end++;}
          const blobs=batchBlobs(root,run,oids.slice(start,end),total);
          for (const [j,bytes] of blobs.entries()) yield /** @type {[string,Buffer]} */ ([chunk[start+j],bytes]);
          start=end;
        }
      }
    },
  };
}

/**
 * 從可信啟動目錄查詢已登記的工作樹，在任何目標目錄啟動工具前核對範圍。
 * @param {string} launchDir 主機傳入的啟動專案。
 * @param {string} eventDir 事件的 cwd。
 * @param {string} targetDir 實際檢查目標。
 * @param {Run} run Git 執行器。
 * @returns {{root:string,git:string|null,target:string}|null}
 */
export function hookProjectScope(launchDir,eventDir,targetDir,run) {
  if (![launchDir,eventDir,targetDir].every(path=>isAbsolute(path) && !path.includes('\0'))) return null;
  const launchPath = resolve(launchDir);
  const launch = realpathSync.native(launchPath);
  const anchor=gitRoot(launch,run);
  const origin=anchor?realpathSync.native(anchor):launch;
  /** 核對實體目錄與原始路徑皆在受信任根下。 @param {string} root @param {string} path */
  function inside(root,path) {
    const local=relative(root,path);
    return !isAbsolute(local) && local!=='..' && !local.startsWith('..'+sep);
  }
  let aliasPrefix = launchPath;
  let actualPrefix = launch;
  // 從主機提供的啟動路徑找出可證實等價的上層前綴。
  while (aliasPrefix !== actualPrefix && basename(aliasPrefix).toLowerCase() === basename(actualPrefix).toLowerCase()) {
    const aliasParent = dirname(aliasPrefix);
    const actualParent = dirname(actualPrefix);
    if (aliasParent === aliasPrefix || actualParent === actualPrefix ||
        relative(realpathSync.native(aliasParent), actualParent) !== '') break;
    aliasPrefix = aliasParent;
    actualPrefix = actualParent;
  }
  /** 只改寫已核對的前綴，保留工作根以下各節以檢查巢狀 Git。 @param {string} path */
  function normalize(path) {
    return aliasPrefix !== actualPrefix && inside(aliasPrefix, path)
      ? resolve(actualPrefix, relative(aliasPrefix, path))
      : path;
  }
  eventDir = normalize(eventDir);
  targetDir = normalize(targetDir);
  /** 避免穿越未登記的巢狀儲存庫。 @param {string} root @param {string} path */
  function member(root,path) {
    if (!inside(root,path)) return false;
    const real=realpathSync.native(path);
    if (!inside(root,real)) return false;
    for(const start of [path,real]) {
      for(let dir=resolve(start);relative(root,dir)!=='';dir=dirname(dir)) {
        if (lstatSync(join(dir,'.git'),{throwIfNoEntry:false})) return false;
      }
    }
    return true;
  }
  if (!inside(origin,launch)) return null;
  let eventTrusted=member(origin,eventDir);
  let targetRoot=member(origin,targetDir)?origin:null;
  if (eventTrusted && targetRoot) {
    if (!anchor) {
      for(let dir=origin;;dir=dirname(dir)) {
        if (lstatSync(join(dir,'.git'),{throwIfNoEntry:false})) return null;
        if (dir===dirname(dir)) break;
      }
    }
    return { root: origin, git: anchor ? origin : null, target: targetDir };
  }
  if (!anchor) return null;
  const records=splitRecords(readGit(origin,run,['worktree','list','--porcelain','-z']));
  /** 確認已登記路徑仍使用啟動專案的 Git 儲存庫。 @param {string} root */
  function common(root) {
    const path=readGit(root,run,['rev-parse','--path-format=absolute','--git-common-dir']).toString('utf8').replace(/\r?\n$/,'');
    return realpathSync.native(path);
  }
  let expectedCommon;
  for(const record of records) {
    if (!record.startsWith('worktree ')) continue;
    const registered = normalize(resolve(record.slice(9)));
    if (relative(registered,origin)==='') continue;
    const checkEvent=!eventTrusted && inside(registered,eventDir);
    const checkTarget=!targetRoot && inside(registered,targetDir);
    if (!checkEvent && !checkTarget) continue;
    const actual=realpathSync.native(registered);
    const hasEvent=checkEvent && member(actual,eventDir);
    const hasTarget=checkTarget && member(actual,targetDir);
    if (!hasEvent && !hasTarget) continue;
    expectedCommon??=common(origin);
    if (relative(expectedCommon,common(actual))!=='') continue;
    if (hasEvent) eventTrusted=true;
    if (hasTarget) targetRoot=actual;
    if (eventTrusted && targetRoot) return { root: targetRoot, git: targetRoot, target: targetDir };
  }
  return null;
}
