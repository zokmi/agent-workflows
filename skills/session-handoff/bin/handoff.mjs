import { rejectDirectEntry } from '../../agent-roster/lib/cli-entry.mjs';
import { batch } from './batch.mjs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { renameSync, unlinkSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { filename, inventory, readRecord, readSummary, sensitiveRecord, writeNew } from './records.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 在目前工作樹管理一份現行交接及多份歷史封存。 */
function main(op) {
  if (op === 'classify' || op === 'migrate') {
    const { values } = parseArgs({ args: process.argv.slice(3), options: {
      base: { type: 'string' },
      ...(op === 'migrate' ? { 'dry-run': { type: 'boolean' }, apply: { type: 'string' } } : {}),
    } });
    return console.log(JSON.stringify(batch(values, op)));
  }
  const { values } = parseArgs({ args: process.argv.slice(3), options: {
    ...(['import', 'archive'].includes(op) ? { 'dry-run': { type: 'boolean' } } : {}),
    ...(op === 'import' ? { branch: { type: 'string' } } : {}),
  } });
  if (!['save', 'resume', 'close', 'import', 'list', 'audit', 'archive'].includes(op)) {
    throw new Error('請指定 save、resume、close、import、list、audit 或 archive');
  }
  const dry = values['dry-run'];
  const dir = execFileSync('git', ['-C', process.cwd(), 'rev-parse', '--absolute-git-dir'],
    { cwd: homedir(), encoding: 'utf8', stdio: 'pipe' }).trimEnd();
  const path = join(dir, filename);
  if (op === 'list') return console.log(JSON.stringify(inventory(dir)));
  const cli = fileURLToPath(new URL('../../../bin/agent-workflows.mjs', import.meta.url));
  const snapshot = JSON.parse(execFileSync(process.execPath, [cli, 'delivery-review', 'HEAD'], { encoding: 'utf8', stdio: 'pipe' }));
  if (!/^[a-f0-9]{64}$/.test(snapshot.fingerprint)) throw new Error('無法識別候選');
  if (op === 'audit') {
    const result = inventory(dir, snapshot);
    if (result.records.some(row => row.issues.length)) process.exitCode = 1;
    return console.log(JSON.stringify(result));
  }
  const previous = readRecord(path);
  if (op === 'import' && (previous || values.branch !== snapshot.branch)) {
    throw new Error('匯入須指定符合目前分支的 --branch 且不可覆蓋現行交接');
  }
  if (!previous && !['save', 'import'].includes(op)) throw new Error('目前沒有交接紀錄');
  const old = previous?.snapshot;
  if (op === 'resume') {
    if (sensitiveRecord(previous) || sensitiveRecord({ notes: '', snapshot })) {
      throw new Error('交接含疑似機密，請在本機核對並去識別化');
    }
    const changed = old.fingerprint !== snapshot.fingerprint;
    console.log(JSON.stringify({ changed, current: snapshot, previous }, null, 2));
    if (changed) process.exitCode = 1;
    return;
  }
  if (old && ['repository', 'worktree', 'branch'].some(key => old[key] !== snapshot[key])) {
    throw new Error('交接屬於不同分支或工作樹，請先回原位置處理');
  }
  if (op === 'close' || op === 'archive') {
    if (dry) return console.log(JSON.stringify({ action: 'archive', dryRun: true }));
    const archive = path + '.archive-' + randomUUID();
    renameSync(path, archive);
    console.log(archive);
    return;
  }
  const notes = readSummary();
  const temp = path + '.' + randomUUID();
  const data = JSON.stringify({ version: 1, savedAt: new Date().toISOString(), snapshot, notes });
  if (Buffer.byteLength(data) > 256 * 1024) throw new Error('編碼後的交接檔超過 256 KiB，請精簡摘要');
  if (dry) return console.log(JSON.stringify({ action: 'import', dryRun: true }));
  if (previous) {
    writeNew(temp, data);
    try { renameSync(temp, path); }
    catch (error) { unlinkSync(temp); throw error; }
  } else {
    writeNew(path, data);
  }
  console.log(path);
}

rejectDirectEntry(import.meta, 'session-handoff');

/** 由統一 CLI 呼叫，保留工具原有的輸出和結束碼。 */
export function runCommand() {
  try {
    main(process.argv[2]);
  } catch (error) {
    console.error(error instanceof SyntaxError || error.code || error.status != null ? '請核對 Git 狀態、技能安裝及交接檔權限與格式' : error.message);
    process.exitCode = 2;
  }
}
