#!/usr/bin/env node
// @ts-check

import { rejectDirectEntry } from '../../agent-roster/lib/cli-entry.mjs';
rejectDirectEntry(import.meta, 'coding-style');

/** 由統一 CLI 呼叫，保留工具原有的輸出和結束碼。 */
export async function runCommand() {
  try {
    process.exitCode = await runCli(process.argv.slice(2));
  } catch (error) {
    console.error('無法啟動 coding-style：' + String(error).replace(/[\x00-\x1f\x7f-\x9f]/g, ' '));
    process.exitCode = 2;
  }
}

/** @typedef {import('../lib/config-loader.mjs').EffectiveConfig} Config */
/** @typedef {import('../lib/reporter.mjs').CheckResult} CheckResult */
/** @typedef {import('../lib/sync-config.mjs').SyncEntry} SyncEntry */
/** @typedef {import('../lib/schema.mjs').CSharpNamingRule} CSharpRule */

/** Node 版本符合後才載入核心，執行命令並設定退出碼。 @param {string[]} argv */
async function runCli(argv) {
  const { closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } = await import('node:fs');
  const { homedir } = await import('node:os');
  const { dirname, join, parse, relative, resolve, sep } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { randomUUID } = await import('node:crypto');
  const { createInterface } = await import('node:readline');
  const { loadConfig } = await import('../lib/config-loader.mjs');
  const { isWithin, scopedFile } = await import('../lib/formatter.mjs');
  const { changedPaths, gitRoot } = await import('../lib/git.mjs');
  const { isExcluded } = await import('../lib/glob.mjs');
  const { checkNaming } = await import('../lib/light-checker.mjs');
  const { lintDotnet, lintEslint } = await import('../lib/lint-tools.mjs');
  const { scanProject } = await import('../lib/project-scan.mjs');
  const { summarize } = await import('../lib/reporter.mjs');
  const { runTool } = await import('../lib/runner.mjs');
  const { validateLayer } = await import('../lib/schema.mjs');
  const { planSync } = await import('../lib/sync-config.mjs');
  const { parseFrontmatter } = await import('../lib/yaml-subset.mjs');

  const [command, ...args] = argv;
  const defaultFile = fileURLToPath(new URL('../references/default-coding-style.md', import.meta.url));
  const cwd = realpathSync.native(process.cwd());
  const override = process.env.CODING_STYLE_USER_FILE;
  const userFile = override ? resolve(cwd, override) : join(realpathSync.native(homedir()), '.config', 'agent-workflows', 'coding-style.md');
  const usage = '用法：agent-workflows coding-style init | status | check [檔案…] [--full] [--json] | sync [--check|--dry-run] | project-init-scan';
  /** @type {{files: string[], full: boolean, json: boolean}} */
  const options = { files: [], full: false, json: command === 'check' && args.slice(0, args.includes('--') ? args.indexOf('--') : args.length).includes('--json') };
  /** @type {CheckResult & {mode: Config['mode']|null}} */
  const result = { mode: null, files: [], diagnostics: [], notices: [] };

  /** 清除終端控制字元。 @param {string} value */
  function display(value) {
    return value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
  }

  /** 確認使用中的路徑每一層皆為一般目錄，且目標缺少或為一般檔案。 @param {string} root @param {string} target */
  function verifyWritePath(root, target) {
    if (root === target || !isWithin(root, target)) throw new Error('寫入路徑超出核對過的目錄：' + target);
    const segments = relative(root, target).split(sep);
    let candidate = root;
    for (const [index, name] of segments.entries()) {
      candidate = join(candidate, name);
      const stat = lstatSync(candidate, { throwIfNoEntry: false });
      if (!stat) return false;
      if (stat.isSymbolicLink() || !(index === segments.length - 1 ? stat.isFile() : stat.isDirectory())) {
        throw new Error('寫入路徑包含連結或型態不符：' + candidate);
      }
    }
    return true;
  }

  /**
   * 驗證所有目標與原始位元組，將暫存檔寫在各自的目標目錄，再逐檔原子替換。
   * @param {string} root
   * @param {{target:string,current:Buffer|null,expected:Buffer}[]} entries
   */
  function writeChecked(root, entries) {
    /** 確認檔案原始內容仍與規劃時一致。 @param {(typeof entries)[number]} entry */
    function confirm({ target, current }) {
      const exists = verifyWritePath(root, target);
      if (exists ? !current?.equals(readFileSync(target)) : current !== null) {
        throw new Error('檔案已變動，請重新執行：' + target);
      }
    }
    entries.forEach(confirm);
    /** @type {{entry:(typeof entries)[number], file:string}[]} */
    const temporary = [];
    try {
      for (const entry of entries) {
        mkdirSync(dirname(entry.target), { recursive: true });
        confirm(entry);
        const file = join(dirname(entry.target), '.coding-style-' + randomUUID() + '.tmp');
        const handle = openSync(file, 'wx', (lstatSync(entry.target, { throwIfNoEntry: false })?.mode ?? 0o644) & 0o777);
        temporary.push({ entry, file });
        try {
          writeFileSync(handle, entry.expected);
        } finally {
          closeSync(handle);
        }
      }
      for (const { entry, file } of temporary) {
        confirm(entry);
        renameSync(file, entry.target);
      }
    } finally {
      for (const { file } of temporary) {
        if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) unlinkSync(file);
      }
    }
  }

  /**
   * 只改動問答指定的設定，保留原文、註解、其他規則及換行格式。
   * @param {string} text
   * @param {'warning'|'error'|''} severity
   * @param {string} prefix
   */
  function updatePersonal(text, severity, prefix) {
    const parsed = parseFrontmatter(text, userFile);
    const personal = validateLayer(parsed, userFile);
    if (!severity && !prefix) return text;
    const fallback = validateLayer(parseFrontmatter(readFileSync(defaultFile, 'utf8'), defaultFile), defaultFile);
    const rules = personal.csharp?.naming ?? [];
    const lineBreaks = text.match(/\r?\n/g) ?? [];
    const lines = text.split(/\r?\n/);
    /** @type {Map<number, string[]>} */
    const inserts = new Map();
    /** 加入指定實體行之後的資料。 @param {number} at @param {string[]} content */
    function insert(at, content) {
      inserts.set(at, [...(inserts.get(at) ?? []), ...content]);
    }
    /** 判定可透過問答更新的私有欄位規則。 @param {CSharpRule} rule */
    function privateField(rule) {
      return rule.symbols.kinds.join() === 'field' && rule.symbols.accessibilities?.join() === 'private' &&
        !rule.symbols.modifiers?.length;
    }
    /** 替換純量值並保留行尾註解。 @param {number} at @param {string} field @param {string} value */
    function replace(at, field, value) {
      const fieldStart = lines[at - 1].indexOf(field + ':') + field.length + 1;
      const previous = lines[at - 1].slice(fieldStart);
      const comment = /^(?:\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^#]*?))(\s+#.*)$/.exec(previous)?.[1] ??
        (/^\s+#/.test(previous) ? previous : '');
      lines[at - 1] = lines[at - 1].slice(0, fieldStart) + (value ? ' ' + value : '') + comment;
    }
    /** @type {CSharpRule[]} */
    const additions = [];
    if (severity && rules.length === 0) additions.push(...(fallback.csharp?.naming ?? []));
    if (prefix && !rules.some(privateField) && !additions.some(privateField)) {
      additions.push({ symbols: { kinds: ['field'], accessibilities: ['private'] }, style: 'camel_case' });
    }
    for (const [index, rule] of rules.entries()) {
      const base = 'csharp.naming[' + index + ']';
      const style = parsed.locations.get(base + '.style');
      if (!style) throw new Error('無法定位個人規範中的 C# 命名樣式。');
      const changes = { severity, prefix: prefix && privateField(rule) ? JSON.stringify(prefix === '-' ? '' : prefix) : '' };
      for (const [field, value] of Object.entries(changes)) {
        if (!value) continue;
        const line = parsed.locations.get(base + '.' + field);
        if (line) replace(line, field, value);
        else insert(style, ['      ' + field + ': ' + value]);
      }
    }
    if (additions.length) {
      const naming = parsed.locations.get('csharp.naming');
      const csharp = parsed.locations.get('csharp');
      const content = [];
      if (naming && rules.length === 0) replace(naming, 'naming', '');
      if (!csharp) content.push('csharp:');
      if (!naming) content.push('  naming:');
      for (const rule of additions) {
        content.push('    - symbols:', '        kinds: ' + JSON.stringify(rule.symbols.kinds));
        if (rule.symbols.accessibilities) content.push('        accessibilities: ' + JSON.stringify(rule.symbols.accessibilities));
        if (rule.symbols.modifiers) content.push('        modifiers: ' + JSON.stringify(rule.symbols.modifiers));
        content.push('      style: ' + rule.style);
        if (severity || rule.severity) content.push('      severity: ' + (severity || rule.severity));
        const updatedPrefix = prefix && privateField(rule) ? prefix === '-' ? '' : prefix : rule.prefix;
        if (updatedPrefix !== undefined) content.push('      prefix: ' + JSON.stringify(updatedPrefix));
        if (rule.suffix) content.push('      suffix: ' + JSON.stringify(rule.suffix));
      }
      insert(naming ?? csharp ?? 1, content);
    }
    const updated = lines.map((line, index) => {
      const end = lineBreaks[index] ?? '';
      const added = inserts.get(index + 1) ?? [];
      return line + end + added.map(content => content + end).join('');
    }).join('');
    validateLayer(parseFrontmatter(updated, userFile), userFile);
    return updated;
  }

  /** 問答建立或更新個人規範，只有在明確同意後寫入。 */
  async function init() {
    const root = override ? parse(userFile).root : realpathSync.native(homedir());
    const current = verifyWritePath(root, userFile) ? readFileSync(userFile) : null;
    const input = createInterface({ input: process.stdin, output: process.stdout });
    const answers = input[Symbol.asyncIterator]();
    /** 顯示問題並依序取得互動或導管輸入。 @param {string} question */
    async function ask(question) {
      console.log(question);
      const answer = await answers.next();
      return answer.done ? null : answer.value.trim();
    }
    try {
      const consent = await ask((current ? '更新' : '建立') + '個人規範 ' + display(userFile) + '？[y/N]');
      if (!consent || !/^(?:y|yes|是)$/i.test(consent)) {
        console.log('已取消。');
        return 0;
      }
      const severity = await ask('C# 命名嚴重度（warning/error，空白沿用）');
      if (severity !== null && !['', 'warning', 'error'].includes(severity)) throw new Error('請輸入 warning 或 error。');
      const prefix = await ask('C# 私有欄位前綴（空白沿用，- 表示移除）');
      if (prefix && !/^(?:-|[a-zA-Z_][a-zA-Z_0-9]*)$/.test(prefix)) throw new Error('欄位前綴限英文字母、數字與底線，且首字不可為數字。');
      const original = (current ?? readFileSync(defaultFile)).toString('utf8');
      const expected = Buffer.from(updatePersonal(original, severity === 'warning' || severity === 'error' ? severity : '', prefix ?? ''));
      if (current?.equals(expected)) {
        console.log('個人規範內容相同。');
      } else {
        writeChecked(root, [{ target: userFile, current, expected }]);
        console.log('已儲存個人規範。');
      }
      return 0;
    } finally {
      input.close();
    }
  }

  /** 列出 Git 已追蹤與未忽略檔案。盤點時另取忽略目錄摘要。 @param {string} root @param {boolean} ignored */
  function worktreeFiles(root, ignored = false) {
    const flags = ignored ? ['--others', '--ignored', '--directory'] : ['--cached', '--others'];
    const output = runTool('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', 'ls-files', '-z',
      '--exclude-standard', ...flags], { cwd: root, env: { GIT_OPTIONAL_LOCKS: '0' } });
    if (output.outcome !== 'exited' || output.exitCode !== 0) throw new Error('無法列出 Git 工作目錄的檔案。');
    const list = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(output.stdout);
    if (list && !list.endsWith('\0')) throw new Error('Git 檔案清單格式有誤。');
    return list.split('\0').filter(path => path && (sep === '\\' || !path.includes('\\')));
  }

  /** 從工作目錄規劃所有同步項目，與提交閘門的索引來源分開。 @param {string} root @param {Config} config */
  function syncPlan(root, config) {
    return planSync({ root, config, files: {
      paths: worktreeFiles(root).filter(path => /^eslint\.config\.(?:[cm]?[jt]s)$/.test(path.split('/').at(-1) ?? '') && scopedFile(root, path)),
      read(path) {
        const target = resolve(root, path);
        return verifyWritePath(root, target) ? readFileSync(target) : null;
      },
    } });
  }

  /** 顯示同步狀態及所需的 ESLint 匯入範例。 @param {SyncEntry[]} entries */
  function showSync(entries) {
    const captions = { missing: '缺少', changed: '需更新', unchanged: '已同步' };
    for (const item of entries) {
      console.log(display(item.path) + '　' + captions[item.status]);
      if (item.eslintImport) console.log(item.eslintImport);
    }
  }

  /** 解析 check 參數，保留 -- 後所有明確指定的路徑。 */
  function parseCheck() {
    let literal = false;
    for (const arg of args) {
      if (literal || !arg.startsWith('-')) options.files.push(arg);
      else if (arg === '--') literal = true;
      else if (arg === '--full') options.full = true;
      else if (arg !== '--json') throw new Error('無法辨識 check 參數：' + arg + '。' + usage);
    }
  }

  /** 顯示人可讀或結構化的檢查結果。 */
  function emitCheck() {
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else {
      const detail = summarize(result);
      console.log(detail || '沒有需要檢查的檔案。');
    }
  }

  /**
   * 解析明確指定的檔案；Windows 短檔名可對應至同一工作根。
   * @param {string} root
   * @param {string} path
   */
  function explicitFile(root, path) {
    const input = resolve(cwd, path);
    const file = scopedFile(root, input);
    if (file || process.platform !== 'win32' || isWithin(root, input)) return file;
    const drive = parse(input).root;
    if (relative(parse(root).root, drive) !== '') return null;
    try {
      // 從根開始驗證每一節，避免先跟隨根外的連結。
      let entry = drive;
      for (const part of relative(drive, input).split(sep)) {
        entry = join(entry, part);
        if (lstatSync(entry).isSymbolicLink()) return null;
      }
      return scopedFile(root, realpathSync.native(input));
    } catch { return null; }
  }

  /** 收集並合併工作目錄版本的檢查結果。 @param {string|null} repo @param {Config} config */
  function check(repo, config) {
    const root = repo ?? cwd;
    result.mode = config.mode;
    if (!repo && !options.files.length) throw new Error('目前不在 Git 工作目錄，請指定檔案。' + usage);
    const selected = options.files.length ? options.files.map(path => {
      const file = explicitFile(root, path);
      if (!file || (sep === '/' && relative(root, file).includes('\\'))) {
        throw new Error('檔案不存在、無法使用或超出工作根：' + path);
      }
      return relative(root, file).split(sep).join('/');
    }) : changedPaths(root).filter(path => sep === '\\' || !path.includes('\\'));
    result.files = [...new Set(selected)].sort();
    /** @type {Map<string, CheckResult['diagnostics'][number]>} */
    const found = new Map();
    /** 將兩個來源的 TypeScript 命名規則在同一個位置合併。 @param {CheckResult['diagnostics'][number]} item */
    function collect(item) {
      const naming = /(?:^|\/)naming-convention$/.test(item.rule) ||
        (typeof item.source === 'object' && /\.[cm]?tsx?$/i.test(item.path));
      const key = JSON.stringify([item.path, item.line, item.column, naming ? 'typescript/naming' : item.rule]);
      const prior = found.get(key);
      if (!prior || item.severity === 'error' || (prior.severity === 'warning' && naming && item.source === 'ESLint')) found.set(key, item);
    }
    for (const path of result.files) {
      if (!/\.(?:cs|[cm]?tsx?)$/i.test(path)) continue;
      const file = scopedFile(root, path);
      if (file) checkNaming({ path, text: readFileSync(file, 'utf8'), config }).forEach(collect);
    }
    if (config.mode === 'project') {
      const lint = lintEslint({ root, files: result.files.filter(path => !isExcluded(path, 'typescript', config)) });
      lint.diagnostics.forEach(collect);
      result.notices.push(...lint.notices);
    }
    if (config.mode === 'project' && options.full) {
      const lint = lintDotnet({ root, files: result.files.filter(path => !isExcluded(path, 'csharp', config)) });
      lint.diagnostics.forEach(collect);
      result.notices.push(...lint.notices);
    }
    result.diagnostics = [...found.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 :
      a.line - b.line || a.column - b.column || (a.rule < b.rule ? -1 : Number(a.rule > b.rule)));
    result.notices = [...new Set(result.notices)];
    emitCheck();
    return result.diagnostics.some(item => item.severity === 'error') ? 1 : 0;
  }

  try {
    if (!command || command === '--help' || command === '-h') {
      console.log(usage);
      return 0;
    }
    if (!['init', 'status', 'check', 'sync', 'project-init-scan'].includes(command)) throw new Error(usage);
    if (command === 'check') parseCheck();
    else if (command === 'sync' ? args.length > 1 || (args.length === 1 && !['--check', '--dry-run'].includes(args[0])) : args.length) {
      throw new Error(usage);
    }
    if (command === 'init') return await init();
    const detected = gitRoot(cwd);
    const root = detected && realpathSync.native(detected);
    if (command === 'project-init-scan') {
      if (!root) throw new Error('請在 Git 工作目錄執行專案盤點。');
      console.log(JSON.stringify(scanProject({ root, files: worktreeFiles(root), ignored: worktreeFiles(root, true) }), null, 2));
      return 0;
    }
    const config = loadConfig({ root, defaultFile, userFile });
    if (command === 'check') return check(root, config);
    if (command === 'status') {
      console.log('模式　' + (config.mode === 'project' ? '專案' : '通用'));
      const names = { default: '內建', user: '個人', project: '專案' };
      for (const layer of /** @type {(keyof typeof names)[]} */ (Object.keys(names))) {
        const { file, exists } = config.layers[layer];
        console.log(names[layer] + '　' + (exists ? '已找到' : '未找到') + (file ? '　' + display(file) : ''));
      }
      const languages = /** @type {const} */ (['csharp', 'typescript']);
      for (const language of languages) {
        for (const rule of config[language].rules) {
          console.log((language === 'csharp' ? 'C#' : 'TypeScript') + '　' + display(rule.key) +
            '　' + names[rule.source.layer] + '　' + display(rule.source.file) + ':' + rule.source.line);
        }
      }
      if (root && config.mode === 'project') showSync(syncPlan(root, config));
      else console.log('同步　沒有專案規範。');
      return 0;
    }
    if (!root || config.mode !== 'project') {
      console.log('沒有專案規範 docs/coding-style.md，已略過同步。');
      return 0;
    }
    const entries = syncPlan(root, config);
    const pending = entries.filter(item => item.status !== 'unchanged');
    if (args[0] === '--check' || args[0] === '--dry-run') {
      showSync(entries);
      return args[0] === '--check' && pending.length ? 1 : 0;
    }
    writeChecked(root, pending.map(item => ({ ...item, target: resolve(root, item.path) })));
    showSync(entries.map(item => ({ ...item, status: 'unchanged' })));
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json) {
      result.notices.push(message);
      emitCheck();
    } else {
      console.error(display(message));
    }
    return 2;
  }
}
