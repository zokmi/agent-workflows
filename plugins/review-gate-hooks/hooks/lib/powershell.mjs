// @ts-check
/** @typedef {{value:string,dynamic:boolean}} Word */
const gitExecutable = /(?:^|[\\/])git(?:\.exe)?$/i;

/**
 * 依 PowerShell 的引號與指令邊界切段，絕不執行輸入或展開環境變數。
 * @param {string} command 工具傳入的指令
 */
function powerShellCommands(command) {
  const text = command.replace(/\r\n?/g, '\n');
  /** @type {{words:Word[],skip:boolean}[]} */
  const parts = [];
  /** @type {Word[]} */
  let words = [];
  let start = 0, value = '', quote = '', started = false, dynamic = false;
  let call = false, quotedExe = false, skip = false, literal = false;

  /** 保留空引號參數和原始參數邊界。 */
  function word() {
    if (!started) return;
    words.push({value,dynamic});
    value = '';
    started = dynamic = false;
  }

  /** 略過僅限完整獨立賦值後的下一段，避免從訊息、註解或條件式繼承。 */
  function finish(end, separator) {
    word();
    const raw = text.slice(start,end).trim();
    const assignment = /^\$env:SKIP_REVIEW_GATE\s*=\s*(?:'1'|"1"|1)$/i.test(raw);
    if (words.length && !assignment) {
      if (quotedExe && !call) words[0].dynamic = true;
      parts.push({words,skip});
    }
    if (words.length || ![';', '\n'].includes(separator)) {
      skip = assignment && (separator === ';' || separator === '\n') &&
        (start === 0 || /[;\n]/.test(text[start-1]));
    }
    start = end+1;
    words = [];
    call = quotedExe = literal = false;
  }

  for (let i=0; i<text.length; i++) {
    const c = text[i], next = text[i+1];
    if (literal && (c === '\n' || c === '|')) { quote = ''; finish(i,c); continue; }
    if (!literal && c === '\x60' && quote !== "'" && next) {
      i++;
      if (next === '\n') continue;
      started = true;
      value += next === 'n' ? '\n' : next === 'r' ? '\r' : next === 't' ? '\t' : next;
      continue;
    }
    if (quote) {
      if (c === quote) {
        if (!literal && next === c) { value += c; i++; }
        else quote = '';
      } else {
        if (!literal && quote === '"' && c === '$') dynamic = true;
        value += c;
      }
      continue;
    }
    // 只認未引用、未跳脫的原始標記。一般參數中的同名文字不能吞掉後續命令。
    if (!literal && !started && c === '-' && words.length && gitExecutable.test(words[0].value) &&
        text.startsWith('--%',i) && /\s/.test(text[i+3] ?? ' ')) {
      literal = true;
      i += 2;
      continue;
    }
    if (!literal && !started && !words.length && c === '$') {
      const assignment = /^\$\w+\s*=(?!=)/.exec(text.slice(i));
      if (assignment) { i += assignment[0].length-1; continue; }
    }
    // 大括號變數與單一變數的括號運算仍是同一參數，不能切斷後面的 Git 子命令。
    if (!literal && (c === '$' || (c === '(' && words.at(-1)?.value === '-C'))) {
      const variable = /^(?:\$\{[^{}\r\n]+\}|\$?\(\s*\$[\w:]+\s*\))/.exec(text.slice(i));
      if (variable) {
        started = dynamic = true;
        value += variable[0];
        i += variable[0].length-1;
        continue;
      }
    }
    if (!literal && !started && c === '#') {
      while (i+1 < text.length && text[i+1] !== '\n') i++;
      continue;
    }
    if (!literal && !started && c === '<' && next === '#') {
      const end = text.indexOf('#>',i+2);
      i = end < 0 ? text.length : end+1;
      continue;
    }
    if (!literal && !started && c === '@' && (next === "'" || next === '"')) {
      const header = /^@['"][ \t]*\n/.exec(text.slice(i));
      if (header) {
        const from = i+header[0].length;
        const end = text.indexOf('\n'+next+'@',from-1);
        value = text.slice(from,end<0 ? text.length : end);
        dynamic = end<0 || (next === '"' && value.includes('$'));
        started = true;
        if (!words.length) quotedExe = true;
        i = end<0 ? text.length : end+2;
        continue;
      }
    }
    if (c === '"' || (!literal && c === "'")) {
      if (!started && !words.length) quotedExe = true;
      quote = c;
      started = true;
      continue;
    }
    if (!literal && c === '&' && next !== '&' && !words.length && !started) {
      call = true;
      continue;
    }
    if (!literal && ';&|(){}\n'.includes(c)) {
      word();
      if (c === '(' && words.length === 1 && /^if$/i.test(words[0].value)) words = [];
      // 括號運算可能提供額外來源，不能據此判定為純刪除或純標籤。
      if (c === '(' && words.length) words.push({value:'',dynamic:true});
      // 簡單條件本身不會改動索引。
      if (c === ')' && /^\s*\$[\w:]+\s*$/.test(text.slice(start,i))) {
        words = [];
      }
      finish(i,c);
      if ((c === '&' || c === '|') && next === c) start = ++i+1;
      continue;
    }
    if (/\s/.test(c)) { word(); continue; }
    if ((!literal && (c === '$' || (!started && c === '@'))) || (literal && c === '%')) dynamic = true;
    value += c;
    started = true;
  }
  if (quote) dynamic = true;
  finish(text.length,'');
  return parts;
}

/**
 * 辨識位於命令位置的 Git，保留逐層目錄、索引可信度和參數邊界。
 * @param {string} command PowerShell 指令
 * @param {'commit'|'push'} action 要檢查的子命令
 */
export function powerShellGit(command, action) {
  const result = [];
  const parts = powerShellCommands(command);
  for (const [index,{words,skip}] of parts.entries()) {
    if (words[0].dynamic || !gitExecutable.test(words[0].value)) continue;
    const cwdParts = [];
    // 目標倉庫與索引可信度分開判斷，訊息變數不影響倉庫定位。
    let unknownRepo = false;
    let unsafe = index > 0 || words.some(w => w.dynamic);
    let i = 1;
    while (words[i]?.value.startsWith('-')) {
      const flag = words[i++].value;
      if (flag.startsWith('-C')) {
        const dir = flag.length > 2 ? words[i-1] : words[i++];
        if (!dir || dir.dynamic) unknownRepo = true;
        else cwdParts.push(flag.length > 2 ? flag.slice(2) : dir.value);
      } else if (flag !== '--no-pager') {
        if (/^--(?:git-dir|work-tree|namespace)(?:=|$)/.test(flag)) unknownRepo = true;
        unsafe = true;
        if (['-c','--git-dir','--work-tree','--namespace','--config-env'].includes(flag)) i++;
      }
    }
    if (words[i]?.value === action) result.push({cwdParts:unknownRepo ? [] : cwdParts,unknownRepo,skip,unsafe,words:words.slice(i+1)});
  }
  return result;
}
