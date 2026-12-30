import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 舊入口直接啟動時顯示遷移指令。Node 20 以實體路徑識別連結和別名。 */
export function rejectDirectEntry(meta, name) {
  const entry = process.argv[1];
  const direct = meta.main ?? (entry && entry !== '-' &&
    realpathSync.native(entry) === realpathSync.native(fileURLToPath(meta.url)));
  if (direct) {
    console.error('請改用 agent-workflows ' + name);
    process.exitCode = 2;
  }
}
