import {spawnSync} from 'node:child_process';
import {lstatSync,readdirSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {isAbsolute,join,relative,resolve,sep} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const compatibility=[
  'skills/coding-style/test/markdown.test.mjs',
  'skills/coding-style/test/git-mode.test.mjs',
  'skills/coding-style/test/config-loader.test.mjs',
  'skills/coding-style/test/writers.test.mjs',
  'skills/coding-style/test/checkers.test.mjs',
  'skills/coding-style/test/cli.test.mjs',
  'skills/agent-roster/test/install.test.mjs',
  'skills/agent-roster/test/marker.test.mjs',
  'skills/agent-roster/test/paths.test.mjs',
  'skills/agent-roster/test/templates.test.mjs',
  'skills/agent-roster/test/update-refs.test.mjs',
  'skills/agent-roster/test/workflow-audit.test.mjs',
  'tests/vendor-core.test.mjs',
  'tests/plugin-layout.test.mjs',
  'tests/temp-directory.test.mjs',
  'tests/test-suite.test.mjs',
  'tests/cli.test.mjs',
  'tests/delivery-context.test.mjs',
];

/** 只走訪實體測試目錄，輸出跨平台一致的相對路徑，不追蹤連結。 */
function hookTests(base, directory) {
  const files = [];
  for (const entry of readdirSync(resolve(base, directory), { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = directory + '/' + entry.name;
    if (entry.isDirectory()) files.push(...hookTests(base, path));
    if (entry.isFile() && /\.test\.[cm]?js$/.test(entry.name)) files.push(path);
  }
  return files;
}

/** Hook 獨立探索，Node 20 相容性群組納入相同清單。審查案例依 delivery- 前綴探索。 */
export function discoverGroups(base) {
  for (const name of ['plugins', 'tests']) {
    if (!lstatSync(resolve(base, name), { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('測試目錄必須存在且不可為連結：' + name);
    }
  }
  const hooks = [];
  for (const plugin of readdirSync(resolve(base, 'plugins'), { withFileTypes: true })) {
    if (!plugin.isDirectory() || plugin.name === 'node_modules' || plugin.name.startsWith('.')) continue;
    const directory = 'plugins/' + plugin.name + '/test';
    if (lstatSync(resolve(base, directory), { throwIfNoEntry: false })?.isDirectory()) {
      hooks.push(...hookTests(base, directory));
    }
  }
  hooks.sort();
  const delivery = readdirSync(resolve(base, 'tests'), { withFileTypes: true })
    .filter(entry => entry.isFile() && /^delivery-.*\.test\.[cm]?js$/.test(entry.name))
    .map(entry => 'tests/' + entry.name).sort();
  return {
    core: [...compatibility, ...hooks],
    hooks,
    review: [...delivery, 'tests/review-checks.test.mjs', 'tests/hook-matrix.test.mjs'],
    release: ['release','lifecycle','plugin-layout','vendor-core','ci-watch','workflow-docs','cli','test-suite']
      .map(name => 'tests/' + name + '.test.mjs'),
  };
}

export const groups = discoverGroups(root);

/** 舊版 Node 20 不認得併發選項。空參數清單交給 Node 自動探索。 */
export function testArgs(files,version=process.versions.node,platform=process.platform){
  const [major,minor]=version.split('.').map(Number);
  const limited=major>20||(major===20&&minor>=10);
  // Windows 同時啟動大量 Git 子程序時容易耗盡 Hook 預算，僅限制測試並行數。
  const concurrency = platform === 'win32' ? 2 : 4;
  return ['--test', ...(limited ? ['--test-concurrency=' + concurrency] : []), ...files];
}

/** 手列及探索到的檔案一律檢查祖先，避免執行根目錄外或連結指向的程式。 */
function isSuiteFile(file) {
  if (typeof file !== 'string' || file.startsWith('-')) return false;
  const path = relative(root, resolve(root, file));
  if (!path || isAbsolute(path) || path.split(sep)[0] === '..') return false;
  let dir = root;
  const parts = path.split(sep);
  const name = parts.pop();
  for (const part of parts) {
    dir = join(dir, part);
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false;
  }
  return lstatSync(join(dir, name), { throwIfNoEntry: false })?.isFile() === true;
}

/** 使用獨立參數，找不到任一測試即拒絕，保留測試程序的失敗狀態。 */
export function runSuite(files,run=spawnSync){
  if(files!=='all'&&(!Array.isArray(files)||!files.length||!files.every(isSuiteFile)))return 2;
  const result=run(process.execPath,testArgs(files==='all'?[]:files),{cwd:root,stdio:'inherit',windowsHide:true});
  return result.status??1;
}

if(process.argv[1]&&realpathSync.native(process.argv[1])===realpathSync.native(fileURLToPath(import.meta.url))){
  const name=process.argv[2];
  if(process.argv.length!==3||(name!=='all'&&!Object.hasOwn(groups,name))){
    console.error('請指定 all、core、hooks、review 或 release');
    process.exitCode=2;
  }else process.exitCode=runSuite(name==='all'?name:groups[name]);
}
