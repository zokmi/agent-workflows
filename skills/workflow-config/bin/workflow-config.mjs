import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, closeSync, openSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const targets = { claude: ['.claude', 'CLAUDE.md'], codex: ['.codex', 'AGENTS.md'] };
const end = '<!-- workflow-config:end -->';
const limit = 1024 * 1024;

/** 產生政策版本與備份識別碼。 */
function hash(text) {
  return createHash('sha256').update(text).digest('hex');
}

/** 統一政策的換行與檔頭，私人內容不轉換。 */
function normalize(text) {
  return text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').trimEnd();
}

/** 從明確的家目錄逐層檢查，不跟隨連結。 */
function directory(home, parts, create = false) {
  let path = home;
  for (const part of ['', ...parts]) {
    path = join(path, part);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error('unsafe');
    if (!stat && create) mkdirSync(path, { mode: 0o700 });
  }
  return path;
}

/** 拒絕連結、特殊檔案及無法原樣還原的文字。 */
function read(home, parts, max = limit) {
  const path = join(directory(home, parts.slice(0, -1)), parts.at(-1));
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > max) throw new Error('unsafe');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
}

/** 僅比對家目錄內的本機共用 checkout，不解析指令或讀取其他引用。 */
function importState(home, ref, policy) {
  const path = ref.replaceAll('\\', '/');
  const prefix = home.replaceAll('\\', '/') + '/';
  const relative = path.startsWith('~/') ? path.slice(2) : path.startsWith(prefix) ? path.slice(prefix.length) : '';
  const parts = relative.split('/');
  if (parts.some(part => !part || /[:\0]|[. ]$/.test(part))) return 'unverified-import';
  try {
    const content = read(home, parts);
    if (content !== null) return normalize(content) === policy ? 'imported' : 'stale-import';
  } catch { /* 保留原引用供人工確認。 */ }
  return 'unverified-import';
}

/** 按一、二級標題比對受管理本文，只輸出新版公開標題和已移除的舊章節序號。 */
function sectionDiff(previous, next) {
  /** 保留段落內換行和順序，忽略章節之間的空白行。 */
  function sections(text) {
    return normalize(text).split(/(?=^#{1,2} )/m).filter(Boolean).map((section, index) => ({
      title: /^#{1,2} (.*)/.exec(section)?.[1], body: section.trimEnd(), number: index + 1,
    }));
  }
  const old = sections(previous);
  const added = [];
  const modified = [];
  const matched = new Set();
  for (const item of sections(next)) {
    const prior = old.find(row => row.title === item.title && !matched.has(row));
    if (!prior) added.push(item.title);
    else {
      matched.add(prior);
      if (prior.body !== item.body || prior.number !== item.number) modified.push(item.title);
    }
  }
  return { added, modified, removed: old.filter(row => !matched.has(row)).map(row => row.number) };
}

/** 核對新舊格式，僅接受已知完整條文，不能在條文後附加反向要求。 */
function sqlIssues(body, policy) {
  const text = normalize(body).trim();
  const standard = /^## SQL migration 資料保留(?:\n(?!## )[^\n]*)*/m.exec(policy)?.[0].trim();
  if (!standard) return ['unverified'];
  if (text === standard || text === standard.slice(standard.indexOf('\n')).trim()) return [];
  const lines = text.split('\n').filter(line => line.trim());
  if (lines[0] === '## 跨專案 SQL 資料保留與升級審查') lines.shift();
  // 以已審過的舊版五條規範（可含歷史案例）和現行章節共同計算指紋。
  // 同包政策一旦改版就須重新核對舊規範，不能只比對關鍵字或將私人本文放入插件。
  const legacy = new Set([
    '82fccf3bb595debbe47bc00af85d317cfc77e6c3f822c15e339217f7ab3f89f9',
    '98d46d90834ee436b94d7fd809d1e0b7b63e48db60853b27aef57006730f63f7',
  ]);
  if (legacy.has(hash(standard + '\n' + lines.join('\n')))) return [];
  return ['unverified'];
}

/** 核對舊版區塊指紋，區塊外的偏好與例外逐字保留。 */
function plan(home, agent, before, policy) {
  const text = before ?? '';
  const conflict = { state: 'conflict' };
  const markers = text.match(/<!--\s*workflow-config/gi) ?? [];
  const block = /<!-- workflow-config:begin sha256=([a-f0-9]{64}) -->\r?\n([\s\S]*?)\r?\n<!-- workflow-config:end -->/.exec(text);
  if (markers.length !== (block ? 2 : 0)) return conflict;
  if (block && hash(block[2].replaceAll('\r\n', '\n')) !== block[1]) return conflict;

  const sql = text.match(/<!--\s*sql-data-preservation/gi) ?? [];
  const exception = /<!-- sql-data-preservation:begin -->([\s\S]*?)<!-- sql-data-preservation:end -->/.exec(text);
  const localSql = Boolean(exception);
  if (sql.length !== (localSql ? 2 : 0)) return conflict;
  if (exception) {
    if (block && exception.index < block.index + block[0].length &&
        block.index < exception.index + exception[0].length) return conflict;
    const issues = sqlIssues(exception[1], policy);
    if (issues.length) return { ...conflict, localSql, sqlIssues: issues };
  }
  const refs = [...text.matchAll(/^\s*@([^\r\n]*?agent-workflows[\\/]AGENTS\.md)\s*$/gim)];
  if (refs.length) {
    if (agent !== 'claude' || block || refs.length > 1) return conflict;
    return { state: importState(home, refs[0][1], policy), localSql };
  }
  const external = '\n' + normalize(block ? text.replace(block[0], '') : text) + '\n';
  if (external.includes('\n' + policy + '\n')) return block ? conflict : { state: 'embedded', localSql };
  if (external.includes('\n# 共用開發規範\n')) return conflict;
  const body = localSql ? policy.replace(/^## SQL migration 資料保留(?:\n(?!## )[^\n]*)*/m, '').trimEnd() : policy;
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const managed = ['<!-- workflow-config:begin sha256=' + hash(body) + ' -->', body, end].join('\n').replaceAll('\n', newline);
  const after = block ? text.replace(block[0], () => managed) : text + (text ? newline + newline : '') + managed + newline;
  if (Buffer.byteLength(after) > limit) return conflict;
  return { state: after === before ? 'current' : block ? 'outdated' : 'missing', localSql, after, diff: sectionDiff(block?.[2] ?? '', body) };
}

/** 原子替換單檔，寫入前再次比對現況。 */
function replace(home, agent, before, after) {
  const [dir, name] = targets[agent];
  const path = join(directory(home, [dir], true), name);
  if (read(home, targets[agent]) !== before) throw new Error('changed');
  if (after === null) return unlinkSync(path);
  const temp = path + '.' + randomUUID();
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try { writeFileSync(fd, after); }
    finally { closeSync(fd); }
    if (read(home, targets[agent]) !== before) throw new Error('changed');
    renameSync(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}

/** 同輪失敗時依反序復原已寫入且未再變更的項目。 */
function apply(home, changes) {
  const done = [];
  try {
    for (const entry of changes) {
      replace(home, entry.agent, entry.before, entry.after);
      done.unshift(entry);
    }
  } catch (error) {
    for (const entry of done) replace(home, entry.agent, entry.after, entry.before);
    throw error;
  }
}

/** 只依指定的備份雜湊回復，禁止備份指定寫入路徑。 */
function restore(home, backup, dry) {
  if (!/^[a-f0-9]{64}$/.test(backup)) throw new Error('backup');
  const raw = read(home, ['.workflow-config', backup + '.json'], 13 * limit);
  if (!raw || hash(raw) !== backup) throw new Error('backup');
  const entries = JSON.parse(raw);
  const changes = [];
  for (const { agent, before, digest } of entries) {
    if (!Object.hasOwn(targets, agent) || !(before === null || typeof before === 'string')) throw new Error('backup');
    const current = read(home, targets[agent]);
    if (current === before) continue;
    if (current === null || hash(current) !== digest) throw new Error('changed');
    changes.push({ agent, before: current, after: before });
  }
  if (!dry) apply(home, changes);
  return { changes: changes.map(change => change.agent), dryRun: dry };
}

/** 由同一份政策生成唯讀摘要及 CLI 內部使用的更新計畫。 */
function inspect(home) {
  const policy = normalize(readFileSync(new URL('../references/AGENTS.md', import.meta.url), 'utf8'));
  const result = { version: hash(policy), changes: [] };
  const changes = [];
  for (const [agent, parts] of Object.entries(targets)) {
    const before = read(home, parts);
    const { after, ...info } = plan(home, agent, before, policy);
    result[agent] = info;
    if (after !== undefined && before !== after) {
      result.changes.push(agent);
      changes.push({ agent, before, after });
    }
  }
  const states = [result.claude.state, result.codex.state];
  result.aligned = states.every(state => ['current', 'imported', 'embedded'].includes(state));
  result.blocked = states.some(state => ['conflict', 'unverified-import', 'stale-import'].includes(state));
  return { result, changes };
}

/** 僅公開政策摘要與修復方向，不傳出原文及預計寫入內容。 */
export function workflowStatus(home) {
  try {
    const {result} = inspect(home);
    return {...result, action:result.blocked ? 'inspect' : result.aligned ? 'none' : 'preview-sync'};
  } catch {
    return {aligned:false, blocked:true, action:'inspect',
      claude:{state:'unknown'}, codex:{state:'unknown'}};
  }
}

/** 分離唯讀報告與含私人本文的寫入計畫。 */
function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    home: { type: 'string', default: homedir() }, backup: { type: 'string' }, 'dry-run': { type: 'boolean', default: false },
  } });
  const [command] = positionals;
  const dry = values['dry-run'];
  if (positionals.length !== 1 || !isAbsolute(values.home) || /^[\\/]{2}/.test(values.home) ||
      !['status', 'compare', 'sync', 'rollback'].includes(command) ||
      (command === 'rollback') !== (values.backup !== undefined) ||
      (dry && !['sync', 'rollback'].includes(command))) throw new Error('usage');
  const home = resolve(values.home);
  if (!lstatSync(home).isDirectory()) throw new Error('unsafe');
  if (command === 'rollback') return restore(home, values.backup, dry);
  const {result,changes} = inspect(home);
  if (command !== 'sync') return result;
  if (result.blocked) throw new Error('conflict');
  if (dry || !changes.length) return { ...result, dryRun: dry };
  const raw = JSON.stringify(changes.map(({ agent, before, after }) => ({ agent, before, digest: hash(after) })));
  const backup = hash(raw);
  const dir = directory(home, ['.workflow-config'], true);
  const name = backup + '.json';
  const existing = read(home, ['.workflow-config', name], 13 * limit);
  if (existing === null) writeFileSync(join(dir, name), raw, { flag: 'wx', mode: 0o600 });
  else if (existing !== raw) throw new Error('backup');
  apply(home, changes);
  return { changes: result.changes, backup };
}

/** Node 預設會解析入口連結，兩端都使用實體路徑判定。 */
function isEntry() {
  if (import.meta.main !== undefined) return import.meta.main;
  if (!process.argv[1] || process.argv[1] === '-') return false;
  return realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url));
}

if (isEntry()) try {
  console.log(JSON.stringify(main()));
} catch (error) {
  const known = ['usage', 'unsafe', 'backup', 'changed', 'conflict'];
  console.error(JSON.stringify({ error: known.includes(error.message) ? error.message : 'io' }));
  process.exitCode = 2;
}
