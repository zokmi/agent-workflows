// @ts-check
import { readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { normalizeGlobPath } from './glob.mjs';
import { packageBin, scopedFile } from './formatter.mjs';
import { inspectDeclarations } from './light-checker.mjs';

/** @typedef {{path: string, kind: string, enforceCodeStyleInBuild?: boolean}} Setting */
/** @typedef {{path: string, script: string, tool: 'eslint'|'angular'|null, status: 'available'|'missing'|'unconfigured'|'unknown', missing: string[], targets: string[]}} LintScript */
/** @typedef {{path: string, line: number, name: string, kind: string}} Example */
/** @typedef {{style: string, count: number, examples: Example[]}} NamingRow */
/** @typedef {{pattern: string, count: number, examples: string[]}} Exclusion */
/** @typedef {{settings: Setting[], lintScripts: LintScript[], naming: {csharp: NamingRow[], typescript: NamingRow[]}, excludeCandidates: Exclusion[], notices: string[]}} ScanResult */

const codeLanguage = /\.([cm]?tsx?|cs)$/i;
const eslintConfig = /^eslint\.config\.(?:[cm]?[jt]s)$/;
const outputDirectories = /(?:^|\/)(bin|obj|dist|coverage|node_modules|\.angular)(?:\/|$)/i;
const generatedFiles = [/(?:\.g\.i|\.g|\.designer|\.generated)\.cs$/i, /\.generated\.ts$/i, /\.d\.ts$/i];
const generatedPatterns = ['**/*.{g,g.i,Designer,generated}.cs', '**/*.generated.ts', '**/*.d.ts'];

/** 讀取 JSON 設定的物件欄位，省略不符合形狀的值。 @param {any} value @returns {Record<string, any>} */
function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/** 只解析資料檔，將有問題的設定檔列為提示。 @param {string} root @param {string} path @param {string[]} notices */
function readJson(root, path, notices) {
  const file = scopedFile(root, path);
  if (!file) return {};
  try {
    const data = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (typeof data !== 'object' || !data || Array.isArray(data)) throw new Error();
    return object(data);
  } catch {
    notices.push(path + '：無法解析 JSON 設定。');
    return {};
  }
}

/** 往工作根查詢靜態存在的設定或已安裝套件。 @param {string} directory @param {(path: string) => boolean} test */
function alongParents(directory, test) {
  for (let dir = directory; ; dir = posix.dirname(dir)) {
    if (test(dir)) return true;
    if (dir === '.') return false;
  }
}

/**
 * 只辨識單一 ESLint 或 Angular lint 命令。複合指令、外部腳本與未識別命令留待團隊核對。
 * @param {string} path
 * @param {Record<string, any>} pkg
 * @param {string} root
 * @param {Set<string>} eslintRoots
 * @param {string[]} notices
 * @returns {LintScript[]}
 */
function lintScripts(path, pkg, root, eslintRoots, notices) {
  const directory = posix.dirname(path);
  /** 在專案的依賴目錄或其共用根內確認套件資訊。 @param {string} name */
  function installed(name) {
    return alongParents(directory, (dir) => {
      const dependencyRoot = resolve(root, dir, 'node_modules');
      const pkg = resolve(dependencyRoot, name);
      const manifest = resolve(pkg, 'package.json');
      return Boolean(scopedFile(dependencyRoot, manifest) && scopedFile(pkg, manifest));
    });
  }

  /** @type {LintScript[]} */
  const results = [];
  for (const [script, command] of Object.entries(object(pkg.scripts))) {
    if (!/^lint(?:$|[:_-])/.test(script) || typeof command !== 'string') continue;
    /** @type {LintScript} */
    const item = { path, script, tool: null, status: 'unknown', missing: [], targets: [] };
    results.push(item);
    const safe = command.trim();
    if (/[;&|<>\r\n`$]/.test(safe)) continue;
    if (/^eslint(?:\s|$)/.test(safe)) {
      item.tool = 'eslint';
      const hasConfig = alongParents(directory, (dir) => eslintRoots.has(dir));
      if (!packageBin(root, path, 'eslint')) item.missing.push('eslint');
      item.status = item.missing.length ? 'missing' : hasConfig ? 'available' : 'unconfigured';
    } else {
      const angular = /^ng\s+lint(?:\s+([a-zA-Z0-9_][a-zA-Z0-9_.-]*))?(?:\s|$)/.exec(safe);
      if (!angular) continue;
      item.tool = 'angular';
      if (!installed('@angular/cli')) item.missing.push('@angular/cli');
      const workspace = readJson(root, posix.join(directory, 'angular.json'), notices);
      for (const [name, project] of Object.entries(object(workspace.projects))) {
        if (angular[1] && name !== angular[1]) continue;
        const lint = object(object(project).architect).lint ?? object(object(project).targets).lint;
        const builder = typeof lint?.builder === 'string' && /^(@?[\w-]+(?:\/[\w-]+)?):[\w-]+$/.exec(lint.builder)?.[1];
        if (!builder) continue;
        item.targets.push(name);
        if (!installed(builder)) item.missing.push(builder);
        if (builder === '@angular-eslint/builder' && !installed('eslint')) item.missing.push('eslint');
      }
      item.missing = [...new Set(item.missing)];
      item.status = item.missing.length ? 'missing' : item.targets.length ? 'available' : 'unconfigured';
    }
  }
  return results;
}

/** 從觀察到的資料列出建置產物及產生檔排除候選。 @param {string} path */
function exclusionFor(path) {
  const dir = outputDirectories.exec(path)?.[1];
  if (dir) return '**/' + dir.toLowerCase() + '/**';
  const generated = generatedFiles.findIndex((matcher) => matcher.test(path));
  return generatedPatterns[generated] ?? null;
}

/** 辨識可以由宣告名稱直接判定的大小寫樣式。 @param {string} name */
function namingStyle(name) {
  if (/^_[a-z][a-zA-Z0-9]*$/.test(name)) return '_camelCase';
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(name)) return 'UPPER_CASE';
  if (/^[A-Z][a-zA-Z0-9]*$/.test(name)) return 'PascalCase';
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(name)) return 'snake_case';
  if (/^[a-z][a-zA-Z0-9]*$/.test(name)) return 'camelCase';
  return null;
}

/**
 * 唯讀盤點專案根中的設定、lint 入口、可辨識命名及排除候選。
 * @param {{root: string, files: Iterable<string>, ignored?: Iterable<string>}} options 檔案採專案根相對路徑，尾端 / 表示 Git 回傳的忽略目錄。
 * @returns {ScanResult}
 */
export function scanProject({ root, files, ignored = [] }) {
  /** @type {ScanResult} */
  const result = { settings: [], lintScripts: [], naming: { csharp: [], typescript: [] }, excludeCandidates: [], notices: [] };
  const candidates = [...files].map(normalizeGlobPath);
  const ignoredPaths = new Set(Array.from(ignored, normalizeGlobPath));
  const paths = [...new Set([...candidates, ...ignoredPaths])].sort();
  const eslintRoots = new Set(candidates.filter(path => eslintConfig.test(posix.basename(path)) && scopedFile(root, path)).map(path => posix.dirname(path)));
  /** @type {Map<string, Exclusion>} */
  const exclusions = new Map();
  /** @type {Record<'csharp'|'typescript', Map<string, NamingRow>>} */
  const names = { csharp: new Map(), typescript: new Map() };

  for (const path of paths) {
    if (path.startsWith('/') || /(^|\/)\.\.(\/|$)|^[a-zA-Z]:/.test(path)) continue;
    const exclusion = exclusionFor(path);
    if (exclusion) {
      const entry = exclusions.get(exclusion) ?? { pattern: exclusion, count: 0, examples: [] };
      entry.count++;
      if (entry.examples.length < 3) entry.examples.push(path);
      exclusions.set(exclusion, entry);
      continue;
    }
    if (ignoredPaths.has(path)) continue;
    const file = scopedFile(root, path);
    if (!file) continue;
    const name = posix.basename(path);
    if (name === 'package.json') {
      result.settings.push({ path, kind: 'Node 套件' });
      result.lintScripts.push(...lintScripts(path, readJson(root, path, result.notices), root, eslintRoots, result.notices));
    } else if (/^Directory\.Build\.props$/i.test(name)) {
      const text = readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
      const values = [...new Set([...text.matchAll(/<EnforceCodeStyleInBuild>\s*(true|false)\s*<\/EnforceCodeStyleInBuild>/gi)]
        .map((match) => match[1].toLowerCase()))];
      const setting = values.length === 1 ? { enforceCodeStyleInBuild: values[0] === 'true' } : {};
      result.settings.push({ path, kind: 'MSBuild 屬性', ...setting });
    } else if (eslintConfig.test(name)) {
      result.settings.push({ path, kind: 'ESLint flat config' });
    } else if (name === 'angular.json' || name === '.editorconfig' || name === '.gitignore' ||
               path === 'docs/coding-style.md' || /\.(?:csproj|sln)$/i.test(name)) {
      result.settings.push({ path, kind: '專案設定' });
    } else if (codeLanguage.test(path)) {
      const language = /\.cs$/i.test(path) ? 'csharp' : 'typescript';
      for (const declaration of inspectDeclarations({ path, text: readFileSync(file, 'utf8') })) {
        const style = namingStyle(declaration.name);
        if (!style) continue;
        const entry = names[language].get(style) ?? { style, count: 0, examples: [] };
        entry.count++;
        if (entry.examples.length < 3) {
          entry.examples.push({ path, name: declaration.name, line: declaration.line, kind: declaration.kind });
        }
        names[language].set(style, entry);
      }
    }
  }
  result.excludeCandidates = [...exclusions.values()].sort((left, right) => left.pattern.localeCompare(right.pattern, 'en'));
  result.naming.csharp = [...names.csharp.values()].sort((left, right) => left.style < right.style ? -1 : Number(left.style > right.style));
  result.naming.typescript = [...names.typescript.values()].sort((left, right) => left.style < right.style ? -1 : Number(left.style > right.style));
  return result;
}
