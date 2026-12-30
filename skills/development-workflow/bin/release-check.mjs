import { rejectDirectEntry } from '../../agent-roster/lib/cli-entry.mjs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { readFileSync } from 'node:fs';
import { git } from './git.mjs';
import { automaticJobs, verifyJobs } from './ci-jobs.mjs';
import { manifests } from './release-manifests.mjs';

const next = { develop: 'merge-develop', main: 'merge-main', tag: 'push-tag', published: 'verify-assets' };

/** 指定 run 編號時只查目前 origin 的 GitHub 資料，離線則由受信任來源提供快照。 */
function evidence(pull, runId, prNumber) {
  if (process.argv.length === 5) return JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  if (process.argv.length !== (pull ? 7 : 6) || !/^\d+$/.test(runId) || (pull && !/^\d+$/.test(prNumber))) throw new Error();
  const origin = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)$/.exec(git('remote', 'get-url', 'origin'));
  if (!origin) throw new Error();
  const repo = origin[1].replace(/\.git$/, '');
  /** 固定只讀欄位，避免回顯 GitHub 的文字內容及登入資料。 */
  const view = (type, id, fields) => JSON.parse(execFileSync('gh',
    [type, 'view', id, '--repo', 'github.com/' + repo, '--json', fields],
    { cwd: homedir(), stdio: 'pipe', encoding: 'utf8', windowsHide: true, timeout: 30000 }));
  const run = view('run', runId, 'workflowName,headSha,headBranch,status,conclusion,event,jobs');
  if (pull) {
    run.pr = view('pr', prNumber, 'number,baseRefName,baseRefOid,headRefName,headRefOid,isCrossRepository,state');
    const meta = JSON.parse(execFileSync('gh', ['api', '--hostname', 'github.com', 'repos/' + repo + '/actions/runs/' + runId],
      { cwd: homedir(), stdio: 'pipe', encoding: 'utf8', windowsHide: true, timeout: 30000 }));
    if (meta.path !== '.github/workflows/release.yml' || meta.head_sha !== run.headSha ||
        meta.status !== run.status || meta.conclusion !== run.conclusion || String(run.pr.number) !== prNumber) throw new Error();
    run.pull_requests = meta.pull_requests;
  }
  return run;
}

/** 用同一個已審提交核對兩個 PR、主分支及發布標籤，不執行遠端寫入。 */
function check(stage, version, reviewed, runId, prNumber) {
  if (!Object.hasOwn(next, stage) || !/^v\d+\.\d+\.\d+$/.test(version) ||
      !/^[a-f0-9]{40}$/.test(reviewed)) throw new Error();
  const run = evidence(stage === 'develop' || stage === 'main', runId, prNumber);
  const { headSha, headBranch, jobs, pr } = run;
  const blockers = [];
  const pull = stage === 'develop' || stage === 'main';
  const tag = stage === 'published';
  const source = { develop: pr?.headRefName, main: 'develop', tag: 'main', published: version }[stage];
  if (typeof source !== 'string' || !source || source.startsWith('-') || source.includes('\0')) throw new Error();
  git('check-ref-format', 'refs/heads/' + source);
  const ref = tag ? 'refs/tags/' + source : 'refs/remotes/origin/' + source;
  const sha = git('rev-parse', '--verify', ref + '^{commit}');
  if (headSha !== sha || headBranch !== source || run.event !== (pull ? 'pull_request' : 'push') ||
      run.workflowName !== 'Verify and publish') blockers.push('source');
  if (pull && (pr?.state !== 'OPEN' || pr.isCrossRepository !== false || pr.headRefOid !== sha ||
      pr.headRefName !== source || pr.baseRefName !== stage || source === stage ||
      pr.baseRefOid !== git('rev-parse', '--verify', 'refs/remotes/origin/' + stage))) blockers.push('pr');
  if (pull && (!Number.isSafeInteger(pr?.number) || pr.number < 1 || !Array.isArray(run.pull_requests) ||
      !run.pull_requests.some(item => item?.number === pr.number && item.head?.sha === sha &&
        item.base?.ref === stage && item.base?.sha === pr.baseRefOid))) blockers.push('run-pr');
  if (stage === 'develop' && reviewed !== sha) blockers.push('review');
  if (stage === 'tag' && git('tag', '--list', version)) blockers.push('existing-tag');
  if (tag && sha !== git('rev-parse', '--verify', 'refs/remotes/origin/main')) blockers.push('main');
  if (git('rev-parse', reviewed + '^{tree}') !== git('rev-parse', sha + '^{tree}') ||
      git('merge-base', '--all', reviewed, sha) !== reviewed) blockers.push('candidate');
  for (const file of manifests) {
    if (JSON.parse(git('show', sha + ':' + file)).version !== version.slice(1)) blockers.push(file);
  }
  const full = Array.isArray(jobs) && jobs.some(job=>job.name?.endsWith('(macos-latest)'));
  const required = [...(full ? verifyJobs : automaticJobs)];
  if (tag) required.push('release');
  if (run.status !== 'completed' || run.conclusion !== 'success' || !Array.isArray(jobs) ||
      required.some(name => jobs.filter(job => job.name === name).length !== 1 ||
        jobs.find(job => job.name === name).conclusion !== 'success')) blockers.push('ci');
  return { stage, sha, version, blockers, next: blockers.length ? null : next[stage] };
}

rejectDirectEntry(import.meta, 'release-check');

/** 由統一 CLI 呼叫，保留工具原有的輸出和結束碼。 */
export function runCommand() {
  try {
    const report = check(...process.argv.slice(2));
    console.log(JSON.stringify(report));
    if (report.blockers.length) process.exitCode = 1;
  } catch {
    console.error('請核對階段、版本、已審 SHA、Git 引用、manifest 及標準輸入的 GitHub 快照');
    process.exitCode = 2;
  }
}
