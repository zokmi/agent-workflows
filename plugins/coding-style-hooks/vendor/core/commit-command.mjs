// @ts-check
import { powerShellGit } from './powershell.mjs';
/** @typedef {{value:string,dynamic:boolean}} Word */
/** 取出簡單命令及分隔符號，保留引號的字面值與展開狀態。 @param {string} command */
function commands(command) {
  /** @type {Word[][]} */
  const segments = [];
  /** @type {Word[]} */
  let words = [];
  /** @type {{delimiter:string,stripTabs:boolean}[]} */
  const heredocs=[];
  let value = '', quote = '', dynamic = false, started = false;
  /** 完成目前參數。 */
  function finishWord() {
    if (started) words.push({value,dynamic});
    value = ''; started = false; dynamic = false;
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (!quote && c === '#' && !started) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++;
      continue;
    }
    if (c === '\\' && quote !== "'") {
      const next = command[i + 1];
      if (next === '\n') { i++; continue; }
      if (next && (!quote || /["$\\\x60]/.test(next))) { value += next; i++; started = true; continue; }
    }
    if (!quote && c==='<' && command[i-1]!=='<' && command.startsWith('<<',i) && command[i+2]!=='<') {
      const match=/^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([A-Za-z0-9_.-]+))(?=$|[\s;&|<>])/.exec(command.slice(i));
      if (match) {
        finishWord();
        words.push({value:'<<',dynamic:true});
        heredocs.push({stripTabs:match[1]==='-',delimiter:match[2]??match[3]??match[4]});
        i+=match[0].length-1;
        continue;
      }
    }
    if (quote && c === quote) { quote = ''; continue; }
    if (!quote && (c === "'" || c === '"')) { quote = c; started = true; continue; }
    if (!quote && /[\s;&|]/.test(c)) {
      finishWord();
      if (/[\n;&|]/.test(c) && words.length) { segments.push(words); words = []; }
      if (c==='\n') {
        for (const {delimiter,stripTabs} of heredocs.splice(0)) {
          while (i<command.length) {
            const start=i+1;
            const end=command.indexOf('\n',start);
            const line=command.slice(start,end<0?command.length:end).replace(/\r$/,'');
            i=end<0?command.length:end;
            if ((stripTabs?line.replace(/^\t+/,''):line)===delimiter) break;
          }
        }
      }
      continue;
    }
    if (quote !== "'" && /[$\x60]/.test(c) || !quote && /[*?~<>(){}\[\]]/.test(c)) dynamic = true;
    value += c; started = true;
  }
  if (quote) dynamic = true;
  finishWord();
  if (words.length) segments.push(words);
  return segments;
}

/** 只接受確定不會重新選取提交路徑的選項。 @param {Word[]} args */
function usesIndex(args) {
  for (let i=0; i<args.length; i++) {
    const v=args[i].value;
    if (v === '--' && i===args.length-1) continue;
    if (/^--(?:message|file|author|date|cleanup|trailer|reuse-message|reedit-message|fixup|squash)(?:=|$)/.test(v)) {
      if (!v.includes('=') && !args[++i]) return false;
      continue;
    }
    if (/^--(?:amend|allow-empty(?:-message)?|no-edit|edit|no-verify|signoff|quiet|verbose|reset-author|no-gpg-sign|gpg-sign(?:=.*)?|no-post-rewrite|(?:no-)?status)$/.test(v)) continue;
    if (!/^-[^-]/.test(v)) return false;
    for (let j=1; j<v.length; j++) {
      if ('mFcC'.includes(v[j])) { if (j===v.length-1 && !args[++i]) return false; break; }
      if (v[j]==='S') break;
      if (!'qvnes'.includes(v[j])) return false;
    }
  }
  return true;
}

/** 判斷可由目前索引驗證的提交，保留逐層目錄和 Bash 略過前綴。 @param {string} command @param {string} [toolName] */
export function parseCommit(command,toolName='Bash') {
  if (toolName === 'PowerShell') {
    const commits = powerShellGit(command,'commit');
    if (!commits.length) return null;
    if (commits.some(c=>c.unknownRepo)) return {cwdParts:[],skip:false,kind:'unknown-repo'};
    const {cwdParts,unsafe,words} = commits[0];
    return {cwdParts,skip:false,kind:commits.length === 1 && !unsafe && usesIndex(words) ? 'staged' : 'unsupported'};
  }
  const parts = commands(command);
  let previous = false;
  /** @type {{cwdParts:string[],skip:boolean,kind:'staged'|'unsupported'}|null} */
  let found = null;
  for (const words of parts) {
    let i = 0, skip = false, unsafe = previous || words.some(w=>w.dynamic);
    if (words[i]?.value==='env') i++;
    while (/^[A-Za-z_]\w*=/.test(words[i]?.value??'')) {
      const {value,dynamic}=words[i++];
      if (/^GIT_/i.test(value)) unsafe=true;
      if (value.startsWith('SKIP_LINT_GATE=')) skip=!dynamic && value==='SKIP_LINT_GATE=1';
    }
    const exe = words[i++]?.value ?? '';
    if (!/(?:^|[\\/])git(?:\.exe)?$/i.test(exe)) {previous=true;continue;}
    const cwdParts=[];
    let literalCwd=true;
    while (i<words.length && words[i].value.startsWith('-')) {
      const flag=words[i++].value;
      if (flag==='-C' && i<words.length) {
        const dir=words[i++];
        literalCwd=literalCwd && !dir.dynamic;
        if (literalCwd) cwdParts.push(dir.value);
        continue;
      }
      if (flag.startsWith('-C') && flag.length>2) {
        literalCwd=literalCwd && !words[i-1].dynamic;
        if (literalCwd) cwdParts.push(flag.slice(2));
        continue;
      }
      if (flag==='--no-pager') continue;
      unsafe=true;
      if (['--git-dir','--work-tree','--namespace','--config-env','-c','--exec-path'].includes(flag)) i++;
    }
    if (words[i]?.value==='commit') {
      if (found) return {cwdParts:[],skip:false,kind:/** @type {const} */('unsupported')};
      found={cwdParts,skip,kind:unsafe || !usesIndex(words.slice(i+1))?'unsupported':'staged'};
    }
    previous=true;
  }
  return found;
}
