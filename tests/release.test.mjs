import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createArtifacts } from '../scripts/release.mjs';

test('封裝已標記的 Git 版本，核對三份 manifest 與兩份下載檔', async t => {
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
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const manifests = ['plugin.json', '.codex-plugin/plugin.json', '.claude-plugin/plugin.json'];
  for (const filename of manifests) {
    await mkdir(dirname(join(repo, filename)), { recursive: true });
    await writeFile(join(repo, filename), '{"version":"1.2.3"}\n');
  }
  git('init', '--quiet');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  git('tag', 'v1.2.3');
  git('tag', 'v1.2.4');

  await assert.rejects(createArtifacts(repo, 'v1.2.4', output), /version/i);
  assert.deepEqual(await readdir(output), []);

  const assets = await createArtifacts(repo, 'v1.2.3', output);
  const [zip, tarGz, sums] = await Promise.all(assets.map(asset => readFile(asset)));
  const tar = gunzipSync(tarGz);
  for (const file of manifests) {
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
});
