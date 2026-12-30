// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { realpathSync, mkdtempSync, mkdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../lib/config-loader.mjs';
import { isExcluded, matchesGlob } from '../lib/glob.mjs';

const defaultContent = [
  '---',
  'csharp:',
  '  naming:',
  '    - symbols:',
  '        kinds: [method, local_function]',
  '        accessibilities: [internal, public]',
  '        modifiers: [async, static]',
  '      style: pascal_case',
  '      severity: warning',
  '      suffix: Async',
  '    - symbols:',
  '        kinds: [interface]',
  '      style: pascal_case',
  '      prefix: I',
  '  exclude: [default/**, shared/**]',
  'typescript:',
  '  naming:',
  '    - selector: [variable, parameter]',
  '      modifiers: [destructured, unused]',
  '      types: [boolean, string]',
  '      format: [camelCase]',
  '      prefix: [is]',
  '  exclude: [default/**]',
  '---',
].join('\n');

const userContent = [
  '---',
  'csharp:',
  '  naming:',
  '    - symbols:',
  '        kinds: [class]',
  '      style: pascal_case',
  '    - symbols:',
  '        kinds: [local_function, method]',
  '        accessibilities: [public, internal]',
  '        modifiers: [static, async]',
  '      style: camel_case',
  '      prefix: _',
  '  exclude: [user/**, shared/**]',
  'typescript:',
  '  naming:',
  '    - selector: [parameter, variable]',
  '      modifiers: [unused, destructured]',
  '      types: [string, boolean]',
  '      format: [PascalCase]',
  '  exclude: [user/**]',
  '---',
].join('\n');

/** 建立隔離的規範檔路徑，並於測試後清理。
 * @param {import('node:test').TestContext} t
 */
function createLayers(t) {
  const directory = mkdtempSync(join(realpathSync.native(tmpdir()), 'coding-style-layers-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, 'project');
  const defaultFile = join(directory, 'default.md');
  const userFile = join(directory, 'user.md');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(defaultFile, defaultContent);
  return { directory, root, defaultFile, userFile };
}

/** 讀取可重用的專案規範樣本。
 * @param {string} name
 */
function fixture(name) {
  return readFileSync(new URL('fixtures/layers/' + name + '.md', import.meta.url));
}

test('三層依正規化條件覆寫規則，保留異鍵與最高層來源', t => {
  const options = createLayers(t);
  writeFileSync(options.userFile, userContent);
  const inherited = loadConfig(options);
  const root = options.root;
  const projectFile = join(root, 'docs', 'coding-style.md');
  writeFileSync(projectFile, [
    '---',
    'csharp:',
    '  naming:',
    '    - symbols:',
    '        kinds: [method, local_function]',
    '        modifiers: [async, static]',
    '        accessibilities: [public, internal]',
    '      style: pascal_case',
    '      severity: error',
    '  exclude: [project/**]',
    '---',
  ].join('\n'));

  const config = loadConfig(options);
  const method = config.csharp.rules.find(rule => rule.symbols.kinds.includes('method'));
  assert.equal(config.mode, 'project');
  assert.equal(config.csharp.rules.length, 3);
  assert.ok(method);
  assert.equal(method.key, inherited.csharp.rules.find(rule => rule.symbols.kinds.includes('method'))?.key);
  assert.equal(method.style, 'pascal_case');
  assert.equal(method.severity, 'error');
  assert.equal(method.prefix, undefined);
  assert.equal(method.suffix, undefined);
  assert.deepEqual(method.source, { layer: 'project', file: projectFile, line: 4 });
  assert.deepEqual(config.csharp.rules.find(rule => rule.symbols.kinds.includes('interface'))?.source, {
    layer: 'default',
    file: options.defaultFile,
    line: 11,
  });
  assert.equal(config.csharp.rules.find(rule => rule.symbols.kinds.includes('class'))?.source.layer, 'user');
  assert.equal(config.typescript.rules.length, 1);
  assert.equal(config.typescript.rules[0].prefix, undefined);
  assert.deepEqual(config.typescript.rules[0].format, ['PascalCase']);
  assert.deepEqual(config.typescript.rules[0].source, { layer: 'user', file: options.userFile, line: 16 });
  assert.deepEqual(config.csharp.excludes, ['default/**', 'shared/**', 'user/**', 'project/**']);
});

test('沒有個人和專案規範時使用內建來源', t => {
  const options = createLayers(t);
  const config = loadConfig(options);
  assert.equal(config.mode, 'general');
  assert.deepEqual(config.layers, {
    default: { file: options.defaultFile, exists: true },
    user: { file: options.userFile, exists: false },
    project: { file: join(options.root, 'docs', 'coding-style.md'), exists: false },
  });
  assert.equal(config.typescript.rules[0].source.layer, 'default');
});

test('非 Git 目錄使用通用規範與相對路徑', t => {
  const options = createLayers(t);
  const config = loadConfig({
    ...options,
    root: null,
    readProject: () => assert.fail('沒有 Git 根目錄時不應讀取專案快照'),
  });
  assert.equal(config.mode, 'general');
  assert.deepEqual(config.layers.project, { file: null, exists: false });
  assert.equal(isExcluded('default/A.ts', 'typescript', config), true);
  assert.equal(isExcluded('src/default/A.ts', 'typescript', config), false);
});

test('快照讀取專案規範且單一語言可重設排除路徑', t => {
  const options = createLayers(t);
  writeFileSync(options.userFile, userContent);
  writeFileSync(join(options.root, 'docs', 'coding-style.md'), '無效的工作目錄內容');
  /** @param {string} path */
  const readProject = path => path === 'docs/coding-style.md' ? fixture('reset') : null;
  const config = loadConfig({ ...options, readProject });

  assert.equal(config.mode, 'project');
  assert.deepEqual(config.csharp.excludes, ['project/**']);
  assert.deepEqual(config.typescript.excludes, ['default/**', 'user/**', 'project/**']);
  assert.equal(isExcluded('default/Main.cs', 'csharp', config), false);
  assert.equal(isExcluded('project/Main.cs', 'csharp', config), true);
  assert.equal(isExcluded('default/Main.ts', 'typescript', config), true);
  assert.equal(isExcluded('src/project/Main.ts', 'typescript', config), false);

  const noStagedFile = loadConfig({ ...options, readProject: () => null });
  assert.equal(noStagedFile.mode, 'general');
  assert.equal(noStagedFile.layers.project.exists, false);
});

test('專案固定完整規範時略過無效的下層設定並保留存在狀態', t => {
  const options = createLayers(t);
  writeFileSync(options.defaultFile, '無效的預設規範');
  writeFileSync(options.userFile, '無效的個人規範');
  const config = loadConfig({ ...options, readProject: () => fixture('standalone').toString('utf8') });

  assert.deepEqual(Object.values(config.layers).map(layer => layer.exists), [true, true, true]);
  assert.equal(config.csharp.rules.length, 1);
  assert.equal(config.csharp.rules[0].source.layer, 'project');
  assert.deepEqual(config.typescript.rules, []);
  assert.deepEqual(config.csharp.excludes, ['standalone/**']);
  assert.equal(isExcluded('src/generated/Thing.g.cs', 'csharp', config), true);
  assert.equal(isExcluded('src/obj/Thing.cs', 'csharp', config), true);
  assert.equal(isExcluded('node_modules/external.ts', 'typescript', config), true);
  assert.equal(isExcluded('src/feature.d.ts', 'typescript', config), true);
  assert.equal(isExcluded('eslint.naming.generated.js', 'typescript', config), true);
});

test('同層正規化後的重複規則回報檔案與後一規則的行號', t => {
  const options = createLayers(t);
  writeFileSync(options.userFile, [
    '---',
    'typescript:',
    '  naming:',
    '    - selector: [variable, parameter]',
    '      format: [PascalCase]',
    '    - selector: [parameter, variable]',
    '      format: [camelCase]',
    '---',
  ].join('\n'));
  assert.throws(() => loadConfig(options), error => {
    assert.ok(error instanceof Error);
    assert.ok(error.message.includes(options.userFile + ':6'));
    assert.match(error.message, /重複/);
    return true;
  });
});

test('個人層固定完整規範時略過失效的內建規範', t => {
  const options = createLayers(t);
  writeFileSync(options.defaultFile, '無效的預設規範');
  writeFileSync(options.userFile, fixture('standalone'));
  const config = loadConfig(options);
  assert.equal(config.csharp.rules[0].source.layer, 'user');
  assert.equal(config.layers.default.exists, true);
  assert.deepEqual(config.typescript.rules, []);
});

test('固定規範忽略未繼承的目錄路徑', t => {
  const options = createLayers(t);
  rmSync(options.defaultFile);
  mkdirSync(options.defaultFile);
  mkdirSync(options.userFile);
  const projectFile = join(options.root, 'docs', 'coding-style.md');
  writeFileSync(projectFile, fixture('standalone'));

  for (const readProject of [undefined, () => fixture('standalone')]) {
    const config = loadConfig({ ...options, readProject });
    assert.equal(config.mode, 'project');
    assert.equal(config.csharp.rules[0].source.layer, 'project');
    assert.deepEqual(config.layers.default, { file: options.defaultFile, exists: false });
    assert.deepEqual(config.layers.user, { file: options.userFile, exists: false });
  }

  rmSync(projectFile);
  assert.throws(() => loadConfig(options), /設定路徑必須指向一般檔案/);
  rmdirSync(options.userFile);
  writeFileSync(options.userFile, fixture('standalone'));
  const config = loadConfig(options);
  assert.equal(config.csharp.rules[0].source.layer, 'user');
  assert.deepEqual(config.layers.default, { file: options.defaultFile, exists: false });
});

test('glob 統一分隔符並支援零層和多層的星號', () => {
  assert.equal(matchesGlob('src\\A.cs', 'src/**/A.cs'), true);
  assert.equal(matchesGlob('src\\a\\b\\A.cs', 'src\\**\\A.cs'), true);
  assert.equal(matchesGlob('src/A.cs', '**/A.cs'), true);
  assert.equal(matchesGlob('A.cs', '**/A.cs'), true);
  assert.equal(matchesGlob('src/obj', 'src/obj/**'), true);
  assert.equal(matchesGlob('src/object/A.cs', 'src/obj/**'), false);
});

test('glob 單星與問號受片段邊界限制，且括號可列出替代項', () => {
  assert.equal(matchesGlob('src/AB.ts', 'src/*?.{ts,tsx}'), true);
  assert.equal(matchesGlob('src/A.tsx', 'src/*?.{ts,tsx}'), true);
  assert.equal(matchesGlob('src/sub/A.ts', 'src/*.ts'), false);
  assert.equal(matchesGlob('src/sub/A.ts', 'src/???.ts'), false);
  assert.equal(matchesGlob('src/A.js', 'src/*?.{ts,tsx}'), false);
  assert.equal(matchesGlob('src/foo[1]+.ts', 'src/foo[1]+.ts'), true);
  assert.equal(matchesGlob('src/foo1.ts', 'src/foo[1]+.ts'), false);
});

test('磁碟上的專案設定路徑不可連結至專案根外', t => {
  const options = createLayers(t);
  const outside = join(options.directory, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'coding-style.md'), fixture('standalone'));
  const linked = join(options.root, 'docs');
  rmdirSync(linked);
  try {
    symlinkSync(outside, linked, 'junction');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EPERM') {
      t.skip('此環境不允許建立目錄連結');
      return;
    }
    throw error;
  }
  assert.throws(() => loadConfig(options), /專案設定路徑.*專案根目錄/);
});

test('glob 大量星號與替代項遇到近似路徑時可完成比對', t => {
  const { directory, root, userFile } = createLayers(t);
  const moduleUrl = new URL('../lib/glob.mjs', import.meta.url);
  const source = [
    'import assert from "node:assert/strict";',
    'import { matchesGlob } from ' + JSON.stringify(moduleUrl.href) + ';',
    'assert.equal(matchesGlob("a".repeat(58), "*{a,aa}".repeat(26) + "b"), false);',
    'assert.equal(matchesGlob("a".repeat(58) + "b", "*{a,aa}".repeat(26) + "b"), true);',
  ].join('\n');
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: directory,
      USERPROFILE: directory,
      CODING_STYLE_USER_FILE: userFile,
      CLAUDE_PLUGIN_DATA: directory,
    },
    shell: false,
    timeout: 4000,
  });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
});
