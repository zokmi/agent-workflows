// @ts-check
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { normalizeGlobPath } from './glob.mjs';
import { detectMode } from './mode.mjs';
import { validateLayer } from './schema.mjs';
import { parseFrontmatter } from './yaml-subset.mjs';

/** @typedef {import('./schema.mjs').CSharpNamingRule} CSharpNamingRule */
/** @typedef {import('./schema.mjs').TypeScriptNamingRule} TypeScriptNamingRule */
/**
 * @template Rule
 * @typedef {import('./schema.mjs').LanguageSettings<Rule>} LanguageSettings
 */
/** @typedef {import('./schema.mjs').LayerSettings} LayerSettings */
/** @typedef {'default'|'user'|'project'} Layer */
/** @typedef {{ file: string|null, exists: boolean }} LayerFile */
/** @typedef {{ layer: Layer, file: string, line: number }} RuleSource */
/** @typedef {{ settings: LayerSettings, layer: Layer, file: string, locations: Map<string, number> }} ParsedLayer */

/**
 * @template Rule
 * @typedef {{ rules: (Rule & { key: string, source: RuleSource })[], excludes: string[] }} EffectiveLanguage
 */

/**
 * @typedef {object} EffectiveConfig
 * @property {'project'|'general'} mode 本次檢查模式。
 * @property {Record<Layer, LayerFile>} layers 三層設定檔位置與存在狀態。
 * @property {EffectiveLanguage<CSharpNamingRule>} csharp 合併後的 C# 設定。
 * @property {EffectiveLanguage<TypeScriptNamingRule>} typescript 合併後的 TypeScript 設定。
 */

const projectPath = 'docs/coding-style.md';

/**
 * 檢查設定路徑是否指向一般檔案。使用中的設定層遇到異常時提供診斷。
 * @param {string|null} file
 * @param {boolean} [strict] 是否嚴格檢查使用中的設定層。
 */
function fileExists(file, strict = true) {
  if (file === null) return false;
  try {
    const metadata = statSync(file, { throwIfNoEntry: false });
    if (strict && metadata && !metadata.isFile()) throw new Error(file + '：設定路徑必須指向一般檔案');
    return metadata?.isFile() ?? false;
  } catch (error) {
    if (!strict || (error instanceof Error && 'code' in error && error.code === 'ENOTDIR')) return false;
    throw error;
  }
}

/**
 * 確認磁碟上的專案規範實際位於 Git 根目錄內，再讀取一般檔案。
 * @param {string} root
 * @param {string} file
 * @returns {Buffer|null}
 */
function readProjectFile(root, file) {
  let realFile;
  try {
    realFile = realpathSync(file);
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
  const local = relative(realpathSync(root), realFile);
  if (local === '..' || local.startsWith('..' + sep) || isAbsolute(local)) {
    throw new Error(file + '：專案設定路徑必須位於專案根目錄內');
  }
  return fileExists(realFile) ? readFileSync(realFile) : null;
}

/**
 * 解析並驗證單層設定，保留 Markdown 來源位置。
 * @param {string|Buffer} content
 * @param {string} file
 * @param {Layer} layer
 * @returns {ParsedLayer}
 */
function parseLayer(content, file, layer) {
  const parsed = parseFrontmatter(content.toString(), file);
  return { settings: validateLayer(parsed, file), layer, file, locations: parsed.locations };
}

/**
 * 將選擇條件轉成順序穩定的集合。
 * @param {string[]} [entries]
 */
function selectorSet(entries = []) {
  return [...new Set(entries)].sort();
}

/**
 * 依符號種類、存取層級與修飾詞識別 C# 規則。
 * @param {CSharpNamingRule} rule
 */
function csharpKey({ symbols }) {
  const { kinds, accessibilities = ['*'], modifiers } = symbols;
  return JSON.stringify([
    kinds.includes('*') ? ['*'] : selectorSet(kinds),
    accessibilities.includes('*') ? ['*'] : selectorSet(accessibilities),
    selectorSet(modifiers),
  ]);
}

/**
 * 依選擇器、修飾詞與型別識別 TypeScript 規則。
 * @param {TypeScriptNamingRule} rule
 */
function typescriptKey({ selector, modifiers, types }) {
  return JSON.stringify([selectorSet(selector), selectorSet(modifiers), selectorSet(types)]);
}

/**
 * 依層級合併單一語言的設定，同鍵規則由高層完整取代。
 * @template Rule
 * @param {ParsedLayer[]} layers 按低到高排列的有效設定層。
 * @param {'csharp'|'typescript'} language
 * @param {(settings: LayerSettings) => LanguageSettings<Rule>|undefined} selectLanguage
 * @param {(rule: Rule) => string} keyOf
 * @returns {EffectiveLanguage<Rule>}
 */
function mergeLanguage(layers, language, selectLanguage, keyOf) {
  /** @type {Map<string, Rule & { key: string, source: RuleSource }>} */
  const rules = new Map();
  /** @type {Set<string>} */
  const excludes = new Set();
  for (const { settings, layer, file, locations } of layers) {
    const section = selectLanguage(settings);
    if (!section) continue;

    const keys = new Set();
    for (const [index, rule] of (section.naming ?? []).entries()) {
      const key = keyOf(rule);
      const namingPath = language + '.naming';
      const line = locations.get(namingPath + '[' + index + ']') ?? locations.get(namingPath) ?? 1;
      if (keys.has(key)) throw new Error(file + ':' + line + ' ' + namingPath + '：重複的命名規則條件');
      keys.add(key);
      rules.set(key, { ...rule, key, source: { layer, file, line } });
    }
    if (section.exclude_reset) excludes.clear();
    for (const pattern of section.exclude ?? []) excludes.add(normalizeGlobPath(pattern));
  }
  return { rules: [...rules.values()], excludes: [...excludes] };
}

/**
 * 載入三層規範。提交閘門可從索引讀取專案層。
 * 即使高層停止繼承，仍回報各層設定檔的存在狀態。
 * @param {object} options
 * @param {string|null} options.root Git 工作目錄根路徑，非 Git 目錄傳入 null。
 * @param {string} options.defaultFile 內建規範的檔案路徑。
 * @param {string|null} [options.userFile] 個人規範路徑，由入口解析環境變數。
 * @param {(path: string) => string|Buffer|null} [options.readProject] 讀取相對於 Git 根的專案規範。
 * @returns {EffectiveConfig} 下游檢查器與產生器共用的有效規範。
 */
export function loadConfig({ root, defaultFile, userFile = null, readProject }) {
  const projectFile = root ? join(root, projectPath) : null;
  const projectContent = root && projectFile
    ? (readProject ? readProject(projectPath) : readProjectFile(root, projectFile))
    : null;
  /** @type {ParsedLayer[]} */
  const active = [];
  if (projectFile && projectContent !== null) {
    active.push(parseLayer(projectContent, projectFile, 'project'));
  }

  const inheritsUser = active[0]?.settings.extends !== false;
  const userExists = fileExists(userFile, inheritsUser);
  if (inheritsUser && userFile && userExists) {
    active.unshift(parseLayer(readFileSync(userFile), userFile, 'user'));
  }

  const inheritsDefault = active[0]?.settings.extends !== false;
  const defaultExists = fileExists(defaultFile, inheritsDefault);
  if (inheritsDefault) {
    if (!defaultExists) throw new Error(defaultFile + '：找不到內建規範');
    active.unshift(parseLayer(readFileSync(defaultFile), defaultFile, 'default'));
  }
  return {
    mode: detectMode(root, projectContent !== null),
    layers: {
      default: { file: defaultFile, exists: defaultExists },
      user: { file: userFile, exists: userExists },
      project: { file: projectFile, exists: projectContent !== null },
    },
    csharp: mergeLanguage(active, 'csharp', settings => settings.csharp, csharpKey),
    typescript: mergeLanguage(active, 'typescript', settings => settings.typescript, typescriptKey),
  };
}
