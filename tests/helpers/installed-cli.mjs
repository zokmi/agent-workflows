import { cpSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 在測試專用的技能副本旁放置同版本 CLI，模擬完整插件佈局。 */
export function installedCli(skills) {
  const root = dirname(skills);
  const target = join(root, 'bin');
  if (!existsSync(target)) {
    cpSync(fileURLToPath(new URL('../../bin/', import.meta.url)), target, { recursive: true });
    cpSync(fileURLToPath(new URL('../../package.json', import.meta.url)), join(root, 'package.json'));
  }
  return join(target, 'agent-workflows.mjs');
}
