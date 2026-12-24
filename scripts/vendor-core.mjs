// @ts-check
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'skills', 'coding-style');
const target = join(root, 'plugins', 'coding-style-hooks', 'vendor');
const reference = 'references/default-coding-style.md';

/**
 * 遞迴列出受控樹的位置和常規檔案雜湊。不跟隨符號連結。
 * @param {string} base 掃描根目錄。
 * @param {string} name 根下的相對路徑。
 * @param {Map<string, string>} output 以空字串標記目錄及非一般檔案。
 */
function inventory(base, name, output) {
  const abs = join(base, name);
  const info = lstatSync(abs, { throwIfNoEntry: false });
  if (!info) return;
  if (info.isFile()) {
    output.set(name, createHash('sha256').update(readFileSync(abs)).digest('hex'));
  } else if (info.isDirectory()) {
    if (name) output.set(name, '');
    for (const entry of readdirSync(abs).sort()) inventory(base, name ? name + '/' + entry : entry, output);
  } else {
    output.set(name, '不支援的檔案類型');
  }
}

/**
 * 同步一項一般檔案的位元組。中斷後可重跑，並透過目錄內重新命名避免留下半個檔案。
 * @param {string} from 來源檔案。
 * @param {string} to 插件內的副本位置。
 */
function replaceFile(from, to) {
  const temp = join(dirname(to), '.vendor-' + randomUUID() + '.tmp');
  try {
    writeFileSync(temp, readFileSync(from), { flag: 'wx' });
    renameSync(temp, to);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** 比對來源和插件，依命令列參數執行檢查或同步。 @param {string[]} args 命令列參數。 */
function main(args) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) throw new Error('用法：node scripts/vendor-core.mjs [--check]');
  const checked = args[0] === '--check';
  /** @type {Map<string, string>} */
  const sources = new Map();
  inventory(source, 'lib', sources);
  inventory(source, reference, sources);
  if (sources.get('lib') !== '' || !sources.get(reference)?.match(/^[a-f0-9]{64}$/)) throw new Error('缺少核心目錄或內建規範。');
  const expected = new Map([['references', '']]);
  for (const [name, hash] of sources) {
    if (hash && !/^[a-f0-9]{64}$/.test(hash)) throw new Error('核心來源包含不支援的項目：' + name);
    expected.set(name.replace(/^lib(?=\/|$)/, 'core'), hash);
  }

  const review = join(root,'plugins','review-gate-hooks','hooks','lib');
  for (const path of [join(root, 'plugins'), dirname(target), target, dirname(dirname(review)), dirname(review), review]) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && !info.isDirectory()) throw new Error('插件目錄必須為一般目錄：' + path);
  }
  /** @type {Map<string, string>} */
  const actual = new Map();
  inventory(target, '', actual);
  // 審查插件只同步單一檔案，不能把其餘手寫模組當作多餘檔案移除。
  const parser = 'powershell.mjs';
  const parserHash = sources.get('lib/'+parser);
  if (!parserHash) throw new Error('缺少 PowerShell 解析器正本。');
  const copy = join(review,parser);
  const info = lstatSync(copy,{throwIfNoEntry:false});
  if (info && !info.isFile()) throw new Error('審查插件解析器必須為一般檔案。');
  const drift = !info || createHash('sha256').update(readFileSync(copy)).digest('hex') !== parserHash;
  const extra = [...actual.keys()].filter(name => !expected.has(name)).reverse();
  const changes = [...expected].filter(([name, hash]) => actual.get(name) !== hash);
  if (checked) {
    for (const name of extra) console.error('插件有多餘的項目：' + name);
    for (const [name] of changes) console.error('插件項目缺少或內容不一致：' + name);
    if (drift) console.error('審查插件缺少或內容不一致：hooks/lib/powershell.mjs');
    if (extra.length || changes.length || drift) process.exitCode = 1;
    return;
  }
  if (drift) {
    mkdirSync(review,{recursive:true});
    replaceFile(join(source,'lib',parser),copy);
  }

  // 清單由受控 vendor 目錄遞迴取得，倒序會先移除目錄內項目。
  for (const name of extra) rmSync(join(target, name), { force: true, recursive: actual.get(name) === '' });
  for (const [name, hash] of changes) {
    const to = join(target, name);
    if (actual.has(name) && (!hash || actual.get(name) === '' || actual.get(name) === '不支援的檔案類型')) {
      rmSync(to, { force: true, recursive: actual.get(name) === '' });
    }
    if (!hash) mkdirSync(to, { recursive: true });
    else replaceFile(join(source, name.replace(/^core\//, 'lib/')), to);
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error('核心同步失敗：' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}
