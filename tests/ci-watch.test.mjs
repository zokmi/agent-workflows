import test from 'node:test';
import assert from 'node:assert/strict';
import { watch } from '../skills/development-workflow/bin/ci-watch.mjs';

const sha = 'a'.repeat(40);
const run = { id: 7, event: 'pull_request', head_sha: sha, path: '.github/workflows/release.yml', run_attempt: 1,
  status: 'completed', conclusion: 'cancelled' };
const capacity = ['The job was not acquired by Runner of type hosted even after multiple attempts',
  'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.'];
const jobs = ['verify-claude', ...['verify', 'verify-core'].flatMap(name =>
  ['ubuntu', 'windows', 'macos'].map(os => name + ' (' + os + '-latest)'))]
  .map((name, i) => ({ id: i + 1, check_run_url:'https://api.github.com/repos/zokmi/agent-workflows/check-runs/' + (100+i), name, conclusion: name.includes('macos') ? 'cancelled' : 'success',
    labels: ['macos-latest'], steps: [], runner_id: 0 }));

/** 模擬 GitHub 回應，記錄副作用且不連網。 */
async function fixture({ current = run, rows = jobs, messages = capacity, retry = false, allowRelease = false, changed = false } = {}) {
  let writes = 0, reads = 0;
  const api = (path, post) => {
    if (post) { writes++; assert.equal(path, 'actions/runs/7/rerun-failed-jobs'); return; }
    if (path.endsWith('/jobs?filter=latest')) return { jobs: rows, total_count: rows.length };
    if (path.endsWith('/annotations')) {
      assert.match(path, /^check-runs\/10[36]\/annotations$/);
      return messages.map(message => ({ message }));
    }
    if (writes) return { ...run, run_attempt: 2, conclusion: 'success' };
    return changed && reads++ ? { ...current, run_attempt: 2 } : current;
  };
  const result = await watch({ id: 7, sha, retry, allowRelease, wait: retry }, api, async () => {});
  return { writes, result };
}

test('只對已確認的 macOS ARM64 容量取消重跑，預設唯讀', async () => {
  const preview = await fixture();
  assert.equal(preview.writes, 0);
  assert.equal(preview.result.state, 'capacity');
  const release = await fixture({current:{...run,event:'push',head_branch:'v0.2.20'},retry:true,allowRelease:true});
  assert.equal(release.writes,1);
  const applied = await fixture({ retry: true });
  assert.equal(applied.writes, 1);
  assert.equal(applied.result.state, 'success');
  for (const options of [{ current:{ ...run, event:'push', head_branch:'v0.2.20' } }, { messages: [] }, { messages: [capacity[0]] }, { changed: true },
    { current: { ...run, run_attempt: 3 } }, { rows: jobs.slice(1) },
    ...[{ check_run_url:'https://example.com/1' }, { runner_id: 2 }, { steps: [{}] }, { conclusion: 'failure' }, { labels: ['macos-13'] }]
      .map(patch => ({ rows: jobs.map((row, i) => i === 3 ? { ...row, ...patch } : row) }))]) {
    assert.equal((await fixture({ ...options, retry: true })).writes, 0);
  }
  await assert.rejects(fixture({ current: { ...run, head_sha: 'b'.repeat(40) }, retry: true }));
  assert.equal((await fixture({ current: { ...run, status: 'queued', conclusion: null } })).result.state, 'waiting');
});

test('只重試失敗工作時沿用其他工作的最新結果，等待有上限', async () => {
  let attempt = 1;
  const api = (path, post) => {
    if (post) { attempt++; return; }
    if (path.endsWith('/jobs?filter=latest')) return { jobs, total_count: jobs.length };
    if (path.endsWith('/annotations')) return capacity.map(message => ({message}));
    return { ...run, run_attempt: attempt };
  };
  const options = { id:7, sha, wait:true, retry:true };
  assert.deepEqual(await watch(options, api, async () => {}), { state:'capacity', attempt:3 });
  assert.equal(attempt, 3);
  let sleeps = 0;
  const waiting = await watch(options, () => ({...run, status:'queued'}), async () => { sleeps++; });
  assert.equal(waiting.state, 'timeout');
  assert.equal(sleeps, 120);
});
