// @ts-check
import { createTempDirectory } from './helpers/temp-directory.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const skillRoot = fileURLToPath(new URL('../skills/generating-third-party-package-report/', import.meta.url));
const cli = fileURLToPath(new URL('../bin/agent-workflows.mjs', import.meta.url));
const script = join(skillRoot, 'scripts', 'collect_packages.py');

/**
 * 找出可執行的 Python 3 指令；都找不到時回傳 undefined，讓煙霧測試略過。
 * @returns {string | undefined}
 */
function findPython() {
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    for (const name of ['python3','python']) {
      const cmd = join(dir, name + (process.platform === 'win32' ? '.exe' : ''));
      const r = spawnSync(cmd, ['-I', '-c', 'import sys; sys.exit(0 if sys.version_info[0] == 3 else 1)']);
      if (r.status === 0) return cmd;
    }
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
  assert.match(text, /agent-workflows collect-packages/);
  assert.deepEqual(listFiles(skillRoot).filter((f) => f.endsWith('.html')), []);
});

test('直接執行 Python 入口只提示 CLI', t => {
  const python = findPython();
  if (!python) return t.skip('未安裝 Python 3');
  const result = spawnSync(python, ['-I', script], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /agent-workflows collect-packages/);
});

test('collect_packages.py 收集 npm 與 .NET 直接參考及使用證據', (t) => {
  const python = findPython();
  if (!python) {
    t.skip('找不到 Python 3');
    return;
  }
  const root = createTempDirectory(t, 'tpr-');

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

  const r = spawnSync(process.execPath, [cli, 'collect-packages', join(web, 'package.json'), join(api, 'Api.csproj')], {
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
  const r = spawnSync(process.execPath, [cli, 'collect-packages'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /agent-workflows collect-packages <[^>]+> \[<[^>]+> \.\.\.\]/);
  assert.match(r.stderr, /用法/, '中文說明不因主控台編碼變成亂碼');
});

const fixtureDll = fileURLToPath(new URL('./fixtures/third-party-package-report/Acme.Widgets.dll', import.meta.url));

/**
 * @typedef {{ ecosystem: string, name: string, category?: string, versions: Record<string, string[]>,
 *   projects: string[], resolvedVersions?: Record<string, string>, metaUnresolved?: boolean, namespaces?: string[],
 *   diExtensions?: boolean, alsoInDevDependencies?: boolean, devSpec?: string, versionConflict?: boolean,
 *   meta?: { license?: string, licenseUrl?: string },
 *   usage?: { status: string, via: string[], byProject: Record<string, number>, samples: string[], hint?: string } }} CollectedPackage
 */

/**
 * 執行收集腳本並解析輸出；stdout 不是 JSON 時 out 為 undefined。
 * @param {string[]} args 腳本參數
 * @param {NodeJS.ProcessEnv} [env] 額外環境變數
 */
function runCollect(args, env = {}) {
  const r = spawnSync(process.execPath, [cli, 'collect-packages', ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  /** @type {{ packages: CollectedPackage[], skipped?: { path: string, reason: string }[], warnings?: { path: string, reason: string }[] } | undefined} */
  let out;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    out = undefined;
  }
  /** @type {Record<string, CollectedPackage>} */
  const byName = Object.fromEntries((out?.packages ?? []).map((p) => [p.name, p]));
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out, byName };
}

/**
 * 建立假的 NuGet 全域快取套件目錄（nuspec 加上選用的組件）。
 * @param {string} cache 快取根目錄
 * @param {string} id 套件 ID
 * @param {string} version 版本
 * @param {{ license?: string, licenseFile?: string, dll?: string }} [opts] 授權與組件
 */
function putNuget(cache, id, version, opts = {}) {
  const dir = `${id.toLowerCase()}/${version}`;
  const license = opts.licenseFile
    ? `<license type="file">${opts.licenseFile}</license>`
    : `<license type="expression">${opts.license ?? 'MIT'}</license>`;
  put(cache, `${dir}/${id.toLowerCase()}.nuspec`,
    `<?xml version="1.0"?><package><metadata><id>${id}</id><version>${version}</version>${license}</metadata></package>`);
  if (opts.dll) {
    mkdirSync(join(cache, dir, 'lib', 'netstandard2.0'), { recursive: true });
    writeFileSync(join(cache, dir, 'lib', 'netstandard2.0', `${id}.dll`), readFileSync(opts.dll));
  }
}

test('collect_packages.py 解析 .sln、ProjectReference、集中版本、PrivateAssets 與組件命名空間', (t) => {
  const python = findPython();
  if (!python) {
    t.skip('找不到 Python 3');
    return;
  }
  const root = createTempDirectory(t, 'tpr-');
  const cache = join(root, 'nuget');
  putNuget(cache, 'Acme.Widgets', '1.0.0', { licenseFile: 'LICENSE.txt', dll: fixtureDll });
  putNuget(cache, 'Acme.Analyzers', '2.0.0');

  const repo = join(root, 'repo');
  put(repo, 'Directory.Packages.props', [
    '<Project><ItemGroup>',
    '  <PackageVersion Include="Acme.Widgets" Version="1.0.0" />',
    '  <PackageVersion Include="Acme.Analyzers" Version="2.0.0" />',
    '</ItemGroup></Project>',
  ].join('\n'));
  put(repo, 'App.sln', [
    'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Api", "Api\\Api.csproj", "{11111111-1111-1111-1111-111111111111}"',
    'EndProject',
  ].join('\n'));
  put(repo, 'Api/Api.csproj', [
    '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup>',
    '  <ProjectReference Include="..\\Core\\Core.csproj" />',
    '  <PackageReference Include="Acme.Analyzers" PrivateAssets="all" />',
    '</ItemGroup></Project>',
  ].join('\n'));
  put(repo, 'Core/Core.csproj', [
    '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup>',
    '  <PackageReference Include="Acme.Widgets" />',
    '</ItemGroup></Project>',
  ].join('\n'));
  put(repo, 'Core/Gauges.cs', 'using Acme.Widgets.Charts;\nnamespace Core { class G { } }\n');

  const { status, stderr, out, byName } = runCollect([join(repo, 'App.sln')], { NUGET_PACKAGES: cache });
  assert.equal(status, 0, stderr);
  assert.deepEqual([...(out?.packages ?? [])].map((p) => p.name).sort(), ['Acme.Analyzers', 'Acme.Widgets']);
  const upper = runCollect([join(repo, 'Api', 'Api.csproj').replace(/\.csproj$/, '.CSPROJ')], { NUGET_PACKAGES: cache });
  if (statSync(join(repo, 'Api', 'Api.CSPROJ'), { throwIfNoEntry: false })) {
    assert.equal(upper.status, 0, '大寫副檔名仍視為專案檔（不分大小寫的檔案系統）');
  }

  const widgets = byName['Acme.Widgets'];
  assert.deepEqual(widgets.versions, { '1.0.0': ['Core'] }, '版本取自 Directory.Packages.props');
  assert.deepEqual(widgets.namespaces, ['Acme.Widgets'], 'internal 命名空間與框架共用根不列入');
  assert.equal(widgets.diExtensions, true);
  assert.match(widgets.meta?.license ?? '', /^file:.*LICENSE\.txt$/);
  assert.equal(widgets.usage?.status, 'found');
  assert.deepEqual(widgets.usage?.byProject, { Core: 1 });
  assert.deepEqual(widgets.usage?.via, ['source']);

  const analyzers = byName['Acme.Analyzers'];
  assert.equal(analyzers.category, 'build');
  assert.deepEqual(analyzers.versions, { '2.0.0': ['Api'] });
});

test('collect_packages.py 的 .NET 設定檔證據只採執行期設定，不採套件與工具清單', (t) => {
  const python = findPython();
  if (!python) {
    t.skip('找不到 Python 3');
    return;
  }
  const root = createTempDirectory(t, 'tpr-');
  const api = join(root, 'api');
  const refs = ['Serilog', 'NLog', 'Serilog.Sinks.File', 'Legacy.Pkg', 'Feed.Pkg', 'Launch.Pkg', 'Libman.Pkg', 'Deps.Pkg', 'CfgRuntime.Pkg', 'CfgEnv.Pkg'];
  put(api, 'Api.csproj', [
    '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup>',
    ...refs.map((n) => `  <PackageReference Include="${n}" Version="1.0.0" />`),
    '</ItemGroup></Project>',
  ].join('\n'));
  put(api, 'appsettings.Production.json', JSON.stringify({ Serilog: { MinimumLevel: 'Information' } }));
  put(api, 'Web.Config', '<configuration><nlog xmlns="NLog" /></configuration>');
  put(api, 'serilog.json', JSON.stringify({ Serilog: { Using: ['Serilog.Sinks.File'] } }));
  put(api, 'packages.config', '<packages><package id="Legacy.Pkg" version="1.0.0" /></packages>');
  put(api, 'NuGet.Config', '<configuration><packageSources><add key="Feed.Pkg" value="x" /></packageSources></configuration>');
  put(api, 'Properties/launchSettings.json', JSON.stringify({ profiles: { 'Launch.Pkg': {} } }));
  put(api, 'libman.json', JSON.stringify({ libraries: [{ library: 'Libman.Pkg' }] }));
  put(api, 'tools/Api.deps.json', JSON.stringify({ libraries: { 'Deps.Pkg/1.0.0': {} } }));
  put(api, 'Api.runtimeconfig.json', JSON.stringify({ runtimeOptions: { note: 'CfgRuntime.Pkg' } }));
  put(api, 'Api.runtimeconfig.prod.json', JSON.stringify({ runtimeOptions: { note: 'CfgEnv.Pkg' } }));

  const { status, stderr, byName } = runCollect([join(api, 'Api.csproj')], { NUGET_PACKAGES: join(root, 'nuget') });
  assert.equal(status, 0, stderr);
  assert.equal(byName['Serilog'].usage?.status, 'found');
  assert.deepEqual(byName['Serilog'].usage?.via, ['config']);
  assert.equal(byName['NLog'].usage?.status, 'found');
  assert.equal(byName['Serilog.Sinks.File'].usage?.status, 'found', '自訂 JSON 設定檔仍算證據');
  for (const name of ['Legacy.Pkg', 'Feed.Pkg', 'Launch.Pkg', 'Libman.Pkg', 'Deps.Pkg', 'CfgRuntime.Pkg', 'CfgEnv.Pkg']) {
    assert.equal(byName[name].usage?.status, 'not-found', name);
  }
});

test('collect_packages.py 解析浮動與範圍版本，快取缺版本時標記未解析', (t) => {
  const python = findPython();
  if (!python) {
    t.skip('找不到 Python 3');
    return;
  }
  const root = createTempDirectory(t, 'tpr-');
  const cache = join(root, 'nuget');
  putNuget(cache, 'Polly', '8.1.0', { license: 'BSD-3-Clause' });
  putNuget(cache, 'Polly', '8.10.2', { license: 'BSD-3-Clause' });
  putNuget(cache, 'Polly', '9.0.0', { license: 'Apache-2.0' });
  putNuget(cache, 'Polly', '8.11.0-beta.2', { license: 'Apache-2.0' });
  putNuget(cache, 'Pre.Pkg', '2.0.0-beta.2');
  putNuget(cache, 'Pre.Pkg', '2.0.0-Beta.10', { license: 'ISC' });
  putNuget(cache, 'Min.Pkg', '1.0.0', { license: 'MIT' });
  putNuget(cache, 'Min.Pkg', '1.2.0', { license: 'Apache-2.0' });
  putNuget(cache, 'Min.Missing', '1.0.3');
  putNuget(cache, 'Four.Part', '2.1.0', { license: 'MIT' });
  putNuget(cache, 'Star.Range', '1.5.0');
  putNuget(cache, 'Range.Pkg', '1.2.0', { license: 'MIT' });
  putNuget(cache, 'Range.Pkg', '1.5.0', { license: 'Apache-2.0' });
  putNuget(cache, 'Range.Pkg', '2.0.0', { license: 'GPL-3.0-only' });
  mkdirSync(join(cache, 'range.pkg', '.locks'), { recursive: true });
  mkdirSync(join(cache, 'range.pkg', 'tmp'), { recursive: true });
  putNuget(cache, 'Bad.Range', '1.0.0');
  putNuget(cache, 'Bad.Low', '1.1.0');
  putNuget(cache, 'Bad.Count', '1.1.0');
  putNuget(cache, 'Unbounded.Range', '1.0.0');
  putNuget(cache, 'Broken.Nuspec', '1.0.0', { dll: fixtureDll });
  put(cache, 'broken.nuspec/1.0.0/broken.nuspec.nuspec', '<package><broken');
  putNuget(cache, 'Gone.Pkg', '0.9.0');
  putNuget(cache, 'Prop.Pkg', '1.0.0');
  putNuget(cache, 'Prop.Pkg', '3.0.0');
  putNuget(cache, 'Beta.Only', '1.0.1-beta');
  putNuget(cache, 'Blank.Pkg', '1.0.0');

  const api = join(root, 'api');
  put(root, 'worker/Worker.csproj', '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Polly" Version="9.*" /></ItemGroup></Project>');
  put(api, 'Api.csproj', [
    '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup>',
    '  <PackageReference Include="Polly" Version="8.*" />',
    '  <PackageReference Include="Range.Pkg" Version="(,2.0)" />',
    '  <PackageReference Include="Bad.Range" Version="(1.0)" />',
    '  <PackageReference Include="Bad.Low" Version="[abc,2.0)" />',
    '  <PackageReference Include="Bad.Count" Version="[1.0,2.0,3.0)" />',
    '  <PackageReference Include="Unbounded.Range" Version="(,)" />',
    '  <PackageReference Include="Broken.Nuspec" Version="1.0.0" />',
    '  <PackageReference Include="Pre.Pkg" Version="2.0.0-beta.*" />',
    '  <PackageReference Include="Min.Pkg" Version="1.0" />',
    '  <PackageReference Include="Min.Missing" Version="1.0" />',
    '  <PackageReference Include="Four.Part" Version="2.1.0.0+build.7" />',
    '  <PackageReference Include="Star.Range" Version="[1.*,2.0)" />',
    '  <PackageReference Include="Gone.Pkg" Version="1.0.0" />',
    '  <PackageReference Include="Blank.Pkg" />',
    '  <PackageReference Include="Prop.Pkg" Version="$(PropVer)" />',
    '  <PackageReference Include="Beta.Only" Version="1.0.0" />',
    // ProjectReference 放最後：授權與命名空間取自第一個解析到的版本（Api 的 8.*）
    '  <ProjectReference Include="..\\worker\\Worker.csproj" />',
    '</ItemGroup></Project>',
  ].join('\n'));

  const { status, stderr, out, byName } = runCollect([join(api, 'Api.csproj')], { NUGET_PACKAGES: cache });
  assert.equal(status, 0, stderr);
  assert.deepEqual(byName['Polly'].resolvedVersions, { '8.*': '8.10.2', '9.*': '9.0.0' },
    '浮動取快取中最高的正式版，排除預覽版；不同專案的寫法各自記錄');
  assert.deepEqual(byName['Pre.Pkg'].resolvedVersions, { '2.0.0-beta.*': '2.0.0-Beta.10' }, '預覽標籤數字段依數值比較且不分大小寫');
  assert.deepEqual(byName['Min.Pkg'].resolvedVersions, { '1.0': '1.0.0' }, '一般寫法正規化成三段後精確比對');
  assert.equal(byName['Min.Pkg'].meta?.license, 'MIT');
  assert.deepEqual(byName['Four.Part'].resolvedVersions, { '2.1.0.0+build.7': '2.1.0' }, '去掉 build 中繼資料與第四段 .0');
  assert.equal(byName['Polly'].meta?.license, 'BSD-3-Clause');
  assert.deepEqual(byName['Range.Pkg'].resolvedVersions, { '(,2.0)': '1.2.0' }, '開放下界區間忽略非版本資料夾並取最低符合版');
  assert.equal(byName['Range.Pkg'].meta?.license, 'MIT');
  assert.deepEqual(byName['Broken.Nuspec'].namespaces, ['Acme.Widgets'], 'nuspec 損毀時仍繼續解析組件');
  assert.equal((out?.warnings ?? []).some((w) => w.path.endsWith('broken.nuspec.nuspec')), true, 'nuspec 損毀應記入 warnings');
  // MSBuild 屬性不猜版本；一般寫法不會選到預覽版；圓括號單一版本或無界寫法不算有效區間
  for (const name of ['Gone.Pkg', 'Blank.Pkg', 'Prop.Pkg', 'Beta.Only', 'Min.Missing', 'Star.Range', 'Bad.Range', 'Unbounded.Range']) {
    assert.equal(byName[name].metaUnresolved, true, name);
    assert.deepEqual(byName[name].meta, {}, name);
    assert.match(byName[name].usage?.hint ?? '', /快取/, name);
  }
  assert.equal(byName['Polly'].metaUnresolved, undefined);
  assert.equal(byName['Bad.Low'].metaUnresolved, true);
  assert.equal(byName['Bad.Count'].metaUnresolved, true);
  assert.equal(byName['Min.Missing'].resolvedVersions, undefined, '不借用快取中其他版本');
});

test('collect_packages.py 掃描 Angular workspace 的各專案並傳遞 peer、型別與 CLI 使用', (t) => {
  const python = findPython();
  if (!python) {
    t.skip('找不到 Python 3');
    return;
  }
  const root = createTempDirectory(t, 'tpr-');
  const web = join(root, 'web');
  /** @type {Record<string, object>} */
  const installed = {
    lodash: { version: '4.17.21', license: 'MIT' },
    '@types/lodash': { version: '4.17.0', license: 'MIT' },
    dayjs: { version: '1.11.0', license: 'MIT' },
    'ngx-thing': { version: '3.0.0', license: 'MIT', peerDependencies: { 'chart.js': '^4' } },
    'chart.js': { version: '4.4.0', license: 'MIT' },
    bootstrap: { version: '5.3.0', license: 'MIT' },
    eslint: { version: '9.0.0', license: 'MIT', bin: { eslint: 'bin/eslint.js' } },
    typescript: { version: '5.5.0', license: 'Apache-2.0' },
    '@angular-devkit/build-angular': { version: '18.0.0', license: 'MIT' },
    'left-over': { version: '1.0.0', license: 'MIT' },
    '@types/jasmine': { version: '5.1.0', license: 'MIT' },
  };
  for (const [name, pkg] of Object.entries(installed)) {
    put(web, `node_modules/${name}/package.json`, JSON.stringify({ name, ...pkg }));
  }
  put(web, 'package.json', JSON.stringify({
    name: 'web',
    scripts: { lint: 'eslint .' },
    dependencies: { lodash: '^4', dayjs: '^1', 'ngx-thing': '^3', 'chart.js': '^4', bootstrap: '^5', 'left-over': '^1' },
    devDependencies: {
      lodash: '^4', '@types/lodash': '^4', '@types/jasmine': '^5', dayjs: '^2', eslint: '^9', typescript: '~5.5', '@angular-devkit/build-angular': '^18',
    },
  }));
  // Windows 編輯器常加 BOM，仍須解析
  put(web, 'angular.json', '\uFEFF' + JSON.stringify({
    projects: {
      app: {
        root: '', sourceRoot: 'src',
        architect: { build: { builder: '@angular-devkit/build-angular:browser',
          options: { styles: ['node_modules/bootstrap/dist/css/bootstrap.min.css'] } } },
      },
      shared: { root: 'projects/shared', sourceRoot: 'projects/shared/src' },
      outside: { root: '../outside-lib', sourceRoot: '../outside-lib/src' },
    },
  }));
  put(web, 'src/main.ts', "import { Thing } from 'ngx-thing';\nimport dayjs from 'dayjs';\n");
  put(web, 'projects/shared/src/lib/util.ts', "import { chunk } from 'lodash';\n");
  put(web, 'projects/shared/tsconfig.lib.json', JSON.stringify({ compilerOptions: { types: ['jasmine'] } }));
  put(root, 'outside-lib/src/index.ts', "import 'left-over';\n");

  // 同一入口重複給只處理一次
  const { status, stderr, byName } = runCollect([join(web, 'package.json'), web]);
  assert.equal(status, 0, stderr);
  assert.equal(byName['lodash'].usage?.status, 'found', 'projects/shared 內的 import 要算');
  assert.deepEqual(byName['lodash'].usage?.samples, [join('projects', 'shared', 'src', 'lib', 'util.ts')]);
  assert.equal(byName['lodash'].alsoInDevDependencies, true);
  assert.equal(byName['lodash'].devSpec, '^4');
  assert.equal(byName['lodash'].versionConflict, false, '兩區寫法相同時不標版本衝突');
  assert.deepEqual(byName['@types/lodash'].usage?.via, ['types-of-used-package']);
  assert.deepEqual(byName['@types/jasmine'].usage?.via, ['tsconfig types'], '子專案 tsconfig*.json 的 types 要納入');
  assert.deepEqual(byName['chart.js'].usage?.via, ['peer of ngx-thing']);
  assert.deepEqual(byName['bootstrap'].usage?.via, ['angular.json styles/scripts/assets']);
  assert.deepEqual(byName['@angular-devkit/build-angular'].usage?.via, ['angular.json builder']);
  assert.deepEqual(byName['eslint'].usage?.via, ['npm scripts']);
  assert.deepEqual(byName['typescript'].usage?.via, ['implicit（Angular 工具鏈）']);
  assert.equal(byName['left-over'].usage?.status, 'not-found', 'package.json 目錄外的程式不算');

  const dayjs = byName['dayjs'];
  assert.equal(dayjs.category, 'runtime', '同時列在 dependencies 與 devDependencies 時以執行期為準');
  assert.deepEqual(dayjs.versions, { '1.11.0': ['web'] }, '版本與專案不重複計數');
  assert.equal(dayjs.alsoInDevDependencies, true);
  assert.equal(dayjs.devSpec, '^2', '保留 devDependencies 寫法以便發現衝突');
  assert.equal(dayjs.versionConflict, true, '兩區寫法不同時標示版本衝突');
});

test('collect_packages.py 遇到不存在或格式錯誤的入口時略過並以 1 結束', (t) => {
  const python = findPython();
  if (!python) {
    t.skip('找不到 Python 3');
    return;
  }
  const root = createTempDirectory(t, 'tpr-');
  put(root, 'ok/package.json', JSON.stringify({ name: 'ok', dependencies: { lodash: '^4' } }));
  put(root, 'bad/package.json', '{ not json');
  put(root, 'api/Api.csproj', [
    '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup>',
    '  <ProjectReference Include="..\\broken\\Broken.csproj" />',
    '  <PackageReference Include="Serilog" Version="3.1.1" />',
    '</ItemGroup></Project>',
  ].join('\n'));
  put(root, 'broken/Broken.csproj', '<Project><ItemGroup>');
  put(root, 'arr/package.json', '[1, 2]');
  put(root, 'App.sln', 'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Old", "Old\\Old.csproj", "{22222222-2222-2222-2222-222222222222}"\nEndProject\n');
  mkdirSync(join(root, 'empty'));
  put(root, 'ngarr/package.json', JSON.stringify({ name: 'ngarr', devDependencies: { typescript: '~5.5' } }));
  put(root, 'ngarr/angular.json', '[]');
  put(root, 'ngbadproj/package.json', JSON.stringify({ name: 'ngbadproj', devDependencies: { lodash: '^4' } }));
  put(root, 'ngbadproj/angular.json', JSON.stringify({ projects: [] }));
  put(root, 'App.slnx', '<Solution />');
  put(root, 'NoProj.sln', 'Microsoft Visual Studio Solution File, Format Version 12.00\n');
  put(root, 'cond/Cond.csproj', [
    '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup>',
    '  <ProjectReference Include="$(SolutionDir)Lib\\Lib.csproj" />',
    '  <ProjectReference Include="..\\opt\\Optional.csproj" Condition="false" />',
    '  <ProjectReference Include="..\\opt\\Optional.csproj" Condition="\'$(Configuration)\'==\'Release\'" />',
    '  <ProjectReference Update="..\\api\\Api.csproj" PrivateAssets="all" />',
    '  <PackageReference Include="Humanizer" Version="2.14.1" />',
    '</ItemGroup></Project>',
  ].join('\n'));
  put(root, 'upper/Package.json', JSON.stringify({ name: 'upper', dependencies: { rxjs: '^7' } }));
  put(root, 'ok/node_modules/lodash/package.json', '{ broken');
  put(root, 'cpm/Directory.Packages.props', '<Project>');
  for (const n of ['A', 'B']) {
    put(root, `cpm/${n}/${n}.csproj`, '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Dapper" /></ItemGroup></Project>');
  }
  const missing = join(root, 'missing');

  const { status, stderr, out, byName } = runCollect([
    join(root, 'ok', 'package.json'), join(root, 'bad', 'package.json'), missing, join(root, 'api', 'Api.csproj'),
    join(root, 'arr', 'package.json'), join(root, 'App.sln'), join(root, 'empty'),
    join(root, 'cpm', 'A', 'A.csproj'), join(root, 'cpm', 'B', 'B.csproj'), join(root, 'ngarr', 'package.json'),
    join(root, 'ngbadproj', 'package.json'), join(root, 'App.slnx'), join(root, 'NoProj.sln'),
    join(root, 'cond', 'Cond.csproj'), join(root, 'upper'),
  ], { NUGET_PACKAGES: join(root, 'nuget') });
  assert.equal(status, 1);
  assert.ok(out, '仍輸出完整 JSON');
  assert.ok(byName['lodash'] && byName['Serilog'], '有效入口照常收集');
  // 參考專案路徑經 resolve() 正規化，Windows 上磁碟路徑大小寫可能不同，只比對尾段
  const skipped = (out?.skipped ?? []).map((s) => s.path.split(/[\\/]/).slice(-2).join('/')).sort();
  const tmpName = missing.split(/[\\/]/).at(-2);
  assert.deepEqual(skipped, [
    'bad/package.json', 'broken/Broken.csproj', `${tmpName}/missing`, 'arr/package.json', 'Old/Old.csproj', `${tmpName}/empty`,
    'cpm/Directory.Packages.props', 'ngarr/angular.json', `${tmpName}/App.slnx`, `${tmpName}/NoProj.sln`,
  ].sort());
  assert.equal(byName['typescript'].usage?.status, 'not-found', 'angular.json 不是物件時不推定 Angular 工具鏈');
  assert.deepEqual((out?.warnings ?? []).map((w) => w.path.split(/[\\/]/).slice(-3).join('/')).sort(),
    [`${tmpName}/cond/Cond.csproj`, `${tmpName}/cond/Cond.csproj`, 'node_modules/lodash/package.json'].sort(),
    'node_modules 內單一套件損毀、屬性／條件路徑 ProjectReference 只列警告且同原因去重');
  assert.ok(byName['Humanizer'], '屬性路徑參考不影響本專案收集');
  assert.ok(byName['rxjs'], '目錄內 Package.json 不分大小寫');
  assert.doesNotMatch(stderr, /Traceback/);
  assert.match(stderr, /略過/);
});

test('npm 欄位型別錯誤時保留其他入口，安裝檔錯誤只警告', (t) => {
  const python = findPython();
  if (!python) return t.skip('找不到 Python 3');
  const root = createTempDirectory(t, 'tpr-');
  put(root, 'bad/package.json', '{"dependencies":{"oops":{}}}');
  put(root, 'list/package.json', '{"devDependencies":[]}');
  put(root, 'ok/package.json', '{"dependencies":{"a":"1","b":"2"}}');
  put(root, 'ok/node_modules/a/package.json', '{"version":{}}');
  put(root, 'ok/node_modules/b/package.json', '{"peerDependencies":42}');
  const { status, out, byName } = runCollect(['bad', 'list', 'ok'].map(dir => join(root, dir)));
  assert.equal(status, 1);
  assert.equal(out.skipped.length, 2);
  assert.equal(out.warnings.length, 2);
  assert.ok(byName.a && byName.b && !byName.oops);
});

test('條件式 ProjectReference 即使檔案存在也僅警告，包含 ItemGroup 的條件', (t) => {
  const python = findPython();
  if (!python) return t.skip('找不到 Python 3');
  const root = createTempDirectory(t, 'tpr-');
  put(root, 'App.csproj', '<Project><ItemGroup><ProjectReference Include="A.csproj" Condition="false"/></ItemGroup><ItemGroup Condition="false"><ProjectReference Include="B.csproj"/></ItemGroup></Project>');
  put(root, 'A.csproj', '<Project/>');
  put(root, 'B.csproj', '<Project/>');
  const { status, out } = runCollect([join(root, 'App.csproj')]);
  assert.equal(status, 0);
  assert.deepEqual(out.projectsScanned, ['App']);
  assert.equal(out.warnings.length, 2);
});
