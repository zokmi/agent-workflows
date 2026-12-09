import { createHash } from 'node:crypto';
import {
  cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync,
  renameSync, rmdirSync, rmSync, symlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const targets = { codex: '.agents/skills', claude: '.claude/skills' };
const skills = fileURLToPath(new URL('../skills/', import.meta.url));
const linkType = process.platform === 'win32' ? 'junction' : 'dir';

/** 記錄完整目錄與檔案雜湊，拒絕追蹤連結與特殊檔案。 */
function snapshot(directory) {
  const entries = new Map();
  function visit(subdir) {
    for (const entry of readdirSync(join(directory, subdir), { withFileTypes: true })) {
      const name = join(subdir, entry.name);
      if (entry.isDirectory()) {
        entries.set(name, null);
        visit(name);
      } else if (entry.isFile()) {
        entries.set(name, createHash('sha256').update(readFileSync(join(directory, name))).digest('hex'));
      } else {
        throw new Error(`Unsupported entry: ${join(directory, name)}`);
      }
    }
  }
  visit('');
  return entries;
}

/** 回傳同名項目的狀態；只有路徑不存在時才可安裝。 */
function existingStatus(destination, source, expected, link) {
  const entry = lstatSync(destination, { throwIfNoEntry: false });
  if (!entry) return undefined;
  if (link && entry.isSymbolicLink()) {
    const target = resolve(dirname(destination), readlinkSync(destination));
    return relative(source, target) === '' ? 'Unchanged' : 'Conflict';
  }
  if (!link && entry.isDirectory()) {
    try {
      if (isDeepStrictEqual(expected, snapshot(destination))) return 'Unchanged';
    } catch {
      // 保留不可讀、含連結或正在被其他程序修改的既有目錄。
    }
  }
  return 'Conflict';
}

/** 在同一檔案系統驗證副本後發布，避免將半套技能放進搜尋目錄。 */
function publishCopy(source, destination, expected) {
  const parent = dirname(destination);
  const temporary = mkdtempSync(join(parent, '.install-'));
  const stage = join(temporary, 'skill');
  try {
    cpSync(source, stage, { recursive: true, force: false, errorOnExist: true });
    if (!isDeepStrictEqual(snapshot(stage), expected)) throw new Error(`Source changed: ${source}`);
    // POSIX rename 可取代空目錄，先以 mkdir 排他取得名稱。Windows rename 自身拒絕既有目錄。
    if (process.platform === 'win32') {
      renameSync(stage, destination);
    } else {
      mkdirSync(destination);
      try {
        renameSync(stage, destination);
      } catch (error) {
        rmdirSync(destination); // 只回收這次建立且仍為空的目錄。
        throw error;
      }
    }
  } finally {
    if (dirname(temporary) !== parent) throw new Error(`Unexpected staging directory: ${temporary}`);
    rmSync(temporary, { recursive: true, force: true });
  }
}

/** 依代理目標安裝單一技能，同時安裝發生競爭時重新辨識既有內容。 */
function install(source, destination, expected, options) {
  const existing = existingStatus(destination, source, expected, options.link);
  if (existing) return existing;
  if (options.preview) return 'WouldInstall';
  const offset = relative(source, destination);
  if (!isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep)) {
    throw new Error('Install root places the destination inside the source skill.');
  }
  mkdirSync(dirname(destination), { recursive: true });
  try {
    if (options.link) symlinkSync(source, destination, linkType);
    else publishCopy(source, destination, expected);
  } catch (error) {
    if (['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'ENOTDIR', 'EISDIR'].includes(error.code)) {
      const concurrent = existingStatus(destination, source, expected, options.link);
      if (concurrent) return concurrent;
    }
    throw error;
  }
  return 'Installed';
}

/** 解析 CLI 選項，從同一份來源安裝到指定使用者目錄。 */
function main() {
  const { values } = parseArgs({ options: {
    agent: { type: 'string', default: 'all' },
    'install-root': { type: 'string', default: homedir() },
    preview: { type: 'boolean' },
    link: { type: 'boolean' },
    help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node scripts/install.mjs [--agent codex|claude|all] [--install-root PATH] [--preview] [--link]');
    return;
  }
  if (values.agent !== 'all' && !Object.hasOwn(targets, values.agent)) throw new Error('Invalid --agent');
  if (!values['install-root']) throw new Error('Empty --install-root');
  const root = resolve(values['install-root']);
  let found = false;
  for (const entry of readdirSync(skills, { withFileTypes: true })) {
    const source = join(skills, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Linked skill source: ${source}`);
    if (!entry.isDirectory()) continue;
    const manifest = lstatSync(join(source, 'SKILL.md'), { throwIfNoEntry: false });
    if (!manifest) continue;
    if (!manifest.isFile()) throw new Error(`Invalid SKILL.md: ${source}`);
    found = true;
    const expected = snapshot(source);
    for (const [agent, directory] of Object.entries(targets)) {
      if (values.agent !== 'all' && values.agent !== agent) continue;
      const destination = join(root, directory, entry.name);
      const status = install(source, destination, expected, values);
      const message = `${agent}\t${status}\t${destination}`;
      if (status === 'Conflict') {
        console.error(message);
        process.exitCode = 1;
      } else {
        console.log(message);
      }
    }
  }
  if (!found) throw new Error(`No skills found: ${skills}`);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
