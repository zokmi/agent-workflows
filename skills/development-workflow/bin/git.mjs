import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';

/** 在受信任的目前倉庫讀取 Git 資料，保留檔名並隔離錯誤輸出。 */
export function git(...args) {
  return execFileSync('git', ['-C', process.cwd(), ...args], {
    cwd: homedir(), stdio: 'pipe', encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  }).replace(/\r?\n$/, '');
}
