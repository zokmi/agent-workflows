import { rejectDirectEntry } from '../../agent-roster/lib/cli-entry.mjs';
import { readdirSync } from 'node:fs';
import { git } from './git.mjs';

/** 核對已建立工作樹，列出整合及移除前須處理的阻擋原因。 */
function inspect(phase, base, expected) {
  if (process.argv.length !== 5 || !['start', 'finish'].includes(phase) || !base || !expected) throw new Error();
  const dir = git('rev-parse', '--absolute-git-dir');
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir');
  const ref = git('rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', base);
  if (!/^refs\/(?:heads|remotes)\//.test(ref)) throw new Error();
  const target = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}');
  const head = git('rev-parse', '--verify', 'HEAD');
  const branch = git('branch', '--show-current');
  const blockers = new Set();
  if (dir === common) blockers.add('primary');
  if (!branch || branch !== expected || ref === 'refs/heads/' + branch) blockers.add('branch');
  if (phase === 'start' && target !== head) blockers.add('base');
  if (phase === 'finish' && git('merge-base', '--all', head, target) !== head) blockers.add('unmerged');
  const status = git('status', '--porcelain=v1', '-z', '--ignored', '--untracked-files=all', '--ignore-submodules=none');
  for (const entry of status.split('\0').filter(Boolean)) blockers.add(entry.startsWith('!!') ? 'ignored' : 'dirty');
  if (git('ls-files', '-v', '-z').split('\0').some(row => /^[a-zS] /.test(row))) blockers.add('hiddenIndex');
  for (const name of readdirSync(dir)) {
    if (name === 'locked') blockers.add('locked');
    if (phase !== 'finish') continue;
    if (name.startsWith('agent-workflows-handoff.json')) blockers.add('handoff');
    if (name.startsWith('delivery-review.json')) blockers.add('review');
    if (['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'sequencer', 'BISECT_LOG'].includes(name)) blockers.add('operation');
  }
  return { phase, head, target, blockers: [...blockers] };
}

rejectDirectEntry(import.meta, 'worktree');

/** 由統一 CLI 呼叫，保留工具原有的輸出和結束碼。 */
export function runCommand() {
  try {
    const result = inspect(...process.argv.slice(2));
    console.log(JSON.stringify(result));
    if (result.blockers.length) process.exitCode = 1;
  } catch {
    console.error('無法檢查工作樹，請核對 start 或 finish、整合基準、預期分支與 Git 狀態');
    process.exitCode = 2;
  }
}
