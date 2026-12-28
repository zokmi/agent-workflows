import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Invalid, local, read } from '../../agent-roster/lib/local-file.mjs';

export { Invalid, local, read };
export class Conflict extends Invalid {}

/** 技能名稱同時作為目錄名，不接受保留裝置名稱。 */
export function checkName(name) {
  if (typeof name !== 'string' || name.length > 64 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) ||
      /^(con|prn|aux|nul|com\d|lpt\d)$/.test(name)) throw new Invalid('技能名稱不合法');
}

/** 僅允許兩個純文字欄位，防止夾帶自動載入或工具權限設定。 */
function frontmatter(text,name) {
  const match = /^\uFEFF?---\r?\nname: ([a-z0-9-]+)\r?\ndescription: ([^\r\n]+)\r?\n---\r?\n([\s\S]+)$/.exec(text);
  if (!match || match[1] !== name || !match[3].trim() || !match[2].trim() ||
      !/^[\p{L}\p{N}]/u.test(match[2]) || /:\s|\s#/.test(match[2]) || match[2].length > 1024) {
    throw new Invalid('請依範本填寫名稱、單行說明與正文');
  }
}

const secret = /-----BEGIN [\w ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-)[\w-]{16,}|(?:password|passwd|api[_-]?key|secret|token|密碼|金鑰)["']?\s*[:=]\s*["']?[^\s"']+|bearer\s+[\w.-]{10,}|https?:\/\/[^/\s]+:[^/\s]+@/i;

/** 讀取與清理共用的單層子目錄清單。 */
export const subdirectories = Object.freeze(['references','scripts']);

/** 文件與腳本只讀取為文字，雜湊與安裝共用同一份讀取結果。 */
export function snapshot(directory,name = basename(directory)) {
  return validateFiles(name,documents(directory));
}

/** 逐檔讀取受限目錄，避免未檢查總量就載入所有文件。 */
function* documents(directory) {
  for (const entry of readdirSync(local(directory))) {
    if (entry === 'SKILL.md') yield [entry,read(join(directory,entry))];
    else if (subdirectories.includes(entry)) {
      const refs = readdirSync(local(join(directory,entry)));
      if (!refs.length) throw new Invalid('技能子目錄不可空白');
      for (const file of refs) yield [entry+'/'+file,read(join(directory,entry,file))];
    } else throw new Invalid('來源含有未允許的檔案或目錄');
  }
}

/** 備份、Git 與磁碟來源共用檔案類型、相對路徑、大小及內容檢查。 */
export function validateFiles(name,entries) {
  checkName(name);
  const files = new Map();
  const paths = new Set();
  let size = 0;
  for (const [file,text] of entries) {
    if (typeof file !== 'string' || (file !== 'SKILL.md' &&
        (!/^(?:references\/[\p{L}\p{N}_-]+\.md|scripts\/[\p{L}\p{N}_-]+\.mjs)$/u.test(file) ||
        /\/(con|prn|aux|nul|com\d|lpt\d)\./i.test(file)))) throw new Invalid('技能檔案路徑或類型不符');
    const key = file.normalize('NFC').toLowerCase();
    if (paths.has(key) || typeof text !== 'string' || Buffer.byteLength(text) > 512*1024 ||
        Buffer.from(text).toString('utf8') !== text) throw new Invalid('文件重複或格式錯誤');
    paths.add(key);
    add(file,text);
  }
  if (!files.has('SKILL.md')) throw new Invalid('找不到 SKILL.md');
  frontmatter(files.get('SKILL.md'),name);
  for (const [file,text] of files) {
    if (file.startsWith('scripts/')) continue;
    for (const [,link] of text.matchAll(/\]\(([^)]*)\)/g)) {
      if (/^(https:\/\/|#)/i.test(link)) continue;
      const target = link.split('#')[0];
      const path = file.startsWith('references/') ? 'references/'+target : target;
      if (!files.has(path)) {
        throw new Invalid('相對連結須指向技能內已收錄的文件');
      }
    }
  }
  const digest = createHash('sha256').update(JSON.stringify([...files].sort(([a],[b]) => a < b ? -1 : 1))).digest('hex');
  return { name, files, digest };

  /** 限制總量並掃描常見機密格式與動態指令。 */
  function add(file,text) {
    size += Buffer.byteLength(text);
    if (files.size >= 64 || size > 2*1024*1024) throw new Invalid('文件數量或總大小超限');
    if (secret.test(text) || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) ||
        (file.endsWith('.md') && /!\s*[\x60\[]/.test(text))) {
      throw new Invalid('發現疑似機密、控制字元或動態指令');
    }
    files.set(file,text);
  }
}
