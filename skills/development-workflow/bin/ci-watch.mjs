import { rejectDirectEntry } from '../../agent-roster/lib/cli-entry.mjs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import { git } from './git.mjs';
import { verifyJobs } from './ci-jobs.mjs';

/** 僅認定從未取得執行器、未執行步驟且有 GitHub 容量註記的取消。 */
function capacityOnly(api, run) {
  const { jobs, total_count } = api('actions/runs/' + run.id + '/jobs?filter=latest');
  if (!Array.isArray(jobs) || jobs.length !== total_count ||
      verifyJobs.some(name => jobs.filter(row => row.name === name).length !== 1)) return false;
  let cancelled = 0;
  for (const job of jobs) {
    if (job.name === 'release' && job.conclusion === 'skipped') continue;
    if (!verifyJobs.includes(job.name)) return false;
    if (job.conclusion === 'success') continue;
    if (job.conclusion !== 'cancelled' || !job.name.endsWith('(macos-latest)') ||
        job.labels?.length !== 1 || job.labels[0] !== 'macos-latest' || job.runner_id !== 0 ||
        job.runner_name || !Array.isArray(job.steps) || job.steps.length || !Number.isSafeInteger(job.id)) return false;
    const check = /^https:\/\/api\.github\.com\/repos\/zokmi\/agent-workflows\/check-runs\/([1-9]\d*)$/.exec(job.check_run_url);
    if (!check) return false;
    const notes = api('check-runs/' + check[1] + '/annotations');
    if (!notes.some(row => /^The job was not acquired by Runner of type hosted/i.test(row.message)) ||
        !notes.some(row => /^Due to capacity constraints, jobs targeting macOS arm64 runners/i.test(row.message))) return false;
    cancelled++;
  }
  return cancelled > 0;
}

/** 僅跟進指定提交及 workflow，每次重跑前再確認輪次，最多追蹤一小時。 */
export async function watch({ id, sha, wait, retry, allowRelease = false }, api, sleep = pause) {
  if (!Number.isSafeInteger(id) || id < 1 || !/^[a-f0-9]{40}$/.test(sha)) throw new Error();
  const path = 'actions/runs/' + id;
  const until = Date.now() + 3600000;
  let submitted = 0;
  /** 拒絕錯誤的工作流程或提交。 */
  function current() {
    const run = api(path);
    if (run.id !== id || run.head_sha !== sha || run.path !== '.github/workflows/release.yml' ||
        !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) throw new Error();
    return run;
  }
  for (let poll = 0; poll < 120 && Date.now() < until; poll++) {
    const run = current();
    const attempt = run.run_attempt;
    if (run.status === 'completed' && attempt > submitted) {
      if (run.conclusion === 'success') return { state: 'success', attempt };
      if (!['cancelled', 'failure'].includes(run.conclusion) || !capacityOnly(api, run)) return { state: 'inspect', attempt };
      if (!retry || attempt >= 3) return { state: 'capacity', attempt };
      const mayPublish = run.event !== 'pull_request' && !(run.event === 'push' && run.head_branch === 'main');
      if (mayPublish && !allowRelease) return { state: 'inspect', attempt };
      const latest = current();
      if (latest.event !== run.event || latest.head_branch !== run.head_branch || latest.run_attempt !== attempt || latest.status !== 'completed' ||
          latest.conclusion !== run.conclusion) return { state: 'changed', attempt };
      api(path + '/rerun-failed-jobs', true);
      submitted = attempt;
    }
    if (!wait) return { state: submitted ? 'submitted' : 'waiting', attempt };
    await sleep(30000);
  }
  return { state: 'timeout' };
}

/** 固定 GitHub.com 倉庫和傳輸方法，不回顯遠端日誌或憑證。 */
function github() {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w-]+\/[\w.-]+)$/.exec(git('remote', 'get-url', 'origin'));
  if (!match || match[1].replace(/\.git$/, '') !== 'zokmi/agent-workflows') throw new Error();
  return (path, post = false) => {
    const output = execFileSync('gh', ['api', '--hostname', 'github.com', '--method', post ? 'POST' : 'GET',
      'repos/zokmi/agent-workflows/' + path], { cwd: homedir(), stdio: 'pipe', encoding: 'utf8', timeout: 30000 });
    if (!post) return JSON.parse(output);
  };
}

rejectDirectEntry(import.meta, 'ci-watch');

/** 由統一 CLI 呼叫，保留工具原有的輸出和結束碼。 */
export async function runCommand() {
  try {
    const [id, sha, ...flags] = process.argv.slice(2);
    if (!/^\d+$/.test(id) || flags.some(flag => !['--wait', '--retry-capacity', '--allow-release'].includes(flag))) throw new Error();
    const result = await watch({ id: Number(id), sha, wait: flags.includes('--wait'), retry: flags.includes('--retry-capacity'), allowRelease: flags.includes('--allow-release') }, github());
    console.log(JSON.stringify(result));
    if (result.state !== 'success') process.exitCode = 1;
  } catch {
    console.error('無法核對指定 CI，請確認 origin、run 編號、完整 SHA、gh 權限和網路。');
    process.exitCode = 2;
  }
}
