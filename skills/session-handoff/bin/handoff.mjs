import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 在目前 worktree 的私有 Git 目錄讀取交接，拒絕連結及無法辨識的資料。 */
function readRecord(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024) throw new Error('交接檔類型或大小異常');
  const record = JSON.parse(readFileSync(path, 'utf8'));
  if (record.version !== 1 || !record.snapshot?.branch || typeof record.notes !== 'string') throw new Error('交接檔格式不符');
  return record;
}

/** 保存使用者提供的摘要、比對目前候選，或將交接重新命名封存。 */
function main(op) {
  if (process.argv.length !== 3 || !['save', 'resume', 'close'].includes(op)) throw new Error('請指定 save、resume 或 close');
  const dir = execFileSync('git', ['-C', process.cwd(), 'rev-parse', '--absolute-git-dir'],
    { cwd: homedir(), encoding: 'utf8', stdio: 'pipe' }).trimEnd();
  const path = join(dir, 'agent-workflows-handoff.json');
  const previous = readRecord(path);
  if (!previous && op !== 'save') throw new Error('目前沒有交接紀錄');
  const cli = fileURLToPath(new URL('../../delivery-review/bin/candidate.mjs', import.meta.url));
  const snapshot = JSON.parse(execFileSync(process.execPath, [cli, 'HEAD'], { encoding: 'utf8', stdio: 'pipe' }));
  if (!/^[a-f0-9]{64}$/.test(snapshot.fingerprint)) throw new Error('無法識別候選');
  const old = previous?.snapshot;
  if (op === 'resume') {
    const changed = old.fingerprint !== snapshot.fingerprint;
    console.log(JSON.stringify({ changed, current: snapshot, previous }, null, 2));
    if (changed) process.exitCode = 1;
    return;
  }
  if (old && ['repository', 'worktree', 'branch'].some(key => old[key] !== snapshot[key])) {
    throw new Error('交接屬於不同分支或工作樹，請先回原位置處理');
  }
  if (op === 'close') {
    const archive = path + '.archive-' + randomUUID();
    renameSync(path, archive);
    console.log(archive);
    return;
  }
  if (process.stdin.isTTY) throw new Error('請由標準輸入提供已去識別化摘要');
  const notes = readFileSync(0, 'utf8').trim();
  if (!notes || Buffer.byteLength(notes) > 65536) throw new Error('摘要不可空白或超過 64 KiB');
  const temp = path + '.' + randomUUID();
  const data = JSON.stringify({ version: 1, savedAt: new Date().toISOString(), snapshot, notes });
  if (Buffer.byteLength(data) > 256 * 1024) throw new Error('編碼後的交接檔超過 256 KiB，請精簡摘要');
  writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
  renameSync(temp, path);
  console.log(path);
}

try {
  main(process.argv[2]);
} catch (error) {
  console.error(error instanceof SyntaxError || error.code || error.status != null ? '請核對 Git 狀態、技能安裝及交接檔權限與格式' : error.message);
  process.exitCode = 2;
}
