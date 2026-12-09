// @ts-check

/** @typedef {import('./yaml-subset.mjs').YamlValue} YamlValue */
/** @typedef {import('./yaml-subset.mjs').YamlMap} YamlMap */
/** @typedef {import('./yaml-subset.mjs').ParsedFrontmatter} ParsedFrontmatter */
/** @typedef {{ file: string, locations: Map<string, number> }} ValidationContext */

const csharpKinds = ['*', 'namespace', 'class', 'struct', 'interface', 'enum', 'property',
  'method', 'field', 'event', 'delegate', 'parameter', 'type_parameter', 'local', 'local_function'];
const csharpAccessibilities = ['*', 'public', 'internal', 'private', 'protected', 'protected_internal', 'private_protected', 'local'];
const csharpModifiers = ['abstract', 'async', 'const', 'readonly', 'static'];
const csharpStyles = /** @type {const} */ (['pascal_case', 'camel_case', 'first_word_upper', 'all_upper', 'all_lower']);
const csharpSeverities = /** @type {const} */ (['warning', 'error', 'suggestion', 'silent', 'none']);
const tsModifiers = ['abstract', 'async', 'const', 'default', 'destructured', 'exported', 'global', 'namespace',
  'override', '#private', 'private', 'protected', 'public', 'readonly', 'requiresQuotes', 'static', 'unused'];
const tsAccessorModifiers = ['abstract', 'override', 'private', 'protected', 'public', 'requiresQuotes', 'static'];
const tsClassMethodModifiers = [...tsAccessorModifiers, '#private', 'async'];
const tsClassPropertyModifiers = [...tsAccessorModifiers, '#private', 'readonly'];
const tsMemberModifiers = [...tsClassPropertyModifiers, 'async'];
const tsExportedModifiers = ['exported', 'unused'];
const tsObjectMemberModifiers = ['public', 'requiresQuotes'];

// 依 typescript-eslint 實際使用的命名規則 schema 維護選擇器選項。
// https://github.com/typescript-eslint/typescript-eslint/blob/main/packages/eslint-plugin/src/rules/naming-convention-utils/schema.ts
/** @type {Record<string, readonly string[]>} */
const tsSelectorModifiers = {
  default: tsModifiers,
  accessor: tsAccessorModifiers,
  memberLike: tsMemberModifiers,
  method: tsClassMethodModifiers,
  property: tsMemberModifiers,
  typeLike: ['abstract', ...tsExportedModifiers],
  variableLike: ['async', 'unused'],
  autoAccessor: tsAccessorModifiers,
  classicAccessor: tsAccessorModifiers,
  class: ['abstract', ...tsExportedModifiers],
  classMethod: tsClassMethodModifiers,
  classProperty: tsClassPropertyModifiers,
  enum: tsExportedModifiers,
  enumMember: ['requiresQuotes'],
  function: ['async', 'exported', 'global', 'unused'],
  import: ['default', 'namespace'],
  interface: tsExportedModifiers,
  objectLiteralMethod: ['async', ...tsObjectMemberModifiers],
  objectLiteralProperty: tsObjectMemberModifiers,
  parameter: ['destructured', 'unused'],
  parameterProperty: ['private', 'protected', 'public', 'readonly'],
  typeAlias: tsExportedModifiers,
  typeMethod: tsObjectMemberModifiers,
  typeParameter: ['unused'],
  typeProperty: ['public', 'readonly', 'requiresQuotes'],
  variable: ['async', 'const', 'destructured', 'exported', 'global', 'unused'],
};
const tsSelectors = Object.keys(tsSelectorModifiers);
const tsTypedSelectors = new Set(['accessor', 'autoAccessor', 'classicAccessor', 'classProperty',
  'objectLiteralProperty', 'parameter', 'parameterProperty', 'property', 'typeProperty', 'variable']);
const tsTypes = ['array', 'boolean', 'function', 'number', 'string'];
const tsFormats = ['camelCase', 'strictCamelCase', 'PascalCase', 'StrictPascalCase', 'snake_case', 'UPPER_CASE'];

/**
 * @typedef {object} CSharpSymbolGroup
 * @property {string[]} kinds 符號種類
 * @property {string[]} [accessibilities] 存取層級，未指定時不限
 * @property {string[]} [modifiers] 需同時符合的修飾詞
 */

/**
 * @typedef {object} CSharpNamingRule
 * @property {CSharpSymbolGroup} symbols 規則適用的符號
 * @property {(typeof csharpStyles)[number]} style EditorConfig 大小寫樣式
 * @property {(typeof csharpSeverities)[number]} [severity] 診斷嚴重度
 * @property {string} [prefix] 必要前綴
 * @property {string} [suffix] 必要後綴
 */

/**
 * @typedef {object} TypeScriptNamingRule
 * @property {string[]} selector 規則適用的識別字
 * @property {string[]} format 可接受的大小寫樣式
 * @property {string[]} [modifiers] 需同時符合的修飾詞
 * @property {string[]} [types] 可接受的型別
 * @property {string[]} [prefix] 可接受的前綴
 * @property {string[]} [suffix] 可接受的後綴
 */

/**
 * @template Rule
 * @typedef {object} LanguageSettings
 * @property {Rule[]} [naming] 本層宣告的命名規則
 * @property {string[]} [exclude] 本層宣告的排除路徑
 * @property {boolean} [exclude_reset] 是否捨棄上層排除路徑
 */

/**
 * @typedef {object} LayerSettings
 * @property {boolean} [extends] 是否繼承上層設定
 * @property {LanguageSettings<CSharpNamingRule>} [csharp] C# 設定
 * @property {LanguageSettings<TypeScriptNamingRule>} [typescript] TypeScript 設定
 */

/**
 * 將診斷定位到欄位或最近有來源的父層。
 * @param {ValidationContext} context
 * @param {string} path
 * @param {string} message
 * @returns {never}
 */
function invalid(context, path, message) {
  let locationPath = path;
  while (locationPath && !context.locations.has(locationPath)) {
    locationPath = locationPath.replace(/(?:\[\d+\]|\.[^.[\]]+|^[^.[]+)$/, '');
  }
  const line = context.locations.get(locationPath) ?? 1;
  throw new Error(context.file + ':' + line + ' ' + path + '：' + message);
}

/**
 * 驗證物件類型並拒絕契約外的欄位。
 * @param {ValidationContext} context
 * @param {YamlValue | undefined} value
 * @param {string} path
 * @param {string[]} fields
 * @returns {YamlMap}
 */
function readObject(context, value, path, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return invalid(context, path, '必須是物件');
  }
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) invalid(context, path ? path + '.' + key : key, '未知的欄位');
  }
  return value;
}

/**
 * 驗證布林，保留 false 作為明確的設定。
 * @param {ValidationContext} context
 * @param {YamlValue} value
 * @param {string} path
 */
function readBoolean(context, value, path) {
  if (typeof value !== 'boolean') return invalid(context, path, '必須是布林值 true 或 false');
  return value;
}

/**
 * 讀取可以直接寫入產物的單行字串，不接受換行及控制字元。
 * @param {ValidationContext} context
 * @param {YamlValue | undefined} value
 * @param {string} path
 * @param {boolean} [canBeEmpty]
 */
function readString(context, value, path, canBeEmpty = false) {
  if (typeof value !== 'string' || /[\u0000-\u001F\u007F\u0085\u2028\u2029]/.test(value) ||
      (!canBeEmpty && !value.trim())) {
    return invalid(context, path, canBeEmpty ? '必須是單行字串' : '必須是非空白的單行字串');
  }
  return value;
}

/**
 * 驗證列舉值，列出可用選項。
 * @template {string} Choice
 * @param {ValidationContext} context
 * @param {YamlValue | undefined} value
 * @param {string} path
 * @param {readonly Choice[]} choices
 * @returns {Choice}
 */
function readEnum(context, value, path, choices) {
  const matched = choices.find(choice => choice === value);
  if (matched === undefined) return invalid(context, path, '允許值為 ' + choices.join('、'));
  return matched;
}

/**
 * 驗證清單並逐項提供路徑。允許單值的欄位會轉成一項清單。
 * @template Value
 * @param {ValidationContext} context
 * @param {YamlValue | undefined} value
 * @param {string} path
 * @param {(context: ValidationContext, entry: YamlValue, path: string) => Value} readItem
 * @param {{ allowScalar?: boolean, nonEmpty?: boolean }} [options]
 * @returns {Value[]}
 */
function readList(context, value, path, readItem, { allowScalar = false, nonEmpty = false } = {}) {
  if (allowScalar && typeof value === 'string') return [readItem(context, value, path)];
  if (!Array.isArray(value) || (nonEmpty && value.length === 0)) {
    return invalid(context, path, nonEmpty ? '必須是非空清單' : '必須是清單');
  }
  return value.map((item, index) => readItem(context, item, path + '[' + index + ']'));
}

/**
 * 讀取列舉清單或單一列舉值。
 * @param {ValidationContext} context
 * @param {YamlValue | undefined} value
 * @param {string} path
 * @param {string[]} choices
 * @param {{ allowScalar?: boolean, nonEmpty?: boolean }} [options]
 */
function readEnumList(context, value, path, choices, options) {
  return readList(context, value, path, (state, item, itemPath) => readEnum(state, item, itemPath, choices), options);
}

/**
 * 正規化 C# 規則，保留未指定的選用欄位以供合併時判斷。
 * @param {ValidationContext} context
 * @param {YamlValue} value
 * @param {string} path
 * @returns {CSharpNamingRule}
 */
function readCSharpRule(context, value, path) {
  const rule = readObject(context, value, path, ['symbols', 'style', 'severity', 'prefix', 'suffix']);
  const style = readEnum(context, rule.style, path + '.style', csharpStyles);
  const symbolPath = path + '.symbols';
  const group = readObject(context, rule.symbols, symbolPath, ['kinds', 'accessibilities', 'modifiers']);
  /** @type {CSharpNamingRule} */
  const result = {
    symbols: { kinds: readEnumList(context, group.kinds, symbolPath + '.kinds', csharpKinds, { nonEmpty: true }) },
    style,
  };
  if (Object.hasOwn(group, 'accessibilities')) {
    result.symbols.accessibilities = readEnumList(context, group.accessibilities, symbolPath + '.accessibilities',
      csharpAccessibilities, { nonEmpty: true });
  }
  if (Object.hasOwn(group, 'modifiers')) {
    result.symbols.modifiers = readEnumList(context, group.modifiers, symbolPath + '.modifiers', csharpModifiers);
  }
  if (Object.hasOwn(rule, 'severity')) result.severity = readEnum(context, rule.severity, path + '.severity', csharpSeverities);
  for (const field of /** @type {const} */ (['prefix', 'suffix'])) {
    if (Object.hasOwn(rule, field)) result[field] = readString(context, rule[field], path + '.' + field, true);
  }
  return result;
}

/**
 * 正規化 TypeScript 規則，將選擇器、格式及附加條件統一成清單。
 * @param {ValidationContext} context
 * @param {YamlValue} value
 * @param {string} path
 * @returns {TypeScriptNamingRule}
 */
function readTypeScriptRule(context, value, path) {
  const fields = /** @type {const} */ ([
    ['modifiers', tsModifiers],
    ['types', tsTypes],
  ]);
  const rule = readObject(context, value, path, ['selector', 'format', 'modifiers', 'types', 'prefix', 'suffix']);
  const requiredList = { allowScalar: true, nonEmpty: true };
  /** @type {TypeScriptNamingRule} */
  const result = {
    selector: readEnumList(context, rule.selector, path + '.selector', tsSelectors, requiredList),
    format: readEnumList(context, rule.format, path + '.format', tsFormats, requiredList),
  };
  for (const [field, choices] of fields) {
    if (Object.hasOwn(rule, field)) {
      result[field] = readEnumList(context, rule[field], path + '.' + field, choices, { allowScalar: true, nonEmpty: field === 'types' });
    }
  }
  for (const field of /** @type {const} */ (['prefix', 'suffix'])) {
    if (Object.hasOwn(rule, field)) result[field] = readList(context, rule[field], path + '.' + field, readString, requiredList);
  }
  const modifiers = result.modifiers ?? [];
  for (const selector of result.selector) {
    if (result.types && !tsTypedSelectors.has(selector)) {
      invalid(context, path + '.types', '選擇器 ' + selector + ' 不支援 types。此欄位適用於 ' + [...tsTypedSelectors].join('、'));
    }
    const allowed = tsSelectorModifiers[selector];
    const index = modifiers.findIndex(modifier => !allowed.includes(modifier));
    if (index !== -1) {
      const modifierPath = Array.isArray(rule.modifiers) ? path + '.modifiers[' + index + ']' : path + '.modifiers';
      invalid(context, modifierPath, '選擇器 ' + selector + ' 不支援修飾詞 ' + modifiers[index] + '。允許值為 ' + allowed.join('、'));
    }
  }
  return result;
}

/**
 * 驗證語言區段與該語言的規則清單。
 * @template Rule
 * @param {ValidationContext} context
 * @param {YamlValue} value
 * @param {string} path
 * @param {(context: ValidationContext, entry: YamlValue, path: string) => Rule} readRule
 * @returns {LanguageSettings<Rule>}
 */
function readLanguage(context, value, path, readRule) {
  const language = readObject(context, value, path, ['naming', 'exclude', 'exclude_reset']);
  /** @type {LanguageSettings<Rule>} */
  const result = {};
  if (Object.hasOwn(language, 'naming')) result.naming = readList(context, language.naming, path + '.naming', readRule);
  if (Object.hasOwn(language, 'exclude')) result.exclude = readList(context, language.exclude, path + '.exclude', readString);
  if (Object.hasOwn(language, 'exclude_reset')) {
    result.exclude_reset = readBoolean(context, language.exclude_reset, path + '.exclude_reset');
  }
  return result;
}

/**
 * 驗證並正規化單一設定層。省略的欄位交由合併階段處理。
 * @param {ParsedFrontmatter} parsed
 * @param {string} file
 * @returns {LayerSettings}
 */
export function validateLayer(parsed, file) {
  const context = { file, locations: parsed.locations };
  const layer = readObject(context, parsed.data, '', ['extends', 'csharp', 'typescript']);
  /** @type {LayerSettings} */
  const result = {};
  if (Object.hasOwn(layer, 'extends')) result.extends = readBoolean(context, layer.extends, 'extends');
  if (Object.hasOwn(layer, 'csharp')) result.csharp = readLanguage(context, layer.csharp, 'csharp', readCSharpRule);
  if (Object.hasOwn(layer, 'typescript')) result.typescript = readLanguage(context, layer.typescript, 'typescript', readTypeScriptRule);
  return result;
}
