// @ts-check
import { createHash } from 'node:crypto';
import { exclusionPatterns, normalizeGlobPath } from './glob.mjs';

/** @typedef {import('./config-loader.mjs').EffectiveConfig} EffectiveConfig */
/** @typedef {EffectiveConfig['csharp']['rules'][number]} CSharpRule */

const markerStart = '# >>> coding-style:naming';
const markerEnd = '# <<< coding-style:naming';
const utf8Bom = Buffer.from([0xef, 0xbb, 0xbf]);

/**
 * 以原始位元組位置記錄完整標記行。縮排或附註的保留標記也視為不完整區塊。
 * @param {Buffer} bytes
 * @param {number} offset BOM 後的起始位置。
 */
function findMarkers(bytes, offset) {
  const markers = [];
  while (offset < bytes.length) {
    const lf = bytes.indexOf(0x0a, offset);
    const lineEnd = lf === -1 ? bytes.length : lf;
    const end = lf !== -1 && bytes[lf - 1] === 0x0d ? lf - 1 : lineEnd;
    const text = bytes.toString('utf8', offset, end);
    if (text.trimStart().startsWith(markerStart) || text.trimStart().startsWith(markerEnd)) {
      if (text !== markerStart && text !== markerEnd) {
        throw new Error('.editorconfig 的 coding-style 命名標記必須獨佔一行，且不得有前後空白');
      }
      markers.push({ text, start: offset, end, newline: bytes.toString('ascii', end, lf === -1 ? end : lf + 1) });
    }
    offset = lf === -1 ? bytes.length : lf + 1;
  }
  if (markers.length && (markers.length !== 2 || markers[0].text !== markerStart || markers[1].text !== markerEnd)) {
    throw new Error('.editorconfig 的 coding-style 命名標記重複、孤立或順序錯誤');
  }
  return markers;
}

/**
 * 將共用 glob 的路徑片段轉成 EditorConfig 語法，避免把字面括號當成字元集合。
 * @param {string} segment
 */
function escapeSectionSegment(segment) {
  return segment.replace(/\{([^{}]*,[^{}]*)\}|[*]+|[{}[\]]/g, (token, alternatives) => {
    if (alternatives !== undefined) return token.replace(/[\[\]]/g, '\\$&').replace(/\*+/g, '*');
    return token.startsWith('*') ? '*' : '\\' + token;
  });
}

/**
 * 展開可比對零層的 globstar。單一片段的根層樣式用前導斜線定位。
 * @param {string} pattern
 */
function editorConfigSections(pattern) {
  const segments = normalizeGlobPath(pattern).split('/');
  if (segments.some(segment => !segment)) return [];
  if (segments.length === 2 && segments[0] === '**' && segments[1] !== '**') {
    return [escapeSectionSegment(segments[1])];
  }
  let sections = [''];
  for (const [index, segment] of segments.entries()) {
    const last = index === segments.length - 1;
    if (segment === '**') {
      if (last) {
        return sections.map(section => section + '**');
      }
      sections = [...new Set([...sections, ...sections.map(section => section + '**/')])];
      continue;
    }
    const escaped = escapeSectionSegment(segment);
    sections = sections.map(section => section + escaped + (last ? '' : '/'));
  }
  return sections.map(section => section.includes('/') ? section : '/' + section);
}

/**
 * 以名稱專用鍵定義 Roslyn 規則，避免覆寫既有設定檔的名稱。
 * @param {CSharpRule} rule
 */
function emitRule(rule) {
  const id = 'coding_style_naming_' + createHash('sha256').update(rule.key).digest('hex').slice(0, 16);
  const definition = 'dotnet_naming_rule.' + id;
  const symbols = 'dotnet_naming_symbols.' + id;
  const style = 'dotnet_naming_style.' + id;
  const { kinds, accessibilities = ['*'], modifiers = [] } = rule.symbols;
  const sourceFile = rule.source.file.split(/[\\/]/).at(-1)?.replace(/[\r\n\u0085\u2028\u2029]/g, ' ');
  return {
    definition,
    lines: [
      '# 來源 ' + rule.source.layer + ' ' + sourceFile + ':' + rule.source.line,
      definition + '.symbols = ' + id,
      definition + '.style = ' + id,
      definition + '.severity = ' + (rule.severity ?? 'warning'),
      symbols + '.applicable_kinds = ' + (kinds.includes('*') ? '*' : kinds.join(', ')),
      symbols + '.applicable_accessibilities = ' + (accessibilities.includes('*') ? '*' : accessibilities.join(', ')),
      symbols + '.required_modifiers = ' + modifiers.join(', '),
      style + '.required_prefix = ' + (rule.prefix ?? ''),
      style + '.required_suffix = ' + (rule.suffix ?? ''),
      style + '.word_separator = ',
      style + '.capitalization = ' + rule.style,
    ],
  };
}

/**
 * 產生標記之間的內容。排除區段移除生成規則的樣式對應，讓其他規則照常參與。
 * @param {EffectiveConfig} config
 * @param {string} newline
 */
function renderBlock(config, newline) {
  const rules = config.csharp.rules.map(emitRule);
  const lines = [markerStart, '# 由 docs/coding-style.md 產生，請勿手改'];
  if (rules.length) {
    lines.push('[*.cs]');
    for (const rule of rules) lines.push('', ...rule.lines);
    const patterns = new Set(exclusionPatterns('csharp', config).flatMap(editorConfigSections));
    const removeGeneratedStyles = rules.map(rule => rule.definition + '.style = unset');
    for (const pattern of patterns) lines.push('', '[' + pattern + ']', ...removeGeneratedStyles);
  }
  return Buffer.from([...lines, markerEnd].join(newline));
}

/**
 * 更新根 EditorConfig 的受管區塊，保留兩側的原始位元組及換行。
 * @param {Buffer | null} previous 原有檔案內容，檔案不存在時傳入 null。
 * @param {EffectiveConfig} config 有效的命名設定。
 * @returns {Buffer} 可直接寫入的 EditorConfig。
 */
export function renderEditorConfig(previous, config) {
  if (previous === null) return Buffer.concat([Buffer.from('root = true\n\n'), renderBlock(config, '\n'), Buffer.from('\n')]);

  const offset = previous.subarray(0, utf8Bom.length).equals(utf8Bom) ? utf8Bom.length : 0;
  const markers = findMarkers(previous, offset);
  if (markers.length) {
    const [start, end] = markers;
    return Buffer.concat([previous.subarray(0, start.start), renderBlock(config, start.newline), previous.subarray(end.end)]);
  }

  const firstLf = previous.indexOf(0x0a, offset);
  const newline = firstLf > 0 && previous[firstLf - 1] === 0x0d ? '\r\n' : '\n';
  const separator = previous.length === offset || previous.at(-1) === 0x0a ? '' : newline;
  return Buffer.concat([previous, Buffer.from(separator), renderBlock(config, newline), Buffer.from(newline)]);
}
