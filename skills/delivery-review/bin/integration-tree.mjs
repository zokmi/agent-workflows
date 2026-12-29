import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, delimiter } from 'node:path';
import { digest, reject } from './delivery-tree.mjs';

/** 僅接受無衝突、格式完整的單一整合樹。 */
export function integrationResult(text, length) {
  if (text.length !== length || !/^[a-f0-9]+$/.test(text)) reject('integration-unavailable');
  return text;
}

/** 收集整合三方所有路徑，拒絕 gitlink。 */
function treePaths(git, tree) {
  const entries = git(['ls-tree','-r','-z',tree]);
  const paths = [];
  for (const row of new TextDecoder('utf-8',{fatal:true}).decode(entries).split('\0')) {
    if (!row) continue;
    if (!/^(100644|100755|120000) blob /.test(row)) reject('unsupported-entry');
    paths.push(row.slice(row.indexOf('\t')+1));
  }
  return paths;
}

/** 合併模擬只支援預設文字規則，逐樹核對隔離與實際環境的有效屬性。 */
function checkAttributes(git, tree, paths) {
  if (!paths.length) return;
  const attrs = git(['check-attr','--source='+tree,'-z','--stdin','merge','filter'],
    Buffer.from(paths.join('\0')+'\0')).toString().split('\0');
  if (attrs.length !== paths.length*6+1) reject('integration-unavailable');
  for (let i=0; i<attrs.length-1; i+=6) {
    if (!['unspecified','set','text'].includes(attrs[i+2])) reject('unsupported-merge-driver');
    if (!['unspecified','unset'].includes(attrs[i+5])) reject('unsupported-filter');
  }
}

/** 在無工作樹的暫存庫模擬固定的雙親合併，來源倉庫僅提供唯讀物件。 */
export function integrationTree({ run, temp, objects, deliveryTree }, { target, head, mergeBase }) {
  const dir = join(temp,'merge.git');
  const format = head.length === 64 ? 'sha256' : 'sha1';
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(temp,'empty-config'),
    GIT_ATTR_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1',
  });
  const git = (args,input) => execFileSync('git',args,{
    cwd: homedir(), env, input, windowsHide:true, stdio:'pipe', maxBuffer:128*1024*1024,
  });
  try {
    git(['init','--bare','--quiet','--template=','--object-format='+format,dir]);
    env.GIT_DIR = dir;
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = [join(temp,'objects'),objects].join(delimiter);
    if (git(['merge-base','--all',target,head]).toString().trim() !== mergeBase) reject('merge-base-changed');
    const trees = [...new Set([target,mergeBase,deliveryTree])];
    const paths = [...new Set(trees.flatMap(tree => treePaths(git,tree)))];
    for (const tree of trees) {
      checkAttributes(git,tree,paths);
      checkAttributes(run,tree,paths);
    }
    // 合成暫存物件只承載已審樹，不更新任何 ref 或使用真實作者資料。
    const author = 'Review <fixture@example.invalid> 1 +0000';
    const payload = ['tree '+deliveryTree,'parent '+head,'author '+author,'committer '+author,'','review',''].join('\n');
    const source = git(['hash-object','-t','commit','-w','--stdin'],payload).toString().trim();
    const strategyDigest = digest(['ort','explicit-base',format,git(['--version']).toString().trim()]);
    const output = git(['merge-tree','--write-tree','--merge-base='+mergeBase,target,source]);
    return { strategyDigest, integrationTree: integrationResult(output.toString().trim(),head.length) };
  } catch (error) {
    if (error.reason) throw error;
    if (error.status === 1 && error.stdout?.length) reject('integration-conflict');
    reject('integration-unavailable');
  }
}
