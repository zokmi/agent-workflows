#!/usr/bin/env node
// @ts-check
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assertSafeDestination, installAgent } from '../lib/install.mjs';
import { sessionNames } from '../lib/review-routes.mjs';
import { readChecks } from '../lib/capabilities.mjs';
import { report, trend } from '../lib/report.mjs';
import { compare } from '../lib/compare.mjs';
import { detect } from '../lib/inventory.mjs';
import { updateRefs } from '../lib/update-refs.mjs';
import { agentName, inspect, parseMarker, planStatus, stamp, validate } from '../lib/marker.mjs';
import { audit, discoverFiles, pluginSkillDocs } from '../lib/workflow-audit.mjs';
import { rejectDirectEntry } from '../lib/cli-entry.mjs';

const usage = `用法：
  agent-workflows agent-roster update-refs [--agent claude|codex] [--project <根目錄>] [--home <家目錄>]
                           [--codex-plugins <JSON 或 ->] [--file <Markdown>…] [--no-auto] [--apply]
                           批次偵測已啟用插件與版本，檢查子代理、提示詞、自訂技能及參考文件的失效引用
  agent-workflows agent-roster update-refs --plugin <名稱> --version <新版> [--project <根目錄>] [--file <Markdown>…]
                           [--rename <舊技能=新技能>…] [--expect <Markdown=技能>…] [--apply]
                           [--agent claude|codex] [--home <家目錄>] [--no-auto]
                           依新版技能自動推斷引用，指定 --apply 才寫入
  agent-workflows agent-roster stamp <候選檔>              將內容雜湊寫入候選檔的管理標記
  agent-workflows agent-roster validate <候選檔…>          檢查名稱、佔位符、frontmatter 與蓋章狀態
  agent-workflows agent-roster status <候選檔> <目的地>    回報 WouldInstall／Unchanged／WouldUpdate／Newer／Conflict
  agent-workflows agent-roster install <候選檔> <目的地> [--overwrite]
                                           驗證並依狀態寫入；Conflict、Newer 需加 --overwrite 才寫入
  agent-workflows agent-roster inspect <檔案…>             以 JSON 列出每個檔案的 name、管理標記與狀態
  agent-workflows agent-roster trend <最早報告> <其後報告…> [--format json|markdown]
  agent-workflows agent-roster report <報告或 -> [--before <舊報告>] [--format json|markdown]
  agent-workflows agent-roster compare [--home <目錄>] [--project <目錄>] [--available <Codex 清單>] [--claude-available <Claude 清單>] [--codex-plugins <JSON>] [--memory <Markdown>… | --memory-index <JSON> --memory-root <目錄>] [--versions <JSON>] [--skill-checks <JSON>] [--reviewers <JSON>] [--review-checks <JSON> --claude-session-id <代號> --codex-session-id <代號>] [--hook-checks <JSON>] [--execution-checks <JSON>]
  agent-workflows agent-roster detect [--agent claude|codex] [--home <目錄>] [--project <目錄>]
                                           以 JSON 列出已安裝的插件、技能、子代理、指令與重複定義
  agent-workflows agent-roster audit [--agent claude|codex] [--home <目錄>] [--project <目錄>] [--available <檔案>] [--file <路徑>…]
                                           比對工作流文件的引用與已安裝項目；--available 為執行環境列出的
                                           技能與子代理名稱（每行或以逗號分隔），用來辨識內建項目

退出碼：0 成功或可寫入；1 驗證失敗，或狀態為 Newer、Conflict 而未寫入；2 用法或執行錯誤。`;

/** 讀取檔案；不存在時回傳 undefined，其他錯誤照常拋出。 @param {string} path */
function readOptional(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** 逐檔讀取並描述管理狀態；單一檔案讀取失敗時記錄錯誤，不中斷整批。 @param {string} file */
function describe(file) {
  try {
    const text = readOptional(file);
    if (text === undefined) return { file, exists: false };
    return { file, exists: true, name: agentName(text) ?? null, marker: parseMarker(text) ?? null, state: inspect(text) };
  } catch (error) {
    return { file, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 取得目前工作目錄的 Git 根目錄；不在 Git 專案內時回傳 undefined。
 * Windows 會先在啟動目錄搜尋執行檔，因此從可信的家目錄啟動，再以 -C 指定要查詢的目錄，避免執行專案內的 git.exe。
 */
function gitRoot() {
  const result = spawnSync('git', ['-C', process.cwd(), 'rev-parse', '--show-toplevel'], { encoding: 'utf8', cwd: homedir(), windowsHide: true });
  return result.status === 0 ? resolve(result.stdout.trim()) : undefined;
}

/** 避免 JSON 語法錯誤夾帶私人欄位。 */
function readRuntime(file) {
  try {
    return JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf8').replace(/^\uFEFF/, '')).installed;
  } catch {
    throw new Error('無法讀取 Codex 插件清單');
  }
}

/** 解析 detect 與 audit 共用的選項。 @param {string[]} args */
function scanOptions(args, comparison = false) {
  const { values } = parseArgs({ args, options: {
    ...(comparison ? { 'claude-available': { type: 'string' }, 'skill-checks': { type: 'string' }, reviewers: { type: 'string' }, 'review-checks': { type:'string' }, 'claude-session-id': { type:'string' }, 'codex-session-id': { type:'string' }, 'hook-checks': { type: 'string' }, 'execution-checks': { type:'string' }, versions: { type: 'string' }, 'codex-plugins': { type: 'string' }, 'memory-index': { type: 'string' }, 'memory-root': { type: 'string' }, memory: { type: 'string', multiple: true } } : {}),
    agent: { type: 'string', default: 'claude' }, home: { type: 'string' }, project: { type: 'string' },
    available: { type: 'string' }, file: { type: 'string', multiple: true },
  } });
  const { agent } = values;
  if (agent !== 'claude' && agent !== 'codex') throw new Error('--agent 必須為 claude 或 codex');
  const available = values.available ? sessionNames(readFileSync(values.available, 'utf8')) : undefined;
  const claudeAvailable = values['claude-available'] ? sessionNames(readFileSync(values['claude-available'], 'utf8')) : undefined;
  const runtime = values['codex-plugins'] ? readRuntime(values['codex-plugins']) : undefined;
  if (values['codex-plugins'] && !Array.isArray(runtime)) throw new Error('需要 codex plugin list --json 的 installed 清單');
  let versions;
  if (values.versions) {
    try { versions = JSON.parse(readFileSync(values.versions, 'utf8').replace(/^\uFEFF/, '')); }
    catch { throw new Error('版本證據無法讀取'); }
  }
  const skillChecks = values['skill-checks'] !== undefined ? readChecks(values['skill-checks']) : [];
  const reviewers = values.reviewers !== undefined ? readChecks(values.reviewers) : undefined;
  const reviewChecks = values['review-checks']!==undefined ? readChecks(values['review-checks']) : undefined;
  const sessionIds = {claude:values['claude-session-id'],codex:values['codex-session-id']};
  const memoryIndex = values['memory-index'], memoryRoot = values['memory-root'];
  if ((memoryIndex!==undefined || memoryRoot!==undefined) && (!memoryIndex || !memoryRoot || values.memory)) {
    throw new Error('記憶清單與根目錄須成對指定，不可混用 --memory');
  }
  const hookChecks = values['hook-checks'] !== undefined ? readChecks(values['hook-checks']) : [];
  const executionChecks = values['execution-checks']===undefined ? [] : readChecks(values['execution-checks']);
  return { executionChecks, reviewChecks, sessionIds, hookChecks, memoryIndex, memoryRoot, claudeAvailable, skillChecks, reviewers, versions, runtime, memory: values.memory, agent, home: resolve(values.home ?? homedir()), project: values.project ? resolve(values.project) : gitRoot(), available, extra: values.file ?? [] };
}

/** 執行子命令並回傳退出碼。 @param {string[]} argv */
function run(argv) {
  const [command, ...args] = argv;
  if (command === 'update-refs') {
    console.log(JSON.stringify(updateRefs(args, gitRoot() ?? process.cwd()), null, 2));
    return 0;
  }
  if (command === 'stamp' && args.length === 1) {
    writeFileSync(args[0], stamp(readFileSync(args[0], 'utf8')), 'utf8');
    console.log(`已蓋章：${args[0]}`);
    return 0;
  }
  if (command === 'validate' && args.length > 0) {
    let failed = false;
    for (const file of args) {
      const problems = validate(readFileSync(file, 'utf8'), basename(file));
      failed ||= problems.length > 0;
      console.log(problems.length ? `FAIL ${file}\n${problems.map((item) => `  - ${item}`).join('\n')}` : `PASS ${file}`);
    }
    return failed ? 1 : 0;
  }
  if (command === 'status' && args.length === 2) {
    assertSafeDestination(args[1]);
    const status = planStatus(readFileSync(args[0], 'utf8'), readOptional(args[1]));
    console.log(status);
    return status === 'Newer' || status === 'Conflict' ? 1 : 0;
  }
  if (command === 'install') {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { overwrite: { type: 'boolean' } } });
    if (positionals.length !== 2) {
      console.error(usage);
      return 2;
    }
    const { status, written } = installAgent(positionals[0], positionals[1], { overwrite: values.overwrite });
    console.log(`${status} ${written ? '已寫入' : '未寫入'}：${positionals[1]}`);
    return written || status === 'Unchanged' ? 0 : 1;
  }
  if (command === 'inspect' && args.length > 0) {
    console.log(JSON.stringify(args.map(describe), null, 2));
    return 0;
  }
  if (command === 'report' || command === 'trend') {
    console.log(command === 'trend' ? trend(args) : report(args));
    return 0;
  }
  if (command === 'compare') {
    if (args.some(arg => /^--(agent|file)(=|$)/.test(arg))) throw new Error('compare 同時檢查兩端，請勿指定 --agent 或 --file');
    console.log(JSON.stringify(compare(scanOptions(args, true)), null, 2));
    return 0;
  }
  if (command === 'detect') {
    const options = scanOptions(args);
    console.log(JSON.stringify({ agent: options.agent, home: options.home, project: options.project ?? null, ...detect(options) }, null, 2));
    return 0;
  }
  if (command === 'audit') {
    const options = scanOptions(args);
    const inventory = detect(options);
    const report = audit(inventory, discoverFiles(options), options.available, pluginSkillDocs(inventory));
    console.log(JSON.stringify({ agent: options.agent, home: options.home, project: options.project ?? null, ...report }, null, 2));
    return 0;
  }
  console.error(usage);
  return 2;
}

rejectDirectEntry(import.meta, 'agent-roster');

/** 由統一 CLI 呼叫，保留工具原有的輸出和結束碼。 */
export function runCommand() {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    console.error('agent-roster 執行失敗：' + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 2;
  }
}
