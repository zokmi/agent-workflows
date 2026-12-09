// @ts-check
import { exclusionPatterns, normalizeGlobPath } from './glob.mjs';

/** @typedef {import('./config-loader.mjs').EffectiveConfig} EffectiveConfig */
/** @typedef {'commonjs'|'module'} ModuleType */
/** @typedef {EffectiveConfig['typescript']['rules'][number]} TypeScriptRule */

/**
 * 轉譯排除語法，保留共用 glob 支援的分段萬用字元和大括號替代項。
 * @param {string} pattern
 */
function eslintGlob(pattern) {
  return normalizeGlobPath(pattern).split('/').map(segment => {
    if (segment === '**') return segment;
    return segment.replace(/\{([^{}]*,[^{}]*)\}|\*+|[{}[\]#!()+@]/g, (token, alternatives) => {
      if (alternatives !== undefined) return token.replace(/[\[\]#!()+@]/g, '\\$&').replace(/\*+/g, '*');
      return token.startsWith('*') ? '*' : '\\' + token;
    });
  }).join('/');
}

/**
 * 僅投影 typescript-eslint 支援的命名規則欄位。
 * @param {TypeScriptRule} rule
 */
function eslintRule({ selector, format, modifiers, types, prefix, suffix }) {
  const booleanPrefix = types?.includes('boolean') && prefix?.length;
  return {
    selector: selector.length === 1 ? selector[0] : selector,
    format,
    modifiers,
    types,
    prefix,
    suffix,
    // typescript-eslint 會接受空字串的大小寫格式，因此明確要求布林前綴後仍有內容。
    custom: booleanPrefix ? { regex: '.', match: true } : undefined,
  };
}

/**
 * 產生可由既有 ESLint flat config 匯入的命名設定。
 * @param {EffectiveConfig} config 有效的命名設定。
 * @param {ModuleType} moduleType 擁有產物的套件模組類型。
 * @param {string[]} [excludes] 同步規劃時可傳入已依 ESLint 根轉換的完整排除清單。
 * @returns {string} ESM 或 CommonJS JavaScript。
 */
export function renderEslintNaming(config, moduleType, excludes = exclusionPatterns('typescript', config)) {
  const ignores = [...new Set(excludes.map(eslintGlob))];
  const lines = [
    '// 由 docs/coding-style.md 產生，請勿手改。',
    '',
    '/** 啟用命名規則。typed 只在既有 ESLint 設定提供型別資訊時使用。 */',
    (moduleType === 'module' ? 'export ' : '') + 'function codingStyleNaming({ typed = false } = {}) {',
    '  const options = [',
  ];
  for (const rule of config.typescript.rules) {
    const sourceFile = rule.source.file.split(/[\\/]/).at(-1)?.replace(/[\r\n\u0085\u2028\u2029]/g, ' ');
    const option = JSON.stringify(eslintRule(rule));
    lines.push('    // 來源 ' + rule.source.layer + ' ' + sourceFile + ':' + rule.source.line);
    lines.push('    ' + (rule.types?.length ? '...(typed ? [' + option + '] : [])' : option) + ',');
  }
  lines.push(
    '  ];',
    '  return {',
    '    files: ' + JSON.stringify(['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts']) + ',',
    '    ignores: ' + JSON.stringify(ignores) + ',',
    "    rules: options.length ? { '@typescript-eslint/naming-convention': ['error', ...options] } : {},",
    '  };',
    '}',
  );
  if (moduleType === 'commonjs') lines.push('', 'module.exports = { codingStyleNaming };');
  return lines.join('\n') + '\n';
}
