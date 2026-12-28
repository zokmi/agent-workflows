#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const commands = new Map([
  ['coding-style', ['coding-style/bin/coding-style.mjs', '檢查命名規範與產物']],
  ['workflow-config', ['workflow-config/bin/workflow-config.mjs', '比較與同步共用規範']],
  ['agent-roster', ['agent-roster/bin/agent-roster.mjs', '盤點技能與代理']],
  ['custom-skills', ['custom-skills/bin/custom-skills.mjs', '管理自訂技能']],
  ['delivery-review', ['delivery-review/bin/candidate.mjs', '固定交付候選與核對審查']],
  ['session-handoff', ['session-handoff/bin/handoff.mjs', '管理跨會話交接']],
  ['worktree', ['development-workflow/bin/worktree.mjs', '核對工作樹']],
  ['ci-watch', ['development-workflow/bin/ci-watch.mjs', '追蹤 CI 作業']],
  ['release-check', ['development-workflow/bin/release-check.mjs', '檢查發布進度']],
  ['cleanup-check', ['development-workflow/bin/cleanup-check.mjs', '核對舊版插件快取']],
  ['collect-packages', ['generating-third-party-package-report/scripts/collect_packages.py', '收集套件證據（需 Python 3）']],
]);

/** 只搜尋 PATH 的絕對目錄，避免 Windows 優先執行受測專案裡的同名檔。 */
function findPython() {
  const windows = process.platform === 'win32';
  const paths = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute);
  for (const name of windows ? ['python3.exe', 'python.exe', 'py.exe'] : ['python3', 'python']) {
    for (const dir of paths) {
      const executable = join(dir, name);
      if (!existsSync(executable)) continue;
      const args = name === 'py.exe' ? ['-3', '-I'] : ['-I'];
      const probe = spawnSync(executable, [...args, '-c', 'import sys; sys.exit(sys.version_info.major != 3)'],
        { stdio: 'ignore', timeout: 5000 });
      if (probe.status === 0) return [executable, ...args];
    }
  }
}

/** 只解析首個參數，其餘交由原工具處理。 */
function main([name, ...args]) {
  if (name === undefined || name === '--help' || name === '-h') {
    console.log('用法：agent-workflows <指令> [參數…] 或 agent-workflows --version\n');
    for (const [key, [, description]] of commands) console.log('  ' + key.padEnd(20) + description);
    return 0;
  }
  if (name === '--version' || name === '-v') {
    console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
    return 0;
  }
  const command = commands.get(name);
  if (!command) {
    console.error('未知指令，請執行 agent-workflows --help 查看用法。');
    return 2;
  }
  const script = fileURLToPath(new URL('../skills/' + command[0], import.meta.url));
  const runtime = name === 'collect-packages' ? findPython() : [process.execPath];
  if (!runtime) {
    console.error('找不到可執行的 Python 3，請安裝並加入 PATH。');
    return 2;
  }
  const [executable, ...flags] = runtime;
  const result = spawnSync(executable, [...flags, script, ...args], { stdio: 'inherit' });
  if (result.error) console.error('無法啟動工具：' + result.error.message);
  if (result.signal) process.kill(process.pid, result.signal);
  return result.status ?? 2;
}

process.exitCode = main(process.argv.slice(2));
