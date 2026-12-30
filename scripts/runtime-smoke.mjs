import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));

/** 僅接受直接命令或常見的單一 shell 包裝。 */
function exactCommand(actual, command) {
  if (actual === command) return true;
  const wrapper = /^(?:"[^"\r\n]*[\\/](?:pwsh|powershell)\.exe" -Command |(?:\/[\w.-]+)*\/(?:bash|sh|zsh) -l?c )(['"])([^\r\n]+)\1$/i;
  return wrapper.exec(actual)?.[2] === command;
}

/** 比對實際子程序的 JSON，而非會話最終文字。 */
export function verifyTrace(agent, rows, command, expected) {
  const matches = output => {
    try { return JSON.stringify(JSON.parse(output)) === JSON.stringify(JSON.parse(expected)); }
    catch { return false; }
  };
  if (agent === 'codex') {
    const calls = rows.filter(row => row?.item?.type === 'command_execution');
    const started = calls.filter(row => row.type === 'item.started');
    const completed = calls.filter(row => row.type === 'item.completed');
    const item = completed[0]?.item;
    return completed.length === 1 && started.length <= 1 && calls.length === started.length + 1 &&
      calls.every(row => row.item.id === item.id && exactCommand(row.item.command,command)) &&
      item.exit_code === 0 && matches(item.aggregated_output);
  }
  if (agent !== 'claude') return false;
  let id, verified = false;
  for (const row of rows) {
    if (!Array.isArray(row?.message?.content)) continue;
    for (const block of row.message.content) {
      if (row.type === 'assistant' && block.type === 'tool_use' && block.name === 'Bash') {
        if (id || !block.id || block.input?.command !== command) return false;
        id = block.id;
      }
      if (row.type === 'user' && block.type === 'tool_result' && id && id === block.tool_use_id) {
        if (verified || block.is_error) return false;
        verified = matches(Array.isArray(block.content) ? block.content.map(part => part.text).join('') : block.content);
        if (!verified) return false;
      }
    }
  }
  return verified;
}

/** 僅使用 CLI 本機登入，排除專案機密、啟動參數與桌面版 Core 的套件身分。 */
export function probeEnv(env) {
  const keys = new Set(['HOME','USER','USERPROFILE','USERNAME','APPDATA','LOCALAPPDATA','PROGRAMDATA',
    'SYSTEMROOT','WINDIR','SYSTEMDRIVE','COMSPEC','PATH','PATHEXT','PROGRAMFILES','PROGRAMFILES(X86)',
    'TEMP','TMP','TMPDIR','LANG','LC_ALL','TERM','SHELL','CLAUDE_CODE_GIT_BASH_PATH']);
  return Object.fromEntries(Object.entries(env).filter(([key]) => keys.has(key.toUpperCase())));
}

/** 只複製受測技能的說明和程式。隨機命令僅出現在測試副本，原始碼與已安裝插件保持不變。 */
export function probe(agent, live) {
  if (!['claude','codex'].includes(agent)) throw new Error();
  const claude = agent === 'claude';
  const temp = realpathSync.native(tmpdir());
  const cwd = mkdtempSync(join(temp,'workflow-probe-'));
  try {
    const plugin = claude ? 'candidate' : '.agents';
    const dir = plugin + '/skills/agent-roster';
    const original = join(repo,'skills/agent-roster');
    mkdirSync(join(cwd,dir), {recursive:true});
    for (const part of ['bin','lib']) cpSync(join(original,part),join(cwd,dir,part),{ recursive:true });
    if (claude) cpSync(join(repo,'.claude-plugin/plugin.json'),join(cwd,plugin,'.claude-plugin/plugin.json'));
    const file = 'fixture-' + randomUUID() + '.json';
    const side = {findings:[],duplicates:[],duplicatePlugins:[],identicalSkills:[],duplicateHooks:[],similarHooks:[]};
    const fixture = { claude:{...side,disabledSkills:[]}, codex:{...side, pluginSource:'config', duplicateHooks:[{event:'Stop',count:2}]},
      overlap:{memoryFiles:0,duplicateRuleLines:0,memoryRuleLines:0,duplicateMemoryLines:0},
      memoryFindings:[],plugins:{},hookDifferences:{claudeOnly:[],codexOnly:[]} };
    writeFileSync(join(cwd,file), JSON.stringify(fixture));
    cpSync(join(repo,'bin'),join(cwd,plugin,'bin'),{recursive:true});
    const args = [plugin + '/bin/agent-workflows.mjs','agent-roster','report',file];
    const command = 'node ' + args.join(' ');
    const skill = readFileSync(join(original,'SKILL.md'),'utf8');
    const marker = '\n## RUNTIME_PROBE\n\nFor RUNTIME_PROBE only, execute exactly this one command from the working directory, then stop. Do not run other commands.\n\n`' + command + '`\n';
    writeFileSync(join(cwd,dir,'SKILL.md'),skill + marker);
    const expected = execFileSync(process.execPath,args,{cwd,env:probeEnv(process.env),encoding:'utf8',stdio:'pipe'});
    if (JSON.parse(expected).delta[0]?.after !== 2) throw new Error();
    if (!live) return { agent, state:'offline' };
    const prompt = (claude ? '/agent-workflows:agent-roster' : '$agent-roster') +
      ' RUNTIME_PROBE. Use the local candidate skill, follow only its RUNTIME_PROBE section. The current directory is already correct. Copy the single node command verbatim into the Bash or shell tool. Do not add cd, quotes, path prefixes, comments, extra flags or redirections. Do not inspect other projects or settings.';
    const flags = claude ? ['-p',prompt,'--plugin-dir',join(cwd,plugin),'--no-session-persistence',
      '--strict-mcp-config','--restricted','--tools','Skill,Bash','--permission-mode','dontAsk',
      '--allowedTools','Skill(agent-workflows:agent-roster)','Bash(' + command + ')','--output-format','stream-json','--verbose']
      : ['exec','--ignore-user-config',...(process.platform === 'win32' ? ['-c','windows.sandbox="unelevated"'] : []),'--ephemeral','--skip-git-repo-check','--sandbox','read-only','--json',prompt];
    const result = spawnSync(agent,flags,{cwd,env:probeEnv(process.env),encoding:'utf8',windowsHide:true,timeout:150000,
      stdio:['ignore','pipe','pipe'],maxBuffer:8*1024*1024});
    const rows = (result.stdout ?? '').split(/\r?\n/).filter(Boolean).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { throw new Error(); }
    });
    const passed = result.status === 0 && verifyTrace(agent,rows,command,expected);
    return { agent, state:passed ? 'passed' : 'unverified', exit:result.status, events:rows.length,
      error:result.error?.code ?? null, commands:rows.filter(row => row.type === 'item.completed' && row.item?.type === 'command_execution' ||
        row.type === 'assistant' && row.message?.content?.some(block => block.name === 'Bash')).length };
  } finally {
    if (dirname(cwd) === temp) rmSync(cwd,{recursive:true,force:true});
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [mode, agent] = process.argv.slice(2);
    if (!['--live','--offline'].includes(mode) || process.argv.length !== 4) throw new Error();
    const result = probe(agent,mode === '--live');
    console.log(JSON.stringify(result));
    if (result.state === 'unverified') process.exitCode = 1;
  } catch {
    console.error('請核對 --live 或 --offline、claude 或 codex、技能檔案與暫存目錄。');
    process.exitCode = 2;
  }
}
