// @ts-check
import { createTempDirectory } from './helpers/temp-directory.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

test('同步所有核心檔及預設規範並抓出遺漏、內容漂移和多餘檔案', t => {
  const root = createTempDirectory(t, 'style vendor ');
  const entry = join(root, 'scripts/vendor-core.mjs');
  const core = 'skills/coding-style/lib/';
  const defaults = 'skills/coding-style/references/default-coding-style.md';
  const vendor = 'plugins/coding-style-hooks/vendor/';
  const review = join(root,'plugins/review-gate-hooks/hooks/lib/powershell.mjs');
  const samples = [[core + 'a.mjs', vendor + 'core/a.mjs', 'export const a = 1;\n'],
    [core + 'nested/b.mjs', vendor + 'core/nested/b.mjs', 'export const b = 2;\n'],
    [defaults, vendor + 'references/default-coding-style.md', '# 內建規範\n']];
  mkdirSync(dirname(entry), {recursive:true});
  mkdirSync(dirname(review), {recursive:true});
  copyFileSync(fileURLToPath(new URL('../scripts/vendor-core.mjs', import.meta.url)), entry);
  for (const [from,,body] of samples) {
    const file = join(root, from);
    mkdirSync(dirname(file), {recursive:true});
    writeFileSync(file, body);
  }
  /** 執行暫存來源樹的同步指令。 @param {...string} args */
  function invoke(...args) {
    return spawnSync(process.execPath, [entry, ...args], {
      cwd:tmpdir(), encoding:'utf8', shell:false,
      env:{...process.env, HOME:root, USERPROFILE:root, CODING_STYLE_USER_FILE:join(root,'user.md'), CLAUDE_PLUGIN_DATA:root},
    });
  }

  const names = ['branch','delivery-tree','equivalence','evidence','git-context','verification'];
  const originals = join(root,'skills/delivery-review/bin');
  mkdirSync(originals,{recursive:true});
  for (const name of names) writeFileSync(join(originals,name+'.mjs'),name);
  const manual = join(dirname(review),'common.mjs');
  writeFileSync(manual,'手寫模組');
  const parser = join(root,core,'powershell.mjs');
  writeFileSync(parser, 'export const parser = 1;');
  assert.equal(invoke('--check').status, 1);
  assert.equal(invoke().status, 0);
  assert.equal(readFileSync(review,'utf8'),readFileSync(parser,'utf8'));
  for (const name of names) {
    const file = join(dirname(review),name+'.mjs');
    assert.equal(readFileSync(file,'utf8'),name);
    writeFileSync(file,'drift');
  }
  const audit = invoke('--check');
  assert.equal(audit.status,1);
  for (const name of names) {
    assert.ok(audit.stderr.includes(name+'.mjs'));
    assert.equal(readFileSync(join(dirname(review),name+'.mjs'),'utf8'),'drift');
  }
  rmSync(join(originals,'verification.mjs'));
  assert.equal(invoke().status,1);
  assert.equal(readFileSync(join(dirname(review),'branch.mjs'),'utf8'),'drift');
  writeFileSync(join(originals,'verification.mjs'),'verification');
  assert.equal(invoke().status,0);
  assert.equal(readFileSync(manual,'utf8'),'手寫模組');
  const invalid = join(dirname(review),'branch.mjs');
  rmSync(invalid);
  mkdirSync(invalid);
  assert.equal(invoke().status,1);
  assert.equal(invoke('--check').status,1);
  rmSync(invalid,{recursive:true});
  assert.equal(invoke().status,0);
  writeFileSync(review,'drift');
  assert.equal(invoke('--check').status,1);
  assert.equal(readFileSync(review,'utf8'),'drift');
  assert.equal(invoke().status,0);
  assert.equal(readFileSync(review,'utf8'),readFileSync(parser,'utf8'));
  assert.equal(invoke('--check').status, 0);
  for (const [,to,body] of samples) assert.equal(readFileSync(join(root,to),'utf8'), body);
  const missing = join(root, samples[1][1]);
  const changed = join(root, samples[2][1]);
  const extra = join(root, vendor, 'core/extra.txt');
  rmSync(missing);
  writeFileSync(changed, '內容已變更');
  writeFileSync(extra, '額外檔案');
  const drift = invoke('--check');
  assert.equal(drift.status, 1);
  assert.match(drift.stderr, /nested\/b\.mjs/);
  assert.match(drift.stderr, /default-coding-style\.md/);
  assert.match(drift.stderr, /extra\.txt/);
  assert.equal(existsSync(missing), false);
  assert.equal(invoke().status, 0);
  assert.equal(existsSync(extra), false);
  assert.equal(invoke('--check').status, 0);
});

test('檢查和同步均在讀取規範前拒絕來源目錄連結', t => {
  const root = createTempDirectory(t, 'vendor link ');
  const entry = join(root, 'scripts/vendor-core.mjs');
  const source = join(root, 'skills/coding-style');
  const external = join(root, 'outside');
  mkdirSync(dirname(entry), { recursive: true });
  copyFileSync(new URL('../scripts/vendor-core.mjs', import.meta.url), entry);
  mkdirSync(join(source, 'lib'), { recursive: true });
  mkdirSync(external);
  symlinkSync(external, join(source, 'references'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const args of [['--check'], []]) {
    const result = spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /一般目錄.*references/);
    assert.equal(existsSync(join(root, 'plugins')), false);
  }
});
