import { gitPaths } from './git-context.mjs';
import { boundedGit } from './verification.mjs';
import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

/** 以固定代碼停止不支援的候選，不輸出私人路徑與檔案內容。 */
export function reject(reason) {
  throw Object.assign(new Error(reason), { reason });
}

/** 對結構化證據取 SHA-256，保留欄位與陣列邊界。 */
export function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** 使用無損 NUL 分隔，不接受非 UTF-8 路徑。 */
function names(bytes) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).split('\0').filter(Boolean);
}

/** 逐筆核對完整工作樹原始位元組，不跟隨符號連結。 */
function rawDigest(entries, paths, worktree) {
  const hash = createHash('sha256');
  for (const entry of entries) {
    const match = /^(100644|100755|120000) [a-f0-9]+ 0\t([\s\S]+)$/.exec(entry);
    if (!match) reject('unsupported-entry');
    const [, mode, path] = match;
    if (!paths.delete(path)) reject('scope-mismatch');
    const file = join(worktree, path);
    const stat = lstatSync(file);
    if (mode === '120000' ? !stat.isSymbolicLink() : !stat.isFile()) reject('unsupported-entry');
    const bytes = stat.isSymbolicLink() ? readlinkSync(file, { encoding: 'buffer' }) : readFileSync(file);
    hash.update(JSON.stringify([path, mode, stat.mode, createHash('sha256').update(bytes).digest('hex')]));
  }
  for (const path of paths) {
    if (lstatSync(join(worktree, path), { throwIfNoEntry: false })) reject('scope-mismatch');
  }
  return hash.digest('hex');
}

/** 在獨立索引和暫存物件庫計算實際索引樹與完整交付樹，不改動原索引或工作檔。 */
export function deliveryTree(inspect, worktree = process.cwd()) {
  if (['GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR'].some(name => process.env[name])) reject('unsupported-environment');
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1' };
  const run = (args, input) => boundedGit( ['-C', worktree, '-c', 'core.fsmonitor=false', ...args],
    { cwd: homedir(), env, windowsHide: true, stdio: 'pipe', maxBuffer: 128 * 1024 * 1024, input });
  const line = (...args) => run(args).toString().replace(/\r?\n$/, '');
  const [headTree, parents] = line('show','-s','--format=%T%n%P','HEAD').split('\n');
  const files = names(run(['ls-files','-v','--stage','-z']));
  if (files.some(row => !/^H (100644|100755|120000) [a-f0-9]+ 0\t/.test(row))) reject('unsupported-index');
  const paths = new Set(files.map(row => row.slice(row.indexOf('\t') + 1)));
  for (const path of names(run(['ls-files','--others','--exclude-standard','-z']))) paths.add(path);
  if (paths.size) {
    const data = Buffer.from([...paths].join('\0') + '\0');
    const attrs = names(run(['check-attr','-z','--stdin','filter'], data));
    if (attrs.length !== paths.size * 3 || attrs.some((a,i) => i % 3 === 2 && !['unspecified','unset'].includes(a))) {
      reject('unsupported-filter');
    }
  }
  const [objects, index] = gitPaths(line, [['--git-path','objects'], ['--git-path','index']]);
  if (objects.includes(delimiter) || line('rev-parse','--shared-index-path')) reject('unsupported-index');
  const temp = mkdtempSync(join(tmpdir(), 'delivery-'));
  try {
    env.GIT_OBJECT_DIRECTORY = join(temp,'objects');
    mkdirSync(env.GIT_OBJECT_DIRECTORY);
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects;
    env.GIT_INDEX_FILE = join(temp,'staged');
    copyFileSync(index, env.GIT_INDEX_FILE);
    const indexTree = line('write-tree');
    env.GIT_INDEX_FILE = join(temp,'delivery');
    run(['read-tree','HEAD']);
    run(['add','-A','--','.']);
    const deliveryTree = line('write-tree');
    const raw = rawDigest(names(run(['ls-files','--stage','-z'])), paths, worktree);
    const result = { headTree, parents: parents ? parents.split(' ') : [], indexTree, deliveryTree, rawDigest: raw };
    if (inspect) result.targetState = inspect({ run, line, temp, objects, deliveryTree });
    return result;
  } finally {
    rmSync(temp,{ recursive:true, force:true });
  }
}
