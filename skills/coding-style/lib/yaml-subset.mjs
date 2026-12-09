// @ts-check

/** @typedef {string | number | boolean | null} Scalar */
/** @typedef {Scalar | YamlMap | YamlValue[]} YamlValue */
/** @typedef {{ [key: string]: YamlValue }} YamlMap */
/** @typedef {{ text: string, indent: number, number: number }} SourceLine */
/** @typedef {{ file: string, lines: SourceLine[], index: number, locations: Map<string, number> }} ParseState */
/** @typedef {{ data: YamlMap, locations: Map<string, number> }} ParsedFrontmatter */

const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);
const mappingEntry = /^([a-zA-Z_][a-zA-Z_0-9-]*):(?:[ \t]+(.*))?$/;
const sequenceEntry = /^-(?: +(.*))?$/;
const quotedToken = /"(?:\\.|[^"\\])*"|'(?:''|[^'])*'/y;

/**
 * 找出從指定位置開始的單引號或雙引號純量。
 * @param {string} text
 * @param {number} index
 */
function readQuote(text, index) {
  quotedToken.lastIndex = index;
  return quotedToken.exec(text)?.[0];
}

/**
 * 除去引號外且位於空白之後的行尾註解。
 * @param {string} text
 */
function stripComment(text) {
  const content = text.trimStart().replace(/^- +/, '');
  const property = /^[a-zA-Z_][a-zA-Z_0-9-]*:[ \t]+/.exec(content);
  const valueStart = text.length - content.length + (property?.[0].length ?? 0);
  const inlineSequence = text[valueStart] === '[';
  let scalarStart = valueStart + (inlineSequence ? 1 : 0);
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    const afterSpace = index === 0 || /[ \t]/.test(text[index - 1]);
    if (char === '#' && afterSpace) return text.slice(0, index).trimEnd();
    if (index === scalarStart) {
      if (/[ \t]/.test(char)) {
        scalarStart++;
      } else {
        const quoted = readQuote(text, index);
        if (quoted) {
          index += quoted.length - 1;
          continue;
        }
      }
    }
    if (inlineSequence && char === ',') scalarStart = index + 1;
  }
  return text.trimEnd();
}

/**
 * 回報限定語法無法表示的內容及來源行。
 * @param {ParseState} state
 * @param {SourceLine} line
 * @param {string} path
 * @returns {never}
 */
function unsupported(state, line, path) {
  throw new Error(state.file + ':' + line.number + ' ' + path + '：不支援的語法');
}

/**
 * 讀取純量，並保留引號內的字元及型別。
 * @param {string} text
 * @param {ParseState} state
 * @param {SourceLine} line
 * @param {string} path
 * @returns {Scalar}
 */
function parseScalar(text, state, line, path) {
  if (text.startsWith('"') || text.startsWith("'")) {
    if (readQuote(text, 0) !== text) return unsupported(state, line, path);
    if (text.startsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
    try {
      return JSON.parse(text);
    } catch {
      return unsupported(state, line, path);
    }
  }
  if (!text || /^[&*!>|?@%[\]{}]/.test(text) || /^-(?:\s|$)/.test(text) || /:(?:\s|$)/.test(text)) {
    return unsupported(state, line, path);
  }
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null' || text === '~') return null;
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text)) {
    const value = Number(text);
    if (!Number.isFinite(value)) return unsupported(state, line, path);
    return value;
  }
  return text;
}

/**
 * 讀取行內的純量清單。逗號只會在引號外切分項目。
 * @param {string} text
 * @param {ParseState} state
 * @param {SourceLine} line
 * @param {string} path
 * @returns {Scalar[]}
 */
function parseInlineSequence(text, state, line, path) {
  if (!text.endsWith(']')) return unsupported(state, line, path);
  /** @type {Scalar[]} */
  const values = [];
  let remaining = text.slice(1, -1).trim();
  while (remaining) {
    const quoted = readQuote(remaining, 0);
    const comma = remaining.indexOf(',', quoted?.length ?? 0);
    const item = (comma === -1 ? remaining : remaining.slice(0, comma)).trim();
    const itemPath = path + '[' + values.length + ']';
    if (!quoted && /[\[\]{}]/.test(item)) return unsupported(state, line, itemPath);
    state.locations.set(itemPath, line.number);
    values.push(parseScalar(item, state, line, itemPath));
    remaining = comma === -1 ? '' : remaining.slice(comma + 1).trimStart();
  }
  return values;
}

/**
 * 讀取對應欄位允許的區塊結構，限制物件與清單只出現在設定契約的層級。
 * @param {ParseState} state
 * @param {SourceLine} line
 * @param {string} path
 * @returns {YamlValue}
 */
function parseIndentedValue(state, line, path) {
  const child = state.lines[state.index];
  if (!child || child.indent <= line.indent) return null;
  if (child.indent !== line.indent + 2) return unsupported(state, child, path);
  if (/^(?:csharp|typescript)$/.test(path) || /^csharp\.naming\[\d+\]\.symbols$/.test(path)) {
    return parseMapping(state, child.indent, path);
  }
  if (/^(?:csharp|typescript)\.(?:naming|exclude)$/.test(path) ||
      /^csharp\.naming\[\d+\]\.symbols\.(?:kinds|accessibilities|modifiers)$/.test(path) ||
      /^typescript\.naming\[\d+\]\.(?:selector|format|modifiers|types|prefix|suffix)$/.test(path)) {
    return parseSequence(state, child.indent, path);
  }
  return unsupported(state, child, path);
}

/**
 * 解析鍵值，拒絕重複鍵及可能改動物件原型的鍵。
 * @param {ParseState} state
 * @param {SourceLine} line
 * @param {string} parentPath
 * @param {YamlMap} result
 */
function parseProperty(state, line, parentPath, result) {
  const match = mappingEntry.exec(line.text);
  if (!match) return unsupported(state, line, parentPath || 'frontmatter');
  const [, key, text = ''] = match;
  const path = parentPath ? parentPath + '.' + key : key;
  if (unsafeKeys.has(key)) {
    throw new Error(state.file + ':' + line.number + ' ' + path + '：禁止的欄位名稱');
  }
  if (Object.hasOwn(result, key)) {
    throw new Error(state.file + ':' + line.number + ' ' + path + '：欄位重複');
  }
  state.locations.set(path, line.number);
  result[key] = !text ? parseIndentedValue(state, line, path)
    : text.startsWith('[') ? parseInlineSequence(text, state, line, path)
    : parseScalar(text, state, line, path);
}

/**
 * 讀取同一階層的鍵值，必要時從清單標記後的第一個鍵開始。
 * @param {ParseState} state
 * @param {number} indent
 * @param {string} path
 * @param {SourceLine} [first]
 * @returns {YamlMap}
 */
function parseMapping(state, indent, path, first) {
  /** @type {YamlMap} */
  const result = {};
  if (first) parseProperty(state, first, path, result);
  while (state.index < state.lines.length) {
    const line = state.lines[state.index];
    if (line.indent < indent) break;
    if (line.indent > indent) return unsupported(state, line, path || 'frontmatter');
    state.index++;
    parseProperty(state, line, path, result);
  }
  return result;
}

/**
 * 讀取區塊清單。只有 naming 清單可包含規則物件。
 * @param {ParseState} state
 * @param {number} indent
 * @param {string} path
 * @returns {YamlValue[]}
 */
function parseSequence(state, indent, path) {
  /** @type {YamlValue[]} */
  const result = [];
  const allowsRules = path.endsWith('.naming');
  while (state.index < state.lines.length) {
    const line = state.lines[state.index];
    if (line.indent < indent) break;
    const match = sequenceEntry.exec(line.text);
    if (line.indent !== indent || !match) return unsupported(state, line, path);
    state.index++;
    const itemPath = path + '[' + result.length + ']';
    state.locations.set(itemPath, line.number);
    const text = match[1];
    const childIndent = indent + 2;
    if (allowsRules && text && mappingEntry.test(text)) {
      result.push(parseMapping(state, childIndent, itemPath, { ...line, text, indent: childIndent }));
    } else if (allowsRules && !text && state.lines[state.index]?.indent === childIndent) {
      result.push(parseMapping(state, childIndent, itemPath));
    } else {
      result.push(parseScalar(text ?? '', state, line, itemPath));
    }
  }
  return result;
}

/**
 * 解析 Markdown 文件開頭的限定 YAML，記錄每個欄位及清單元素的來源行。
 * @param {string} text
 * @param {string} file
 * @returns {ParsedFrontmatter}
 */
export function parseFrontmatter(text, file) {
  const physicalLines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (!/^---[ \t]*$/.test(physicalLines[0])) {
    throw new Error(file + ':1 缺少 Markdown frontmatter 開頭的 ---');
  }
  const end = physicalLines.findIndex((line, index) => index > 0 && /^---[ \t]*$/.test(line));
  if (end === -1) throw new Error(file + ':1 缺少 Markdown frontmatter 結尾的 ---');
  /** @type {ParseState} */
  const state = { file, lines: [], index: 0, locations: new Map() };
  for (let index = 1; index < end; index++) {
    const content = stripComment(physicalLines[index]);
    if (!content.trim()) continue;
    const indent = /^ */.exec(content)?.[0].length ?? 0;
    const line = { text: content.slice(indent), indent, number: index + 1 };
    if (line.text.startsWith('\t')) return unsupported(state, line, 'frontmatter');
    state.lines.push(line);
  }
  return { data: parseMapping(state, 0, ''), locations: state.locations };
}
