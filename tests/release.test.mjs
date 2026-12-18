import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createArtifacts } from '../scripts/release.mjs';

test('封裝已標記的 Git 版本，核對六份 manifest 與兩份下載檔', async t => {
  const tempRoot = await realpath(tmpdir());
  const root = await mkdtemp(join(tempRoot, 'agent-workflows-release-'));
  t.after(() => {
    assert.equal(dirname(root), tempRoot);
    return rm(root, { recursive: true, force: true });
  });
  const repo = join(root, 'source checkout');
  const output = join(root, 'output');
  await mkdir(repo);
  await mkdir(output);
  const fixtureEnv = {
    ...process.env,
    HOME: root,
    USERPROFILE: root,
    CODING_STYLE_USER_FILE: join(root, 'user-coding-style.md'),
    CLAUDE_PLUGIN_DATA: join(root, 'plugin-data'),
    GIT_CONFIG_GLOBAL: join(root, '.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  /** 在隔離的 fixture 儲存庫執行 Git。 */
  const git = (...args) => execFileSync('git', args, { cwd: repo, env: fixtureEnv, stdio: 'pipe' });
  const manifests = [
    'plugin.json',
    '.codex-plugin/plugin.json',
    '.claude-plugin/plugin.json',
    'plugins/worktree-env-hooks/.claude-plugin/plugin.json',
    'plugins/review-gate-hooks/.claude-plugin/plugin.json',
  ];
  const hooksRoot = 'plugins/coding-style-hooks';
  const hooksManifest = hooksRoot + '/.claude-plugin/plugin.json';
  const pluginFiles = [
    hooksRoot + '/hooks/hooks.json',
    hooksRoot + '/hooks/post-edit.mjs',
    hooksRoot + '/hooks/commit-gate.mjs',
    hooksRoot + '/vendor/core/runner.mjs',
    hooksRoot + '/vendor/references/default-coding-style.md',
    'plugins/worktree-env-hooks/hooks/hooks.json',
    'plugins/worktree-env-hooks/hooks/link-node-modules.mjs',
    'plugins/worktree-env-hooks/hooks/prune-angular-cache.mjs',
    'plugins/worktree-env-hooks/hooks/worktree-remove-guard.mjs',
    'plugins/worktree-env-hooks/hooks/lib/common.mjs',
    'plugins/worktree-env-hooks/hooks/lib/command.mjs',
    'plugins/worktree-env-hooks/hooks/lib/pending.mjs',
    'plugins/review-gate-hooks/hooks/hooks.json',
    'plugins/review-gate-hooks/hooks/commit-number-guard.mjs',
    'plugins/review-gate-hooks/hooks/commit-review-gate.mjs',
    'plugins/review-gate-hooks/hooks/push-review-guard.mjs',
    'plugins/review-gate-hooks/hooks/lib/common.mjs',
    'plugins/review-gate-hooks/hooks/lib/review-scan.mjs',
  ];
  for (const filename of [...manifests, ...pluginFiles]) {
    await mkdir(dirname(join(repo, filename)), { recursive: true });
    await writeFile(join(repo, filename), '{"version":"1.2.3"}\n');
  }
  git('init', '--quiet');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  git('tag', 'v1.2.3');
  // 工作目錄即使有相符版本，標記缺少的 manifest 仍須擋住發布。
  await mkdir(dirname(join(repo, hooksManifest)), { recursive: true });
  await writeFile(join(repo, hooksManifest), '{"version":"1.2.3"}' + '\n');
  await assert.rejects(createArtifacts(repo, 'v1.2.3', output), /coding-style-hooks[\/\\]\.claude-plugin[\/\\]plugin\.json/);
  assert.deepEqual(await readdir(output), []);
  git('add', hooksManifest);
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'add hooks manifest');
  git('tag', '--force', 'v1.2.3');
  git('tag', 'v1.2.4');

  await assert.rejects(createArtifacts(repo, 'v1.2.4', output), /version/i);
  assert.deepEqual(await readdir(output), []);

  // 工作目錄中的其它版本不可影響已標記的發布內容。
  await writeFile(join(repo, hooksManifest), '{"version":"9.9.9"}' + '\n');
  const assets = await createArtifacts(repo, 'v1.2.3', output);
  await writeFile(join(repo, hooksManifest), '{"version":"1.2.3"}' + '\n');
  const [zip, tarGz, sums] = await Promise.all(assets.map(asset => readFile(asset)));
  const tar = gunzipSync(tarGz);
  for (const file of [...manifests, hooksManifest, ...pluginFiles]) {
    const name = Buffer.from('agent-workflows-v1.2.3/' + file);
    assert.ok(zip.includes(name), 'ZIP 缺少 ' + file);
    assert.ok(tar.includes(name), 'tar.gz 缺少 ' + file);
  }
  const expectedSums = [zip, tarGz].map((data, i) =>
    createHash('sha256').update(data).digest('hex') + '  ' + basename(assets[i])
  );
  assert.deepEqual(sums.toString().trimEnd().split('\n'), expectedSums);

  for (const filename of [manifests[0], manifests[2]]) {
    await writeFile(join(repo, filename), '{"version":"1.2.5"}\n');
  }
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qam', 'mismatch');
  await assert.rejects(createArtifacts(repo, 'v1.2.3', output), /HEAD/);
  git('tag', 'v1.2.5');
  await assert.rejects(createArtifacts(repo, 'v1.2.5', output), /Version in \.codex-plugin\/plugin\.json/);
  await writeFile(join(repo, manifests[1]), '{"version":"1.2.5"}' + '\n');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qam', 'hooks mismatch');
  git('tag', '--force', 'v1.2.5');
  // 工作目錄修正版本後，發布仍須拒絕錯誤的標記。
  await writeFile(join(repo, hooksManifest), '{"version":"1.2.5"}' + '\n');
  await assert.rejects(createArtifacts(repo, 'v1.2.5', output), /Version in plugins\/coding-style-hooks\/\.claude-plugin\/plugin\.json/);
});
