import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../skills/development-workflow/bin/', import.meta.url));

/** 建立主目錄及有空白的獨立工作樹。 */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'life-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'work tree');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', ...args], { cwd: root, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-b', 'main');
  writeFileSync(join(root, '.gitignore'), 'PRIVATE\n');
  git('add', '.gitignore');
  git('commit', '-m', 'initial');
  git('worktree', 'add', '-b', 'feature/x', cwd, 'main');
  const run = (file, args, input) => spawnSync(process.execPath, [join(bin, file + '.mjs'), ...args],
    { cwd, env, input, encoding: 'utf8' });
  return { cwd, git, run };
}

test('工作樹核對起點、未合併、鎖定、私人交接和忽略證據', t => {
  const { cwd, git, run } = fixture(t);
  const check = phase => run('worktree', [phase, 'main', 'feature/x']);
  assert.equal(check('start').status, 0);
  assert.equal(check('finish').status, 0);
  assert.equal(run('worktree', ['finish', 'main', 'other']).status, 1);
  git('-C', cwd, 'commit', '--allow-empty', '-m', 'change');
  assert.equal(check('start').status, 1);
  assert.equal(check('finish').status, 1);
  git('merge', '--ff-only', 'feature/x');
  git('worktree', 'lock', cwd);
  assert.match(check('finish').stdout, /locked/);
  git('worktree', 'unlock', cwd);
  writeFileSync(join(cwd, 'PRIVATE'), 'PRIVATE');
  const dir = git('-C', cwd, 'rev-parse', '--absolute-git-dir');
  writeFileSync(join(dir, 'agent-workflows-handoff.json.archive-id'), 'PRIVATE');
  const result = check('finish');
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout).blockers.sort(), ['handoff', 'ignored']);
  assert.doesNotMatch(result.stdout, /PRIVATE/);
});

test('發布按階段核對已審樹、六份版本、CI 來源及完整工作清單', t => {
  const { cwd, git, run } = fixture(t);
  for (const path of ['', '.codex-plugin', '.claude-plugin', ...['coding-style', 'worktree-env', 'review-gate']
    .map(name => 'plugins/' + name + '-hooks/.claude-plugin')]) {
    mkdirSync(join(cwd, path), { recursive: true });
    writeFileSync(join(cwd, path, 'plugin.json'), '{"version":"1.2.3"}');
  }
  git('-C', cwd, 'add', '.');
  git('-C', cwd, 'commit', '-m', 'release');
  const sha = git('-C', cwd, 'rev-parse', 'HEAD');
  for (const branch of ['feature/#6587_fix', 'develop', 'main']) git('update-ref', 'refs/remotes/origin/' + branch, sha);
  const jobs = ['verify-claude', ...['verify', 'verify-core'].flatMap(prefix =>
    ['windows', 'ubuntu', 'macos'].map(os => prefix + ' (' + os + '-latest)'))].map(name => ({ name, conclusion: 'success' }));
  const data = { workflowName: 'Verify and publish', headSha: sha, headBranch: 'feature/#6587_fix', event: 'pull_request',
    status: 'completed', conclusion: 'success', jobs };
  const check = (stage, extra = {}, version = 'v1.2.3') => run('release-check', [stage, version, sha], JSON.stringify({
    ...data, pull_requests: [{ number: 23, head: { sha }, base: { ref: stage, sha } }],
    ...extra, pr: { number: 23, state: 'OPEN', isCrossRepository: false, baseRefName: stage,
      headRefName: extra.headBranch ?? data.headBranch, headRefOid: sha, baseRefOid: sha },
  }));
  assert.equal(check('develop').status, 0);
  const automatic = jobs.filter(job=>!job.name.includes('macos'));
  assert.equal(check('develop', {jobs:automatic}).status, 0);
  assert.equal(check('develop', {jobs:automatic.slice(0,-1)}).status, 1);
  assert.equal(check('develop', {jobs:jobs.slice(0,-1)}).status, 1);
  assert.equal(check('develop', {jobs:automatic,event:'workflow_dispatch'}).status, 1);
  assert.equal(check('main', { headBranch: 'develop' }).status, 0);
  assert.equal(check('develop', { pull_requests: [] }).status, 1);
  assert.equal(check('develop', { pull_requests: [{ number: 24, head: { sha }, base: { ref: 'develop', sha } }] }).status, 1);
  assert.equal(check('develop', { pull_requests: [{ number: 23, head: { sha }, base: { ref: 'develop', sha: 'a'.repeat(40) } }] }).status, 1);
  assert.equal(check('develop', { jobs: jobs.slice(1) }).status, 1);
  assert.equal(check('develop', { headSha: 'a'.repeat(40) }).status, 1);
  assert.equal(check('develop', {}, 'v1.2.4').status, 1);
  assert.equal(check('tag', { headBranch: 'main', event: 'push' }).status, 0);
  git('tag', 'v1.2.3', sha);
  assert.equal(check('tag', { headBranch: 'main', event: 'push' }).status, 1);
  const release = { headBranch: 'v1.2.3', event: 'push' };
  assert.equal(check('published', release).status, 1);
  assert.equal(check('published', { ...release, jobs:[...automatic,{name:'release',conclusion:'success'}] }).status, 0);
  assert.equal(check('published', { ...release, jobs: [...jobs, { name: 'release', conclusion: 'success' }] }).status, 0);
});
