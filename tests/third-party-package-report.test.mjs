// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const skillRoot = fileURLToPath(new URL('../skills/generating-third-party-package-report/', import.meta.url));
const script = join(skillRoot, 'scripts', 'collect_packages.py');

/**
 * 找出可執行的 Python 3 指令；都找不到時回傳 undefined，讓煙霧測試略過。
 * @returns {string | undefined}
 */
function findPython() {
  for (const cmd of ['python3', 'python']) {
    const r = spawnSync(cmd, ['-c', 'import sys; sys.exit(0 if sys.version_info[0] == 3 else 1)']);
    if (r.status === 0) return cmd;
  }
  return undefined;
}

/**
 * 以相對路徑寫入測試夾具檔案，自動建立上層目錄。
 * @param {string} root 夾具根目錄
 * @param {string} rel 相對路徑
 * @param {string} content 檔案內容
 */
function put(root, rel, content) {
  const path = join(root, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
}

/**
 * 遞迴列出目錄下所有檔案的相對路徑。
 * @param {string} dir 目錄
 * @param {string} [prefix] 相對路徑前綴
 * @returns {string[]}
 */
function listFiles(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]);
}

test('第三方套件技能附帶腳本與樣板，且路徑相對於技能根目錄', () => {
  for (const rel of ['SKILL.md', 'assets/report-template.md', 'scripts/collect_packages.py']) {
    assert.ok(statSync(join(skillRoot, rel)).isFile(), rel);
  }
  const text = readFileSync(join(skillRoot, 'SKILL.md'), 'utf8');
  assert.match(text, /^---\nname: generating-third-party-package-report\n/);
  assert.doesNotMatch(text, /~\/\.claude\/|~\/\.agents\//);
  assert.match(text, /UNAVAILABLE/);
  assert.match(text, /python -I "<skill根目錄>\/scripts\/collect_packages\.py"/);
  assert.deepEqual(listFiles(skillRoot).filter((f) => f.endsWith('.html')), []);
});

test('collect_packages.py 收集 npm 與 .NET 直接參考及使用證據', (t) => {
  const python = findPython();
  if (!python) {
    t.skip('找不到 Python 3');
    return;
  }
  const root = mkdtempSync(join(tmpdir(), 'tpr-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const web = join(root, 'web');
  put(web, 'package.json', JSON.stringify({
    name: 'web',
    dependencies: { 'used-lib': '^1.0.0', 'unused-lib': '^2.0.0' },
  }));
  put(web, 'node_modules/used-lib/package.json', JSON.stringify({ name: 'used-lib', version: '1.2.3', license: 'MIT' }));
  put(web, 'node_modules/unused-lib/package.json', JSON.stringify({ name: 'unused-lib', version: '2.0.0', license: 'GPL-3.0' }));
  put(web, 'src/main.ts', "import { x } from 'used-lib';\nconsole.log(x);\n");

  const api = join(root, 'api');
  put(api, 'Api.csproj', [
    '<Project Sdk="Microsoft.NET.Sdk.Web">',
    '  <ItemGroup>',
    '    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />',
    '    <PackageReference Include="Serilog" Version="3.1.1" />',
    '    <PackageReference Include="Microsoft.Extensions.Http" Version="8.0.0" />',
    '  </ItemGroup>',
    '</Project>',
  ].join('\n'));
  // 沒有 DLL 可解析命名空間時，以設定檔提到套件名稱作為使用證據
  put(api, 'appsettings.json', JSON.stringify({ Logging: { Provider: 'Newtonsoft.Json' } }));
  // 假的 NuGet 快取：授權以 expression 宣告
  const nuget = join(root, 'nuget');
  put(nuget, 'newtonsoft.json/13.0.3/newtonsoft.json.nuspec', [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<package xmlns="http://schemas.microsoft.com/packaging/2013/05/nuspec.xsd"><metadata>',
    '  <id>Newtonsoft.Json</id><version>13.0.3</version>',
    '  <license type="expression">MIT</license>',
    '  <licenseUrl>https://aka.ms/deprecateLicenseUrl</licenseUrl>',
    '</metadata></package>',
  ].join('\n'));

  const r = spawnSync(python, ['-I', script, join(web, 'package.json'), join(api, 'Api.csproj')], {
    encoding: 'utf8',
    env: { ...process.env, NUGET_PACKAGES: nuget },
  });
  assert.equal(r.status, 0, r.stderr);
  /** @type {{ packages: { ecosystem: string, name: string, versions: Record<string, string[]>, meta?: { license?: string, licenseUrl?: string }, usage?: { status: string } }[] }} */
  const out = JSON.parse(r.stdout);
  const byName = Object.fromEntries(out.packages.map((p) => [p.name, p]));

  assert.equal(byName['used-lib'].meta?.license, 'MIT');
  assert.deepEqual(Object.keys(byName['used-lib'].versions), ['1.2.3']);
  assert.equal(byName['used-lib'].usage?.status, 'found');
  assert.equal(byName['unused-lib'].usage?.status, 'not-found');

  assert.equal(byName['Newtonsoft.Json'].ecosystem, 'nuget');
  assert.equal(byName['Newtonsoft.Json'].meta?.license, 'MIT');
  assert.equal(byName['Newtonsoft.Json'].meta?.licenseUrl, undefined, '忽略 deprecateLicenseUrl');
  assert.equal(byName['Newtonsoft.Json'].usage?.status, 'found');
  assert.equal(byName['Serilog'].usage?.status, 'not-found', '快取沒有套件時不憑名稱猜測');
  assert.deepEqual(byName['Serilog'].meta, {});
  assert.equal(byName['Microsoft.Extensions.Http'], undefined, '預設排除平台原廠套件');
});

test('collect_packages.py 沒有入口時顯示用法並以 2 結束', (t) => {
  const python = findPython();
  if (!python) {
    t.skip('找不到 Python 3');
    return;
  }
  const r = spawnSync(python, ['-I', script], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /collect_packages\.py <[^>]+> \[/);
});
