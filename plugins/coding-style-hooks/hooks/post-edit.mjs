// @ts-check
import { readFileSync, realpathSync } from 'node:fs';
import { hookLines } from '../vendor/core/reporter.mjs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @typedef {typeof import('../vendor/core/runner.mjs').runTool} Run */
/** @typedef {{stdout?: {hookSpecificOutput: {hookEventName: 'PostToolUse', additionalContext: string}}, stderr: string[]}} HookResult */
const tools = new Set(['Edit', 'Write', 'MultiEdit']);
const prettierFiles = /\.(?:[cm]?[jt]sx?|html|scss|css|less|json|md|ya?ml)$/i;
const generated = /(?:^|[\\/])(?:\.git|\.angular|node_modules|obj|bin|dist|coverage)(?:[\\/]|$)|(?:\.g\.i\.cs|\.g\.cs|\.designer\.cs|\.generated\.(?:cs|ts)|\.d\.ts)$|(?:^|[\\/])eslint\.naming\.generated\.js$/i;

/** 確認未知輸入是可讀欄位的物件。 @param {unknown} value @returns {Record<string, unknown>} */
function fields(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? /** @type {Record<string, unknown>} */ (value) : {};
}

/** 將行尾格式統一，保留工具回傳的行位置。 @param {string} text */
function sourceLines(text) {
  return text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
}

/**
 * 驗證非 Git 事件的變更證據與目前檔案一致，避免用過期的工具位置檢查既存宣告。
 * @param {Record<string, unknown>} event
 * @param {Record<string, unknown>} input
 * @param {string[]} before 排版前的行。
 * @param {string[]} after 排版後的行。
 * @returns {Set<number>|undefined}
 */
function eventLines(event, input, before, after) {
  const response = fields(event.tool_response);
  if (event.tool_name === 'Write' && response.type === 'create' && typeof input.content === 'string' &&
      sourceLines(input.content).join('\n') === before.join('\n')) {
    return new Set(after.map((_, index) => index + 1));
  }
  if (!Array.isArray(response.structuredPatch) || !response.structuredPatch.length) return undefined;
  const changed = new Set();
  for (const entry of response.structuredPatch) {
    const { newStart, newLines, lines } = fields(entry);
    if (typeof newStart !== 'number' || !Number.isSafeInteger(newStart) || newStart < 0 ||
        typeof newLines !== 'number' || !Number.isSafeInteger(newLines) || newLines < 0 || !Array.isArray(lines)) return undefined;
    let line = newStart;
    for (const patchLine of lines) {
      if (typeof patchLine !== 'string') return undefined;
      const prefix = patchLine[0];
      if (prefix === '-' || patchLine === '\\ No newline at end of file') continue;
      if (prefix !== '+' && prefix !== ' ') return undefined;
      const content = patchLine.slice(1).replace(/\r$/, '');
      if (content !== before[line - 1] || content.trim() !== after[line - 1]?.trim()) return undefined;
      if (prefix === '+') changed.add(line);
      line++;
    }
    if (line - newStart !== newLines) return undefined;
  }
  return changed;
}

/**
 * 以 Git 的單檔差異找出最終工作檔中新增或修改的行。
 * @param {string} root
 * @param {string} path 根目錄相對路徑。
 * @param {number} length 目前檔案行數。
 * @param {Run} run
 * @returns {Set<number>|undefined}
 */
function gitLines(root, path, length, run) {
  /** @param {string[]} args 直接交給 Git 的參數。 */
  const git = (args) => run('git', ['--no-replace-objects', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
    cwd: root, env: { LC_ALL: 'C', LANGUAGE: 'C', GIT_OPTIONAL_LOCKS: '0' }, timeoutMs: 5_000,
  });
  const head = git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (head.outcome !== 'exited' || ![0, 1].includes(head.exitCode ?? -1)) return undefined;
  const baseline = head.exitCode === 0 ? head.stdout.toString().trim() : null;
  if (baseline && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseline)) return undefined;
  const diff = git(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames',
    '--unified=0', ...(baseline ? [baseline] : []), '--', path]);
  if (diff.outcome !== 'exited' || diff.exitCode !== 0) return undefined;
  const output = diff.stdout.toString();
  if (!baseline || !output) {
    const status = git(['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', path]);
    if (status.outcome !== 'exited' || status.exitCode !== 0) return undefined;
    const record = status.stdout.toString();
    if (record === '?? ' + path + '\0' || (!baseline && /^A[ M] /.test(record) && record.slice(3) === path + '\0')) {
      return new Set(Array.from({ length }, (_, index) => index + 1));
    }
  }
  const changed = new Set();
  const hunks = output.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm);
  for (const [, start, count = '1'] of hunks) {
    const from = Number(start), size = Number(count);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(size) || from + size - 1 > length) return undefined;
    for (let line = from; line < from + size; line++) changed.add(line);
  }
  return output && !changed.size && !/^@@ /m.test(output) ? undefined : changed;
}

/**
 * 格式化工具失敗時只記錄安全的狀態摘要。
 * @param {string} tool
 * @param {import('../vendor/core/runner.mjs').ToolResult} result
 */
function formatNotice(tool, result) {
  const detail = { missing: '缺少執行檔', timeout: '執行逾時', failed: '無法執行', exited: '結束碼 ' + result.exitCode };
  return tool + ' 未完成格式化（' + detail[result.outcome] + '）。';
}

/**
 * 執行編輯後的格式化與檢查。工具故障僅回傳診斷，讓原操作繼續。
 * @param {unknown} input Claude 工具事件。
 * @param {{run?: Run, launchDir?: string, defaultFile?: string, userFile?: string|null}} [options] 核心工具與規範位置。
 * @returns {Promise<HookResult>}
 */
export async function runPostEdit(input, options = {}) {
  const stderr = /** @type {string[]} */ ([]);
  const payload = fields(input);
  const toolInput = fields(payload.tool_input);
  const rawFile = fields(payload.tool_response).filePath ?? toolInput.file_path ?? toolInput.filePath;
  if (payload.hook_event_name !== 'PostToolUse' || typeof payload.tool_name !== 'string' ||
      !tools.has(payload.tool_name) || typeof payload.cwd !== 'string' || !isAbsolute(payload.cwd) ||
      typeof rawFile !== 'string' || !rawFile.trim() || rawFile.includes('\0') || payload.cwd.includes('\0')) return { stderr };
  const cwd = resolve(payload.cwd);
  let file = resolve(cwd, rawFile);
  const cs = extname(file).toLowerCase() === '.cs';
  if (generated.test(basename(file)) || (!cs && !prettierFiles.test(file))) return { stderr };

  let operation = '載入檢查工具';
  try {
    const [{ runTool }, { hookProjectScope }, { loadConfig }, { isExcluded, normalizeGlobPath }, { formatFile, scopedFile }] =
      await Promise.all([
        import('../vendor/core/runner.mjs'), import('../vendor/core/git.mjs'),
        import('../vendor/core/config-loader.mjs'), import('../vendor/core/glob.mjs'),
        import('../vendor/core/formatter.mjs'),
      ]);
    const baseRun = options.run ?? runTool;
    /** @type {Run} */
    const run = (exe, args, opts) => {
      const result = baseRun(exe, args, exe === 'git' ? { timeoutMs: 5_000, ...opts } : opts);
      if (exe === 'git' && result.outcome === 'missing') stderr.push('缺少 Git 執行檔，無法辨識 Git 工作目錄。');
      return result;
    };
    operation = '確認工作目錄與檔案範圍';
    const launch=options.launchDir??cwd;
    let realFile;
    try {realFile=realpathSync.native(file);} catch {return {stderr};}
    const scope = hookProjectScope(launch, cwd, dirname(file), run);
    if (scope) file = join(scope.target, basename(file));
    const aliased = relative(dirname(file), dirname(realFile)) !== '';
    if (!scope || !scopedFile(scope.root,file) || (aliased && !hookProjectScope(launch,cwd,dirname(realFile),run))) {
      if (stderr.length === 0) stderr.push('檔案或編輯位置超出啟動專案範圍，未執行外部工具。');
      return {stderr};
    }
    const {git,root}=scope;
    const path=normalizeGlobPath(relative(root,file));
    const targetPath = normalizeGlobPath(relative(realpathSync.native(root), realFile));
    if (generated.test(path) || generated.test(targetPath)) return { stderr };

    operation = '載入程式碼風格設定';
    const defaultFile = options.defaultFile ?? fileURLToPath(new URL('../vendor/references/default-coding-style.md', import.meta.url));
    const userFile = options.userFile === undefined
      ? process.env.CODING_STYLE_USER_FILE || join(homedir(), '.config', 'agent-workflows', 'coding-style.md')
      : options.userFile;
    const config = loadConfig({ root: git, defaultFile, userFile });
    const language = cs ? 'csharp' : 'typescript';
    if (isExcluded(path, language, config) || (targetPath !== path && isExcluded(targetPath, language, config))) return { stderr };

    operation = '格式化工作檔';
    const before = cs && !git ? sourceLines(readFileSync(file, 'utf8')) : [];
    const formatted = formatFile({ root, file, run });
    const tool = cs ? 'dotnet format whitespace' : 'Prettier';
    if (!formatted) stderr.push(cs ? '找不到可用的 ' + tool + '，未格式化工作檔。'
      : '找不到專案本機的 Prettier。依 coding-style project-init 安裝專案固定版本後即可格式化。');
    else if (formatted.outcome !== 'exited' || formatted.exitCode !== 0) stderr.push(formatNotice(tool, formatted));

    operation = '讀取格式化後的工作檔';
    if (!scopedFile(root, file) || realpathSync.native(file) !== realFile) return { stderr: [...stderr, '工作檔路徑已變更，未執行檢查。'] };
    const text = readFileSync(file, 'utf8');
    operation = '檢查工作檔';
    const [{ checkNaming }, { lintEslint }, { summarize }] = await Promise.all([
      import('../vendor/core/light-checker.mjs'), import('../vendor/core/lint-tools.mjs'), import('../vendor/core/reporter.mjs'),
    ]);
    /** @type {import('../vendor/core/light-checker.mjs').Diagnostic[]} */
    let diagnostics = [];
    if (cs) {
      const after = sourceLines(text);
      const lines = git ? gitLines(git, path, after.length, run) : eventLines(payload, toolInput, before, after);
      if (lines) diagnostics = checkNaming({ path, text, config, lines });
      else stderr.push('無法確認 C# 的新增或修改行，未檢查命名。');
    } else if (config.mode === 'project' && /\.(?:[cm]?[jt]sx?|html)$/i.test(file)) {
      const report = lintEslint({ root, files: [file], run, cacheLocation: join(root, '.eslintcache') });
      diagnostics = report.diagnostics;
      stderr.push(...hookLines(report.notices));
    } else {
      diagnostics = checkNaming({ path, text, config });
    }
    return diagnostics.length
      ? { stdout: { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: hookLines(summarize({ files: [path], diagnostics, notices: [] }, 20).split('\n')).join('\n') } }, stderr:hookLines(stderr) }
      : { stderr:hookLines(stderr) };
  } catch (error) {
    const safeGitError = error instanceof Error && /^Git rev-parse 執行失敗（[^\r\n]+）。$/.test(error.message);
    stderr.push(safeGitError ? error.message : operation + '失敗，未完成編輯後檢查。');
    return { stderr };
  }
}

/** 由標準輸入接收單筆事件，將模型提示與工具失敗分流。 */
async function main() {
  if (Number(process.versions.node.split('.')[0]) < 20) {
    process.stderr.write('程式碼風格 hook 需要 Node.js 20 或更新版本。\n');
    return;
  }
  if (!process.argv[2] || !isAbsolute(process.argv[2])) {
    process.stderr.write('缺少啟動專案範圍，未執行自動檢查。\n');
    return;
  }
  let payload;
  try {
    payload = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    return;
  }
  const result = await runPostEdit(payload,{launchDir:process.argv[2]});
  if (result.stderr.length > 0) process.stderr.write(result.stderr.join('\n') + '\n');
  if (result.stdout) process.stdout.write(JSON.stringify(result.stdout) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
