// @ts-check
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../', import.meta.url);

test('Claude marketplace 的註冊項目指向同版插件 manifest', async () => {
  /** @type {{ plugins: { name: string, source: string }[] }} */
  const marketplace = JSON.parse(await readFile(new URL('.claude-plugin/marketplace.json', root), 'utf8'));
  assert.deepEqual(marketplace.plugins.map(({ name, source }) => ({ name, source })), [
    { name: 'agent-workflows', source: './' },
    { name: 'coding-style-hooks', source: './plugins/coding-style-hooks' },
    { name: 'worktree-env-hooks', source: './plugins/worktree-env-hooks' },
    { name: 'review-gate-hooks', source: './plugins/review-gate-hooks' },
  ]);
  const release = JSON.parse(await readFile(new URL('plugin.json', root), 'utf8'));
  for (const { name, source } of marketplace.plugins) {
    const pluginRoot = new URL(source.endsWith('/') ? source : source + '/', root);
    const manifest = JSON.parse(await readFile(new URL('.claude-plugin/plugin.json', pluginRoot), 'utf8'));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, release.version);
  }
});

test('Codex marketplace 從根目錄註冊 agent-workflows 的 skills', async () => {
  /** @type {{ plugins: { name: string, source: { source: string, path: string } }[] }} */
  const marketplace = JSON.parse(await readFile(new URL('.agents/plugins/marketplace.json', root), 'utf8'));
  assert.deepEqual(marketplace.plugins.map(({ name, source }) => ({ name, source })), [
    { name: 'agent-workflows', source: { source: 'local', path: './' } },
  ]);
  const pluginRoot = new URL(marketplace.plugins[0].source.path, root);
  const manifest = JSON.parse(await readFile(new URL('.codex-plugin/plugin.json', pluginRoot), 'utf8'));
  const release = JSON.parse(await readFile(new URL('plugin.json', root), 'utf8'));
  assert.equal(manifest.name, 'agent-workflows');
  assert.equal(manifest.version, release.version);
  assert.equal(manifest.skills, './skills/');
  assert.ok((await stat(new URL(manifest.skills, pluginRoot))).isDirectory());
});
