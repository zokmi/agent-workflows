// @ts-check
import assert from 'node:assert/strict';
import { realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from '../lib/config-loader.mjs';
import { renderEditorConfig } from '../lib/editorconfig-writer.mjs';
import { renderEslintNaming } from '../lib/eslint-config-writer.mjs';
import { planSync } from '../lib/sync-config.mjs';

const start = '# >>> coding-style:naming';
const end = '# <<< coding-style:naming';
const defaultFile = fileURLToPath(new URL('../references/default-coding-style.md', import.meta.url));

/** 建立隔離的測試工作根，測試完成時清除。 @param {import('node:test').TestContext} context */
function projectRoot(context) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'coding-style-writers-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** 讀取未物化的設定樣本。 @param {string} path */
function fixture(path) {
  return readFileSync(new URL('fixtures/projects/' + path, import.meta.url));
}

/** 依快照入口提供專案規範，不讀取個人檔。 @param {string} root */
function configFor(root) {
  return loadConfig({
    root,
    defaultFile,
    readProject: () => [
      '---', 'csharp:', '  exclude: [legacy.cs, src/**/old*.cs, "**/[literal].cs"]',
      'typescript:', '  exclude: [web/legacy/*.ts, elsewhere/**/*.ts, "**/.generated/**"]', '---',
    ].join('\n'),
  });
}

/** 透過節點模組載入器載入暫存設定。 @param {string} root @param {string} path */
async function loadModule(root, path) {
  return import(pathToFileURL(join(root, path)).href);
}

test('新 EditorConfig 宣告 root 並以獨立鍵輸出較具體的 C# 規則', context => {
  const config = configFor(projectRoot(context));
  const result = renderEditorConfig(null, config);
  const text = result.toString();
  assert.match(text, /^root = true\n\n# >>> coding-style:naming\n/);
  assert.match(text, /由 docs\/coding-style\.md 產生，請勿手改/);
  assert.match(text, /default.*default-coding-style\.md:\d+/);
  assert.match(text, /\[\*\.cs\]/);
  assert.match(text, /dotnet_naming_symbols\.coding_style_naming_\w+\.required_modifiers = async/);
  assert.match(text, /dotnet_naming_style\.coding_style_naming_\w+\.required_prefix = I/);
  assert.match(text, /dotnet_naming_style\.coding_style_naming_\w+\.required_suffix = Async/);
  assert.match(text, /\[\/legacy\.cs\]\ndotnet_naming_rule\.coding_style_naming_\w+\.style = unset/);
  assert.match(text, /\[src\/old\*\.cs\]/);
  assert.match(text, /\[src\/\*\*\/old\*\.cs\]/);
  assert.match(text, /\[obj\/\*\*\]/);
  assert.match(text, /\[\*\.g\.cs\]/);
  assert.match(text, /\[\\\[literal\\\]\.cs\]/);
  assert.doesNotMatch(text, /dotnet_diagnostic\.IDE1006/);
  assert.deepEqual(renderEditorConfig(result, config), result);
});

test('附加區塊時保留 UTF-8 BOM、LF／CRLF 與無結尾換行的既有位元組', context => {
  const config = configFor(projectRoot(context));
  const text = fixture('csharp/editorconfig.txt').toString().replace(/\r\n/g, '\n').trimEnd();
  for (const newline of ['\n', '\r\n']) {
    for (const bom of ['', '\uFEFF']) {
      for (const finalNewline of ['', newline]) {
        const bytes = Buffer.from(bom + text.replaceAll('\n', newline) + finalNewline);
        const result = renderEditorConfig(bytes, config);
        assert.deepEqual(result.subarray(0, bytes.length), bytes);
        assert.ok(result.subarray(bytes.length).toString().startsWith((finalNewline ? '' : newline) + start));
        assert.ok(result.toString().includes(newline + end + newline));
        assert.deepEqual(renderEditorConfig(result, config), result);
      }
    }
  }
});

test('置換區塊時保留標記前後的原始位元組與標記行的結尾分隔', context => {
  const config = configFor(projectRoot(context));
  const prefix = Buffer.concat([Buffer.from('\uFEFFroot = true\r\n# '), Buffer.from([0xff]), Buffer.from('\r\n')]);
  const suffix = Buffer.from('\n[*.cs]\nindent_size = 2');
  const previous = Buffer.concat([prefix, Buffer.from(start + '\r\nold content\r\n' + end), suffix]);
  const result = renderEditorConfig(previous, config);
  assert.deepEqual(result.subarray(0, prefix.length), prefix);
  assert.deepEqual(result.subarray(-suffix.length), suffix);
  assert.ok(result.toString().includes(start + '\r\n'));
  assert.doesNotMatch(result.toString(), /old content/);
  const bomMarker = Buffer.from('\uFEFF' + start + '\n' + end);
  const replaced = renderEditorConfig(bomMarker, config);
  assert.ok(replaced.toString().startsWith('\uFEFF' + start));
  assert.ok(replaced.toString().endsWith(end));
});

test('孤立、反向與重複標記都拒絕產生 EditorConfig', context => {
  const config = configFor(projectRoot(context));
  for (const lines of [[start], [end], [end, start], [start, start, end], [start, end, end], ['  ' + start, end]]) {
    assert.throws(() => renderEditorConfig(Buffer.from(lines.join('\n')), config), /標記/);
  }
});

test('ESLint 設定依 typed 開關提供布林規則並排除生成檔', async context => {
  const root = projectRoot(context);
  const config = configFor(root);
  const filename = 'eslint.naming.generated.js';
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  const output = renderEslintNaming(config, 'module');
  writeFileSync(join(root, filename), output);
  assert.match(output, /default.*default-coding-style\.md:\d+/);
  assert.equal(renderEslintNaming(config, 'module'), output);
  const { codingStyleNaming } = await loadModule(root, filename);
  const untyped = codingStyleNaming();
  const typed = codingStyleNaming({ typed: true });
  assert.ok(typed.files.includes('**/*.ts'));
  assert.ok(typed.ignores.includes('**/*.d.ts'));
  assert.ok(typed.ignores.includes('web/legacy/*.ts'));
  assert.deepEqual(Object.keys(typed.rules), ['@typescript-eslint/naming-convention']);
  const [severity, ...options] = typed.rules['@typescript-eslint/naming-convention'];
  assert.equal(severity, 'error');
  assert.deepEqual(options.find(option => option.types), {
    selector: 'variable', types: ['boolean'], prefix: ['is', 'has', 'can', 'should'], format: ['PascalCase'],
    custom: { regex: '.', match: true },
  });
  assert.deepEqual(options.find(option => option.modifiers?.includes('const')).format, ['camelCase', 'UPPER_CASE']);
  assert.ok(untyped.rules['@typescript-eslint/naming-convention'].slice(1).every(option => !option.types));
});

test('同步規劃在相同的磁碟和快照輸入辨識兩個 ESLint 根並產生可匯入的產物', async context => {
  const root = projectRoot(context);
  const config = configFor(root);
  const snapshot = new Map([
    ['.editorconfig', fixture('csharp/editorconfig.txt')],
    ['package.json', fixture('mixed/package.json')],
    ['frontend/package.json', fixture('frontend/package.json')],
    ['frontend/eslint.config.js', fixture('frontend/eslint-config.txt')],
    ['web/eslint.config.mjs', fixture('mixed/web/eslint-config.txt')],
    ['web/eslint.naming.generated.js', Buffer.from('stale')],
  ]);
  for (const [path, bytes] of snapshot) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  }
  const paths = [...snapshot.keys()];
  const plan = planSync({ root, config, files: { paths, read: path => snapshot.get(path) ?? null } });
  const diskPlan = planSync({
    root, config, files: { paths, read: path => {
      try {
        return readFileSync(join(root, path));
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
        throw error;
      }
    } },
  });
  assert.deepEqual(diskPlan, plan);
  assert.deepEqual(plan.map(({ path, status }) => [path, status]), [
    ['.editorconfig', 'changed'],
    ['frontend/eslint.naming.generated.js', 'missing'],
    ['web/eslint.naming.generated.js', 'changed'],
  ]);
  assert.match(plan[1].eslintImport ?? '', /require\('\.\/eslint\.naming\.generated\.js'\)/);
  assert.match(plan[2].eslintImport ?? '', /import \{ codingStyleNaming \} from '\.\/eslint\.naming\.generated\.js'/);
  for (const { path, expected } of plan) {
    writeFileSync(join(root, path), expected);
    snapshot.set(path, expected);
  }
  assert.ok((await loadModule(root, 'frontend/eslint.config.js')).default[0].rules);
  const web = (await loadModule(root, 'web/eslint.config.mjs')).default[0];
  assert.ok(web.ignores.includes('legacy/*.ts'));
  assert.ok(web.ignores.includes('**/.generated/**'));
  assert.ok(!web.ignores.some(pattern => pattern.includes('elsewhere') || pattern.includes('web/legacy')));
  assert.deepEqual(
    planSync({ root, config, files: { paths, read: path => snapshot.get(path) ?? null } }).map(entry => entry.status),
    ['unchanged', 'unchanged', 'unchanged'],
  );
});

test('ESLint 產物沿用既有 CRLF 換行，內容相同時判為已同步', context => {
  const root = projectRoot(context);
  const config = configFor(root);
  const output = 'web/eslint.naming.generated.js';
  const snapshot = /** @type {Map<string, Buffer>} */ (new Map([
    ['web/package.json', Buffer.from('{"type":"module"}')],
    ['web/eslint.config.mjs', fixture('mixed/web/eslint-config.txt')],
  ]));
  const paths = [...snapshot.keys(), output];
  const plan = () => planSync({ root, config, files: { paths, read: path => snapshot.get(path) ?? null } })
    .find(entry => entry.path === output);

  const missing = plan();
  assert.equal(missing?.status, 'missing');
  const lf = missing?.expected ?? Buffer.alloc(0);
  assert.ok(!lf.includes('\r\n'), '新建產物維持 LF');

  snapshot.set(output, lf);
  assert.equal(plan()?.status, 'unchanged', '既有 LF 產物維持 LF');

  const crlf = Buffer.from(lf.toString().replaceAll('\n', '\r\n'));
  snapshot.set(output, crlf);
  const converted = plan();
  assert.equal(converted?.status, 'unchanged', 'autocrlf 簽出的 CRLF 產物不應判為需更新');
  assert.ok(converted?.expected.equals(crlf));

  snapshot.set(output, Buffer.from('// stale\r\n'));
  const stale = plan();
  assert.equal(stale?.status, 'changed', '內容不同時仍判為需更新');
  assert.ok(stale?.expected.equals(crlf), '更新時保留原檔的 CRLF');

  /** @type {[string, Buffer][]} */
  const boundaries = [['空檔', Buffer.alloc(0)], ['開頭即 LF', Buffer.from('\nstale\r\n')]];
  for (const [label, bytes] of boundaries) {
    snapshot.set(output, bytes);
    const boundary = plan();
    assert.equal(boundary?.status, 'changed', label);
    assert.ok(boundary?.expected.equals(lf), label + '維持 LF');
  }

  snapshot.set(output, Buffer.from(lf.toString().replace('\n', '\r\n')));
  const mixed = plan();
  assert.equal(mixed?.status, 'changed', '混用換行時需更新');
  assert.ok(mixed?.expected.equals(crlf), '混用換行依第一個換行統一為 CRLF');
});

test('ESLint 匯入說明依設定的副檔名跨越 ESM 與 CommonJS', context => {
  const root = projectRoot(context);
  const config = configFor(root);
  const repo = new Map([
    ['package.json', Buffer.from('{"type":"module"}')],
    ['app/eslint.config.cjs', Buffer.from('module.exports = [];')],
    ['legacy/package.json', Buffer.from('{"type":"commonjs"}')],
    ['legacy/eslint.config.mjs', Buffer.from('export default [];')],
  ]);
  const [, cjs, esm] = planSync({ root, config, files: { paths: repo.keys(), read: path => repo.get(path) ?? null } });
  assert.match(cjs.eslintImport ?? '', /await import\('\.\/eslint\.naming\.generated\.js'\)/);
  assert.match(esm.eslintImport ?? '', /import .* from '\.\/eslint\.naming\.generated\.js'/);
  assert.throws(() => planSync({
    root, config, files: { paths: ['../eslint.config.js'], read: () => assert.fail('不得讀取逸出的路徑') },
  }), /專案根目錄/);
});

test('只含型別規則時，未啟用 typed 不套用 ESLint 預設命名選項', async context => {
  const root = projectRoot(context);
  const config = loadConfig({
    root, defaultFile,
    readProject: () => [
      '---', 'extends: false', 'typescript:', '  naming:',
      '    - selector: variable', '      types: [boolean]',
      '      prefix: [is]', '      format: [PascalCase]', '---',
    ].join('\n'),
  });
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(root, 'eslint.naming.generated.js'), renderEslintNaming(config, 'module'));
  const { codingStyleNaming } = await loadModule(root, 'eslint.naming.generated.js');
  assert.deepEqual(codingStyleNaming().rules, {});
  const [, booleanRule] = codingStyleNaming({ typed: true }).rules['@typescript-eslint/naming-convention'];
  assert.deepEqual(booleanRule.custom, { regex: '.', match: true });
});

test('快照中的字面反斜線不會被當成目錄分隔符', context => {
  const root = projectRoot(context);
  const config = configFor(root);
  const plan = planSync({
    root, config, files: { paths: ['literal\\eslint.config.mjs'], read: () => null },
  });
  assert.deepEqual(plan.map(entry => entry.path), ['.editorconfig']);
});

test('未宣告套件類型時，ESLint 匯入提示包含兩種可執行的寫法', async context => {
  const root = projectRoot(context);
  const config = configFor(root);
  const repo = new Map([
    ['eslint.config.js', Buffer.from('export default [];')],
    ['package.json', Buffer.from('{}')],
  ]);
  for (const hasPackage of [true, false]) {
    if (!hasPackage) repo.delete('package.json');
    const [, entry] = planSync({ root, config, files: { paths: repo.keys(), read: path => repo.get(path) ?? null } });
    const [esm, commonjs] = (entry.eslintImport ?? '').split('\n\n');
    assert.match(esm, /^\/\/ ESM/);
    assert.match(commonjs, /^\/\/ CommonJS/);
    assert.match(entry.expected.toString(), /module\.exports = \{ codingStyleNaming \}/);

    const directory = hasPackage ? 'package' : 'bare';
    mkdirSync(join(root, directory));
    writeFileSync(join(root, directory, 'eslint.naming.generated.js'), entry.expected);
    writeFileSync(join(root, directory, 'config.mjs'), esm + '\nexport default [codingStyleNaming()];\n');
    writeFileSync(join(root, directory, 'config.cjs'), commonjs + '\nmodule.exports = [codingStyleNaming()];\n');
    assert.ok((await loadModule(root, directory + '/config.mjs')).default[0].rules);
    assert.ok((await loadModule(root, directory + '/config.cjs')).default[0].rules);
  }
});
