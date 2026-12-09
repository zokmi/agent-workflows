// @ts-check
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { validateLayer } from '../lib/schema.mjs';
import { parseFrontmatter } from '../lib/yaml-subset.mjs';

const file = 'docs/coding-style.md';

/**
 * 將測試設定包成 Markdown，模擬實際解析入口。
 * @param {string} yaml
 */
function markdown(yaml) {
  return ['---', yaml, '---', '', '# 團隊決策', '保留 Markdown 正文。', ''].join('\n');
}

/**
 * 解析並驗證一個只供測試使用的 Markdown 片段。
 * @param {string} yaml
 */
function readLayer(yaml) {
  return validateLayer(parseFrontmatter(markdown(yaml), file), file);
}

test('僅解析首段 frontmatter，支援 BOM、CRLF、引號、多種純量與註解', () => {
  const source = '\uFEFF' + markdown([
    'extends: false # 保留本層',
    'count: 42',
    'missing: null',
    'csharp:',
    '  exclude:',
    '    - "src/#report, a/**" # 行尾註解',
    "    - 'O''Brien/**/*.cs'",
    'typescript:',
    '  exclude: ["src/a b/**", "path\\\\name.ts", "path # two"]',
  ].join('\n')).replaceAll('\n', '\r\n');
  const parsed = parseFrontmatter(source, file);
  assert.deepEqual(parsed.data, {
    extends: false,
    count: 42,
    missing: null,
    csharp: { exclude: ['src/#report, a/**', "O'Brien/**/*.cs"] },
    typescript: { exclude: ['src/a b/**', 'path\\name.ts', 'path # two'] },
  });
  assert.equal(parsed.locations.get('csharp.exclude[1]'), 8);
  assert.equal(parsed.locations.get('typescript.exclude[2]'), 10);
});

test('純量中的引號保留字面值，只有開頭的引號能保留井字號', () => {
  const parsed = parseFrontmatter(markdown([
    'csharp:',
    '  exclude:',
    "    - src/build 'old # end'",
    "    - 'src/quoted: comma, # part' # ignored",
    'typescript:',
    '  exclude: ["a: x, # one",\"b: y, # two\"] # ignored',
  ].join('\n')), file);
  assert.deepEqual(parsed.data, {
    csharp: { exclude: ["src/build 'old", 'src/quoted: comma, # part'] },
    typescript: { exclude: ['a: x, # one', 'b: y, # two'] },
  });
});
test('驗證 C# 符號區塊及 TS 可複選欄位，保留未指定欄位的繼承語意', () => {
  const settings = readLayer([
    'csharp:',
    '  naming:',
    '    - symbols:',
    '        kinds:',
    '          - method',
    '        accessibilities: [public, internal]',
    '        modifiers: [async]',
    '      style: pascal_case',
    '      suffix: Async',
    '      severity: warning',
    'typescript:',
    '  exclude_reset: true',
    '  naming:',
    '    - selector: variable',
    '      modifiers: [const, global]',
    '      types:',
    '        - boolean',
    '      format: [PascalCase, StrictPascalCase]',
    '      prefix: [is, has, can, should]',
    '      suffix: Ready',
  ].join('\n'));
  assert.deepEqual(settings, {
    csharp: {
      naming: [{
        symbols: { kinds: ['method'], accessibilities: ['public', 'internal'], modifiers: ['async'] },
        style: 'pascal_case', suffix: 'Async', severity: 'warning',
      }],
    },
    typescript: {
      exclude_reset: true,
      naming: [{
        selector: ['variable'], modifiers: ['const', 'global'], types: ['boolean'],
        format: ['PascalCase', 'StrictPascalCase'], prefix: ['is', 'has', 'can', 'should'], suffix: ['Ready'],
      }],
    },
  });
});

test('支援空規則清單與空 frontmatter', () => {
  assert.deepEqual(readLayer('csharp:\n  naming: []\n  exclude: []'), { csharp: { naming: [], exclude: [] } });
  assert.deepEqual(readLayer('# 只保留註解'), {});
});

test('拒絕 YAML 進階語法並提供檔案和行號', () => {
  for (const [yaml, line] of /** @type {const} */ ([
    ['extends: &anchor true', 2],
    ['extends: *anchor', 2],
    ['extends: !!str true', 2],
    ['csharp: |\n  plain', 2],
    ['csharp: >-\n  plain', 2],
    ['csharp: {exclude: []}', 2],
    ['csharp:\n  nested:\n    unexpected: true', 4],
    ['csharp:\n  exclude:\n    - [a, b]', 4],
    ['typescript:\n  naming:\n    - selector: variable\n      complex:\n        types: [boolean]', 6],
    ['csharp:\n\texclude: []', 3],
  ])) {
    assert.throws(() => parseFrontmatter(markdown(yaml), file), new RegExp('coding-style\\.md:' + line + '.*不支援的語法'));
  }
});

test('拒絕重複鍵與原型敏感鍵，定位到違規欄位', () => {
  assert.throws(() => readLayer('extends: true\nextends: false'), /coding-style\.md:3.*extends.*重複/);
  assert.throws(() => readLayer('typescript:\n  naming:\n    - selector: variable\n      selector: class'), /coding-style\.md:5.*typescript\.naming\[0\]\.selector.*重複/);
  assert.throws(() => readLayer('__proto__: 攔截'), /coding-style\.md:2.*__proto__/);
  assert.throws(() => readLayer('csharp:\n  constructor: 攔截'), /coding-style\.md:3.*csharp\.constructor/);
  assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
});

test('拒絕缺少起訖標記的 Markdown 並定位錯誤', () => {
  assert.throws(() => parseFrontmatter('# 沒有定義', file), /coding-style\.md:1.*frontmatter/);
  assert.throws(() => parseFrontmatter('---\nextends: false', file), /coding-style\.md:1.*frontmatter/);
});

test('驗證診斷列出欄位路徑及允許值，定位每個無效元素', () => {
  assert.throws(() => readLayer('csharp:\n  naming:\n    - symbols:\n        kinds: [method]\n      style: badCase'),
    /coding-style\.md:6.*csharp\.naming\[0\]\.style.*pascal_case.*camel_case/);
  assert.throws(() => readLayer('typescript:\n  naming:\n    - selector: variable\n      format:\n        - camelCase\n        - nonsense'),
    /coding-style\.md:7.*typescript\.naming\[0\]\.format\[1\].*camelCase/);
  assert.throws(() => readLayer('typescript:\n  naming:\n    - selector: variable\n      format: camelCase\n      severity: warn'),
    /coding-style\.md:6.*typescript\.naming\[0\]\.severity/);
  assert.throws(() => readLayer('extends: "false"'), /coding-style\.md:2.*extends.*布林/);
  assert.throws(() => readLayer('csharp:\n  exclude: [true]'), /coding-style\.md:3.*csharp\.exclude\[0\].*字串/);
  assert.throws(() => readLayer('csharp:\n  naming:\n    - symbols:\n        kinds: []\n      style: camel_case'), /coding-style\.md:5.*csharp\.naming\[0\]\.symbols\.kinds/);
  assert.throws(() => readLayer('csharp:\n  naming:\n    - symbols:\n        kinds: method'), /coding-style\.md:4.*csharp\.naming\[0\]\.style/);
});

test('拒絕選擇器無法使用的型別及修飾詞，列出來源與可用選項', () => {
  assert.throws(() => readLayer([
    'typescript:', '  naming:', '    - selector: class', '      format: PascalCase', '      types: [boolean]',
  ].join('\n')), /coding-style\.md:6.*typescript\.naming\[0\]\.types.*class.*variable/);
  assert.throws(() => readLayer([
    'typescript:', '  naming:', '    - selector: class', '      format: PascalCase', '      modifiers:',
    '        - abstract', '        - global',
  ].join('\n')), /coding-style\.md:8.*typescript\.naming\[0\]\.modifiers\[1\].*class.*global.*abstract.*exported.*unused/);
});

test('多選規則逐一核對選擇器，並依照分組選擇器的選項驗證', () => {
  const readRule = (/** @type {string} */ selector, /** @type {string} */ conditions) => readLayer([
    'typescript:', '  naming:', '    - selector: ' + selector, '      format: camelCase', '      ' + conditions,
  ].join('\n')).typescript?.naming?.[0];
  assert.deepEqual(readRule('[variable, parameter]', 'types: [boolean]')?.types, ['boolean']);
  assert.deepEqual(readRule('[variable, function]', 'modifiers: [global]')?.modifiers, ['global']);
  assert.deepEqual(readRule('memberLike', 'modifiers: [protected]')?.modifiers, ['protected']);
  assert.deepEqual(readRule('property', 'types: [string]')?.types, ['string']);
  assert.throws(() => readRule('[variable, class]', 'types: [boolean]'),
    /coding-style\.md:6.*typescript\.naming\[0\]\.types.*class/);
  assert.throws(() => readRule('[variable, parameter]', 'modifiers: [global]'),
    /coding-style\.md:6.*typescript\.naming\[0\]\.modifiers\[0\].*parameter.*global.*destructured.*unused/);
  assert.throws(() => readRule('variableLike', 'types: [string]'),
    /coding-style\.md:6.*typescript\.naming\[0\]\.types.*variableLike/);
});

test('預設規則包含 C# 類別、介面、私有欄位、非同步方法、參數與區域變數', async () => {
  const source = await readFile(new URL('../references/default-coding-style.md', import.meta.url), 'utf8');
  const rules = validateLayer(parseFrontmatter(source, file), file).csharp?.naming ?? [];
  assert.ok(rules.some(rule => rule.symbols.kinds.includes('class') && rule.style === 'pascal_case'));
  assert.ok(rules.some(rule => rule.symbols.kinds.includes('interface') && rule.prefix === 'I'));
  assert.ok(rules.some(rule => rule.symbols.kinds.includes('field') && rule.symbols.accessibilities?.includes('private') &&
    rule.prefix === '_' && rule.style === 'camel_case'));
  assert.ok(rules.some(rule => rule.symbols.kinds.includes('method') && rule.symbols.modifiers?.includes('async') && rule.suffix === 'Async'));
  for (const kind of ['parameter', 'local']) {
    assert.ok(rules.some(rule => rule.symbols.kinds.includes(kind) && rule.style === 'camel_case'), kind);
  }
  assert.ok(rules.every(rule => rule.severity === 'warning'));
});

test('預設 TS 規則包含型別 PascalCase、變數 camelCase、頂層 UPPER_CASE 與布林前綴', async () => {
  const source = await readFile(new URL('../references/default-coding-style.md', import.meta.url), 'utf8');
  const rules = validateLayer(parseFrontmatter(source, file), file).typescript?.naming ?? [];
  assert.ok(rules.some(rule => rule.selector.includes('typeLike') && rule.format.includes('PascalCase')));
  assert.ok(rules.some(rule => rule.selector.includes('variable') && rule.format.includes('camelCase')));
  assert.ok(rules.some(rule => rule.selector.includes('variable') && rule.modifiers?.includes('const') &&
    rule.modifiers.includes('global') && rule.format.includes('UPPER_CASE') && rule.format.includes('camelCase')));
  const booleanRule = rules.find(rule => rule.selector.includes('variable') && rule.types?.includes('boolean'));
  assert.deepEqual(booleanRule?.prefix, ['is', 'has', 'can', 'should']);
  assert.deepEqual(booleanRule?.format, ['PascalCase']);
});
