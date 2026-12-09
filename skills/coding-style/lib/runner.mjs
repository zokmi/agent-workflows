// @ts-check
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';

/**
 * @typedef {object} ToolOptions
 * @property {string} [cwd] 子程序的工作目錄。
 * @property {NodeJS.ProcessEnv} [env] 覆寫繼承的環境變數，值為 undefined 時移除該變數。
 * @property {number} [stdoutFd] 經呼叫方核對並開啟的暫存輸出檔描述元。
 * @property {Buffer} [input] 傳給標準輸入的原始位元組。
 * @property {number} [timeoutMs] 執行期限，單位為毫秒。
 * @property {number} [maxBuffer] 個別輸出串流的大小上限，單位為位元組。
 */

/**
 * @typedef {object} ToolResult
 * @property {number|null} exitCode 程序回傳的結束碼。
 * @property {Buffer} stdout 標準輸出的原始位元組。
 * @property {Buffer} stderr 標準錯誤的原始位元組，必要時附上執行錯誤。
 * @property {'exited'|'missing'|'timeout'|'failed'} outcome 程序的結束狀態。
 */

/**
 * 在指定環境直接執行外部工具，分別保留參數與原始輸出。
 * @param {string} executable 執行檔名稱或路徑。
 * @param {string[]} args 依序傳遞的參數。
 * @param {ToolOptions} [options] 環境、輸入及執行限制。
 * @returns {ToolResult} 程序執行結果。
 */
export function runTool(executable, args, options = {}) {
  const { cwd, env, input, timeoutMs = 60_000, maxBuffer = 32 * 1024 * 1024 } = options;
  try {
    // Windows 的環境變數名稱不分大小寫，合併時讓覆寫值優先。
    const toolEnv = env && Object.fromEntries(
      [...Object.entries(process.env), ...Object.entries(env)].map(([name, value]) => [
        process.platform === 'win32' ? name.toUpperCase() : name,
        value,
      ]),
    );
    const result = spawnSync(executable, args, {
      cwd,
      env: toolEnv,
      input,
      stdio: ['pipe',options.stdoutFd??'pipe','pipe'],
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer,
      shell: false,
      windowsHide: true,
    });
    const code = /** @type {NodeJS.ErrnoException|undefined} */ (result.error)?.code;
    const invalidCwd = code === 'ENOENT' && cwd !== undefined &&
      !statSync(cwd, { throwIfNoEntry: false })?.isDirectory();
    let outcome = /** @type {ToolResult['outcome']} */ ('failed');
    if (code === 'ENOENT' && !invalidCwd) outcome = 'missing';
    else if (code === 'ETIMEDOUT') outcome = 'timeout';
    else if (!result.error && result.status !== null) outcome = 'exited';
    const stderr = result.stderr?.length
      ? result.stderr
      : Buffer.from(invalidCwd
        ? '無法使用工具的工作目錄。'
        : result.error?.message ?? (result.signal ? `程序收到訊號 ${result.signal}。` : ''));
    return { exitCode: result.status, stdout: result.stdout ?? Buffer.alloc(0), stderr, outcome };
  } catch (error) {
    return {
      exitCode: null,
      stdout: Buffer.alloc(0),
      stderr: Buffer.from(`無法啟動工具。${error instanceof Error ? error.message : String(error)}`),
      outcome: 'failed',
    };
  }
}
