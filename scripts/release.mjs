import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 依已標記的 commit 建立兩種發布檔及其 SHA-256 清單。 */
export async function createArtifacts(repo, tag, output) {
  if (!/^v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/.test(tag)) {
    throw new Error('Expected a version tag such as v1.2.3.');
  }
  /** 讀取發布來源的 Git 資料，失敗時由呼叫端輸出診斷。 */
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  const revision = git('rev-parse', '--verify', `refs/tags/${tag}^{commit}`).trim();
  if (revision !== git('rev-parse', 'HEAD').trim()) {
    throw new Error(`Tag ${tag} does not match HEAD.`);
  }
  const manifests = [
    'plugin.json',
    '.codex-plugin/plugin.json',
    '.claude-plugin/plugin.json',
    'plugins/coding-style-hooks/.claude-plugin/plugin.json',
    'plugins/worktree-env-hooks/.claude-plugin/plugin.json',
    'plugins/review-gate-hooks/.claude-plugin/plugin.json',
  ];
  for (const file of manifests) {
    const { version } = JSON.parse(git('show', `${revision}:${file}`));
    if (version !== tag.slice(1)) throw new Error(`Version in ${file} does not match ${tag}.`);
  }

  const prefix = `agent-workflows-${tag}`;
  const archives = [];
  const checksums = [];
  for (const format of ['zip', 'tar.gz']) {
    const archive = resolve(output, `${prefix}.${format}`);
    git('archive', `--format=${format}`, `--prefix=${prefix}/`, `--output=${archive}`, revision);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    checksums.push(`${hash.digest('hex')}  ${basename(archive)}`);
    archives.push(archive);
  }
  const sums = resolve(output, 'SHA256SUMS.txt');
  await writeFile(sums, checksums.join('\n') + '\n');
  return [...archives, sums];
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const tag = process.argv[2];
  const repo = resolve(import.meta.dirname, '..');
  const tempRoot = await realpath(tmpdir());
  const output = await mkdtemp(join(tempRoot, 'agent-workflows-release-'));
  try {
    const assets = await createArtifacts(repo, tag, output);
    execFileSync('gh', ['release', 'create', tag, '--verify-tag', '--generate-notes', ...assets],
      { cwd: repo, stdio: 'inherit' });
  } finally {
    if (dirname(resolve(output)) !== tempRoot) throw new Error('Unexpected release directory.');
    await rm(output, { recursive: true, force: true });
  }
}
