import {spawnSync} from 'node:child_process';
import {existsSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const core=[
  'skills/coding-style/test/markdown.test.mjs',
  'skills/coding-style/test/git-mode.test.mjs',
  'skills/coding-style/test/config-loader.test.mjs',
  'skills/coding-style/test/writers.test.mjs',
  'skills/coding-style/test/checkers.test.mjs',
  'skills/coding-style/test/cli.test.mjs',
  'plugins/coding-style-hooks/test/post-edit.test.mjs',
  'plugins/coding-style-hooks/test/commit-gate.test.mjs',
  'plugins/worktree-env-hooks/test/link-node-modules.test.mjs',
  'plugins/worktree-env-hooks/test/prune-angular-cache.test.mjs',
  'plugins/worktree-env-hooks/test/worktree-remove-guard.test.mjs',
  'plugins/review-gate-hooks/test/review-gate.test.mjs',
  'skills/agent-roster/test/install.test.mjs',
  'skills/agent-roster/test/marker.test.mjs',
  'skills/agent-roster/test/paths.test.mjs',
  'skills/agent-roster/test/templates.test.mjs',
  'skills/agent-roster/test/update-refs.test.mjs',
  'skills/agent-roster/test/workflow-audit.test.mjs',
  'tests/vendor-core.test.mjs',
  'tests/plugin-layout.test.mjs',
  'plugins/review-gate-hooks/test/review-timeout.test.mjs',
  'plugins/review-gate-hooks/test/review-fast-path.test.mjs',
  'tests/temp-directory.test.mjs',
  'tests/test-suite.test.mjs',
];

/** Node 20 相容性清單保留既有項目，其他群組依功能選取。 */
export const groups={
  core,
  hooks:core.filter(file=>file.startsWith('plugins/')),
  review:['delivery-review','delivery-reuse','delivery-equivalence','delivery-target-advance',
    'delivery-verification','review-checks','hook-matrix'].map(name=>'tests/'+name+'.test.mjs'),
  release:['release','lifecycle','plugin-layout','vendor-core','ci-watch','workflow-docs','cli','test-suite']
    .map(name=>'tests/'+name+'.test.mjs'),
};

/** 舊版 Node 20 不認得併發選項。空參數清單交給 Node 自動探索。 */
export function testArgs(files,version=process.versions.node){
  const [major,minor]=version.split('.').map(Number);
  const limited=major>20||(major===20&&minor>=10);
  return ['--test',...(limited?['--test-concurrency=4']:[]),...files];
}

/** 使用獨立參數，找不到任一測試即拒絕，保留測試程序的失敗狀態。 */
export function runSuite(files,run=spawnSync){
  if(files!=='all'&&(!Array.isArray(files)||!files.length||files.some(f=>!existsSync(resolve(root,f)))))return 2;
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
