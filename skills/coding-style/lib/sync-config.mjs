// @ts-check
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { renderEditorConfig } from './editorconfig-writer.mjs';
import { renderEslintNaming } from './eslint-config-writer.mjs';
import { exclusionPatterns, matchesGlob, normalizeGlobPath } from './glob.mjs';

/** @typedef {import('./config-loader.mjs').EffectiveConfig} EffectiveConfig */
/** @typedef {import('./eslint-config-writer.mjs').ModuleType} ModuleType */

/**
 * @typedef {object} SyncFiles
 * @property {Iterable<string>} paths 同一快照中的專案根相對路徑。
 * @property {(path: string) => Buffer | null} read 讀取同一快照中的一般檔案。參數依專案根使用 / 分隔。
 */

/**
 * @typedef {object} SyncEntry
 * @property {string} path 專案根相對路徑。
 * @property {Buffer | null} current 原始檔案位元組，未存在時為 null。
 * @property {Buffer} expected 產生後的完整檔案位元組。
 * @property {'missing'|'changed'|'unchanged'} status 同步狀態。
 * @property {string} [eslintImport] 依既有 flat config 判定的匯入範例。
 */

const configNames = ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs',
  'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts'];
const eslintOutput = 'eslint.naming.generated.js';

/**
 * 驗證快照路徑位於指定根內，避免以外部路徑規劃讀取或寫入。
 * @param {string} root
 * @param {string} path
 */
function projectPath(root, path) {
  const inside = relative(root, resolve(root, path));
  if (!inside || isAbsolute(path) || (sep === '\\' && (path.includes('\\') || /^[a-zA-Z]:/.test(path))) ||
      path.split('/').includes('..') || path.includes('\0') || inside.split(sep)[0] === '..') {
    throw new Error(path + '：同步路徑必須位於專案根目錄內');
  }
  return posix.normalize(path);
}

/**
 * 從設定所在目錄往上搜尋第一個 package.json，搜尋範圍止於快照根。
 * @param {string} directory
 * @param {SyncFiles['read']} read
 * @returns {ModuleType | null} 未宣告類型時回傳 null。
 */
function packageType(directory, read) {
  let ancestor = directory;
  for (;;) {
    const packagePath = posix.join(ancestor, 'package.json');
    const bytes = read(packagePath);
    if (bytes !== null) {
      try {
        const parsed = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
        return parsed?.type === 'module' || parsed?.type === 'commonjs' ? parsed.type : null;
      } catch {
        throw new Error(packagePath + '：無法解析 package.json，因而無法判定 ESLint 產物的模組類型');
      }
    }
    if (ancestor === '.') return null;
    ancestor = posix.dirname(ancestor);
  }
}

/**
 * 提供對應既有 flat config 語法的匯入範例。
 * @param {string} configName
 * @param {ModuleType | null} declaredType
 */
function importExample(configName, declaredType) {
  const extension = posix.extname(configName);
  const pluginPath = "'./" + eslintOutput + "'";
  const requireExample = 'const { codingStyleNaming } = require(' + pluginPath + ');';
  const defaultImport = 'import naming from ' + pluginPath + ';\nconst { codingStyleNaming } = naming;';
  if (declaredType === null && (extension === '.js' || extension === '.ts')) {
    return '// ESM（設定使用 export default）\n' + defaultImport +
      '\n\n// CommonJS（設定使用 module.exports）\n' + requireExample;
  }
  const moduleConfig = extension === '.mjs' || extension === '.mts' ||
    (extension !== '.cjs' && extension !== '.cts' && declaredType === 'module');
  if (moduleConfig) {
    return declaredType === 'module' ? 'import { codingStyleNaming } from ' + pluginPath + ';' : defaultImport;
  }
  if (declaredType !== 'module') return requireExample;
  return 'module.exports = (async () => {\n  const { codingStyleNaming } = await import(' + pluginPath +
    ');\n  return [codingStyleNaming()];\n})();';
}

/**
 * 消耗 ESLint 設定根的路徑前綴，將專案根相對 glob 轉為該設定根的相對 glob。
 * @param {string} directory
 * @param {string} pattern
 */
function relativeGlobs(directory, pattern) {
  if (directory === '.') return [pattern];
  const segments = normalizeGlobPath(pattern).split('/');
  /** @param {Set<number>} positions 已消耗的片段索引。 */
  function allowEmptyGlobstar(positions) {
    for (const position of positions) {
      if (segments[position] === '**') positions.add(position + 1);
    }
  }

  let positions = new Set([0]);
  for (const component of directory.split('/')) {
    allowEmptyGlobstar(positions);
    const next = new Set();
    for (const position of positions) {
      const segment = segments[position];
      if (segment === '**') next.add(position);
      else if (segment !== undefined && matchesGlob(component, segment)) next.add(position + 1);
    }
    positions = next;
  }
  return [...positions].filter(position => position < segments.length).map(position => segments.slice(position).join('/'));
}

/**
 * 依既有檔案的換行格式轉換產生的 LF 文字。第一個換行是 CRLF 時改用 CRLF，
 * 讓 core.autocrlf 簽出的產物在內容相同時仍判為已同步；檔案不存在、為空或使用 LF 時維持 LF。
 * 與 EditorConfig 寫入相同，只依第一個換行判定；混用換行的檔案會在下次同步時統一成該格式。
 * @param {Buffer | null} previous 原有檔案內容，檔案不存在時傳入 null。
 * @param {string} text 以 LF 換行的產生內容。
 * @returns {Buffer} 換行與原檔一致的完整檔案位元組。
 */
function matchNewline(previous, text) {
  const firstLf = previous?.indexOf(0x0a) ?? -1;
  const crlf = previous !== null && firstLf > 0 && previous[firstLf - 1] === 0x0d;
  return Buffer.from(crlf ? text.replaceAll('\n', '\r\n') : text);
}

/**
 * 比對當前與預期產物的精確位元組。
 * @param {string} path
 * @param {Buffer | null} current
 * @param {Buffer} expected
 * @param {string} [eslintImport]
 * @returns {SyncEntry}
 */
function syncEntry(path, current, expected, eslintImport) {
  const status = current === null ? 'missing' : current.equals(expected) ? 'unchanged' : 'changed';
  return { path, current, expected, status, ...(eslintImport ? { eslintImport } : {}) };
}

/**
 * 依同一份磁碟或索引快照規劃產物同步。產生所有結果後由入口決定如何寫入。
 * @param {{ root: string, config: EffectiveConfig, files: SyncFiles }} options
 * @returns {SyncEntry[]} EditorConfig 與各 ESLint flat config 根的同步項目。
 */
export function planSync({ root, config, files }) {
  if (!isAbsolute(root)) throw new Error('同步必須使用絕對的專案根目錄');
  /** @type {Map<string, string>} */
  const eslintRoots = new Map();
  for (const path of files.paths) {
    const name = posix.basename(path);
    const priority = configNames.indexOf(name);
    if (priority === -1) continue;
    const directory = posix.dirname(projectPath(root, path));
    const existing = eslintRoots.get(directory);
    if (!existing || priority < configNames.indexOf(existing)) eslintRoots.set(directory, name);
  }

  const editorConfig = files.read('.editorconfig');
  const entries = [syncEntry('.editorconfig', editorConfig, renderEditorConfig(editorConfig, config))];
  for (const directory of [...eslintRoots.keys()].sort()) {
    const name = eslintRoots.get(directory);
    if (!name) continue;
    const declaredType = packageType(directory, path => files.read(path));
    const excludes = exclusionPatterns('typescript', config).flatMap(pattern => relativeGlobs(directory, pattern));
    const path = posix.join(directory, eslintOutput);
    const current = files.read(path);
    entries.push(syncEntry(path, current, matchNewline(current, renderEslintNaming(config, declaredType ?? 'commonjs', excludes)),
      importExample(name, declaredType)));
  }
  return entries;
}
