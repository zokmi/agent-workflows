// @ts-check
import { isExcluded, normalizeGlobPath } from './glob.mjs';

/** @typedef {{name:string,line:number,column:number,kind:string,modifiers:string[],types:string[],accessibility?:string}} Declaration */
/** @typedef {import('./config-loader.mjs').EffectiveConfig} Config */
/** @typedef {{path:string,line:number,column:number,rule:string,severity:'warning'|'error',message:string,source:import('./config-loader.mjs').RuleSource|string}} Diagnostic */
const id = '[A-Za-z_][A-Za-z_0-9]*';
const csType = '(?:'+id+'\\.)*'+id+'(?:<[^;(){}<>]+>)?(?:\\[\\])?\\??';
const member = new RegExp('^(?<mods>(?:(?:public|protected|internal|private|abstract|virtual|override|sealed|static|readonly|async|const|partial|extern|new)\\s+)*)' +
  '(?<event>event\\s+)?(?<type>'+csType+')\\s+(?<name>'+id+')\\s*(?<tail>.*)$');
const csParameter = new RegExp('^(?:(?:ref|out|in|params|this)\\s+)?'+csType+'\\s+('+id+')(?:\\s*=.*)?$');
const tsParameter = new RegExp('^('+id+')\\??\\s*(?::[^=]+)?(?:=.*)?$');
const ignoredWords = /^(?:return|throw|yield|await|break|continue|goto|case|using|else|new|ref|in|out|default)$/;

/** 隱藏註解與常值，保留所在行與 UTF-16 欄位。 @param {string} text @param {boolean} cs */
function mask(text, cs) {
  const chars = text.split('');
  for (let i = 0; i < text.length;) {
    const start = i;
    const c = text[i++];
    if (text.startsWith('//',start)) {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (text.startsWith('/*',start)) {
      const end = text.indexOf('*/',start+2);
      i = end < 0 ? text.length : end+2;
    } else if (c === '"' || c === "'" || (!cs && c.charCodeAt(0) === 96)) {
      const raw = cs && c === '"' ? /^"{3,}/.exec(text.slice(start,start+100))?.[0] : undefined;
      if (raw) {
        const end = text.indexOf(raw,start+raw.length);
        i = end < 0 ? text.length : end+raw.length;
      } else {
        const verbatim = cs && /@\$?$/.test(text.slice(Math.max(0,start-2),start));
        while (i < text.length) {
          const item = text[i++];
          if (!verbatim && item === '\\') i = Math.min(text.length,i+1);
          else if (item === c) {
            if (verbatim && text[i] === c) i++;
            else break;
          }
        }
      }
    } else if (!cs && c === '/' && /(?:^|[=(:,!;])\s*$/.test(text.slice(Math.max(0,start-16),start))) {
      let bracket = false;
      while (i < text.length && text[i] !== '\n') {
        const item = text[i++];
        if (item === '\\') i++;
        else if (item === '[') bracket = true;
        else if (item === ']') bracket = false;
        else if (item === '/' && !bracket) break;
      }
    } else continue;
    for (let j = start; j < i && j < chars.length; j++) if (!/[\r\n]/.test(chars[j])) chars[j] = ' ';
  }
  return chars.join('');
}

/** 依語言及可確定的作用域辨認宣告；傳回名稱起始位置。 @param {{path:string,text:string}} input @returns {Declaration[]} */
export function inspectDeclarations({path,text}) {
  const cs = /\.cs$/i.test(path);
  if (!cs && !/\.(?:[cm]?ts|tsx)$/i.test(path)) return [];
  /** @type {Declaration[]} */
  const result = [];
  const scopes = ['root'];
  let pendingScope = '';
  const rows = mask(text,cs).split('\n');
  for (const [index,row] of rows.entries()) {
    let offset = 0;
    for (const segment of row.matchAll(/([^{};]*)([{};]|$)/g)) {
      const raw = segment[1], boundary = segment[2];
      const declaration = raw.trim();
      const attributes = cs ? /^(?:\[[^\[\]]+\]\s*)+/.exec(declaration)?.[0] ?? '' : '';
      const code = declaration.slice(attributes.length);
      const base = offset + raw.length - raw.trimStart().length + attributes.length;
      const scope = scopes.at(-1);
      let opening = scope === 'function' ? 'function' : 'block';
      /** 記錄已比對宣告的欄位。 @param {string} name @param {number} pos @param {string} kind @param {string[]} [modifiers] @param {string[]} [types] @param {string} [accessibility] */
      function add(name,pos,kind,modifiers=[],types=[],accessibility) {
        result.push({name,line:index+1,column:base+pos+1,kind,modifiers,types,accessibility});
      }
      /** 記錄可明確分割的具名參數。 @param {string} tail @param {number} pos */
      function parameters(tail,pos) {
        const group = /^\(([^()<>]*)\)/.exec(tail);
        if (!group) return;
        let cursor = pos+1;
        for (const part of group[1].split(',')) {
          const match = (cs ? csParameter : tsParameter).exec(part.trim());
          if (match) {
            const name = match[1];
            const location = cs ? part.slice(0,part.indexOf('=') < 0 ? part.length : part.indexOf('=')).lastIndexOf(name) : part.indexOf(name);
            add(name,cursor+location,'parameter',[],[],cs?'local':undefined);
          }
          cursor += part.length+1;
        }
      }
      const type = /^(?:(?:export|default|public|internal|private|protected|abstract|sealed|partial|static|readonly|declare)\s+)*(class|interface|struct|enum|namespace|type)\s+([A-Za-z_]\w*)\b/.exec(code);
      if (type && (cs ? type[1] !== 'type' : type[1] !== 'struct')) {
        add(type[2],type[0].lastIndexOf(type[2]),type[1] === 'type' ? 'typeAlias' : type[1],code.startsWith('export ') ? ['exported'] : []);
        opening = type[1];
      } else if (cs && (['class','struct','interface','function'].includes(scope ?? ''))) {
        const m = member.exec(code)?.groups;
        if (m && !ignoredWords.test(m.type)) {
          const mods = m.mods.trim().split(/\s+/).filter(Boolean);
          const access = mods.find(x=>['private','public','internal','protected'].includes(x)) ?? (scope === 'function' ? 'local' : scope === 'interface' ? 'public' : 'private');
          const pos = code.indexOf(m.name,m.mods.length+(m.event?.length??0)+m.type.length);
          if (m.tail.startsWith('(') && /^\([^()]*\)\s*(?:=>.*)?$/.test(m.tail)) {
            add(m.name,pos,scope === 'function' ? 'local_function' : 'method',mods,[],access);
            parameters(m.tail,code.indexOf('(',pos));
            opening = 'function';
          } else if ((m.tail.startsWith('=') || !m.tail) && (boundary === ';' || m.tail.startsWith('=') || boundary === '{')) {
            const kind = m.event ? 'event' : scope === 'function' ? 'local' : boundary === '{' ? 'property' : 'field';
            add(m.name,pos,kind,mods,[],access);
          }
        }
      } else if (!cs) {
        const variable = /^(export\s+)?(?:declare\s+)?(const|let|var)\s+([A-Za-z_]\w*)\s*(?=[:=;]|$)(.*)$/.exec(code);
        const fn = /^(export\s+)?(?:default\s+)?(async\s+)?function\s+([A-Za-z_]\w*)\s*(\(.*)$/.exec(code);
        const method = scope === 'class' && /^(?<mods>(?:(?:public|private|protected|override|async|static|abstract)\s+)*)(?<name>[a-zA-Z_]\w*)\s*(?<tail>\([^()]*\))(?:\s*:\s*[\w.<>,\[\] |]+)?$/.exec(code)?.groups;
        if (method && method.name !== 'constructor') {
          const pos = method.mods.length;
          add(method.name,pos,'classMethod',method.mods.trim().split(/\s+/).filter(Boolean));
          parameters(method.tail,code.indexOf('(',pos));
          opening = 'function';
        } else if (variable || fn) {
          const m = variable ?? /** @type {RegExpExecArray} */ (fn);
          const mods = scope === 'root' ? ['global'] : [];
          if (m[1]) mods.push('exported');
          if (variable && m[2] === 'const') mods.push('const');
          if (fn && m[2]) mods.push('async');
          const types = /^\s*:\s*boolean\s*(?:=|$)|^\s*=\s*(?:true|false)\s*$/.test(m[4]) ? ['boolean'] : [];
          const pos = code.slice(0,code.length-m[4].length).lastIndexOf(m[3]);
          add(m[3],pos,fn?'function':'variable',mods,types);
          if (fn) {
            parameters(m[4],code.indexOf('(',pos));
            opening = 'function';
          }
        }
      }
      if (boundary === '{') scopes.push(!code && pendingScope ? pendingScope : opening);
      if (code || boundary) pendingScope = !boundary && code ? opening : '';
      if (boundary === '}' && scopes.length > 1) scopes.pop();
      offset += segment[0].length;
    }
  }
  return result;
}

const formats = /** @type {Record<string,RegExp>} */ ({
  pascal_case:/^[A-Z][a-zA-Z0-9]*$/, PascalCase:/^[A-Z][a-zA-Z0-9]*$/, StrictPascalCase:/^(?!.*[A-Z]{2})[A-Z][a-zA-Z0-9]*$/,
  camel_case:/^[a-z][a-zA-Z0-9]*$/, camelCase:/^[a-z][a-zA-Z0-9]*$/, strictCamelCase:/^(?!.*[A-Z]{2})[a-z][a-zA-Z0-9]*$/,
  snake_case:/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/, UPPER_CASE:/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/,
  all_upper:/^[A-Z][A-Z0-9]*$/, all_lower:/^[a-z][a-z0-9]*$/, first_word_upper:/^[A-Z][a-z0-9]*$/,
});
/** 選用已知條件中最具體者，布林型別先於頂層常數。 @param {Declaration} d @param {Config} config @param {boolean} cs */
function resolveRule(d,config,cs) {
  if (cs) {
    return config.csharp.rules.filter(({symbols:s}) =>
      (s.kinds.includes('*') || s.kinds.includes(d.kind)) &&
      (!s.accessibilities || s.accessibilities.includes('*') || (d.accessibility && s.accessibilities.includes(d.accessibility))) &&
      (s.modifiers ?? []).every(m=>d.modifiers.includes(m)))
      .map(r=>({score:(r.symbols.modifiers?.length ?? 0)*4 + Number(Boolean(r.symbols.accessibilities?.some(x=>x!=='*')))*2 + Number(!r.symbols.kinds.includes('*')) + 1/(1+r.symbols.kinds.length), formats:[r.style], prefixes:[r.prefix??''],suffixes:[r.suffix??''],rule:r}))
      .sort((a,b)=>b.score-a.score)[0];
  }
  const selectors = [d.kind];
  if (d.kind === 'classMethod') selectors.push('method','memberLike');
  if (['class','interface','typeAlias','enum'].includes(d.kind)) selectors.push('typeLike');
  if (['variable','function','parameter'].includes(d.kind)) selectors.push('variableLike');
  selectors.push('default');
  return config.typescript.rules.filter(r=>r.selector.some(s=>selectors.includes(s)) &&
    (r.modifiers??[]).every(s=>d.modifiers.includes(s)) && (!r.types || r.types.some(s=>d.types.includes(s))))
    .map(r=>({score:Number(Boolean(r.types?.length))*100 + Number(r.selector.includes(d.kind))*10 + (r.modifiers?.length??0) + Number(!r.selector.includes('default')),formats:r.format,prefixes:r.prefix??[''],suffixes:r.suffix??[''],rule:r}))
    .sort((a,b)=>b.score-a.score)[0];
}

/** 依有效規範與指定行檢查名稱。 @param {{path:string,text:string,config:Config,lines?:Iterable<number>}} input @returns {Diagnostic[]} */
export function checkNaming({path,text,config,lines}) {
  path = normalizeGlobPath(path);
  const cs = /\.cs$/i.test(path);
  if (isExcluded(path,cs?'csharp':'typescript',config)) return [];
  const changed = lines && new Set(lines);
  /** @type {Diagnostic[]} */
  const diagnostics = [];
  for (const d of inspectDeclarations({path,text})) {
    if (changed && !changed.has(d.line)) continue;
    const r = resolveRule(d,config,cs);
    if (!r) continue;
    const severity = 'severity' in r.rule ? r.rule.severity : 'warning';
    if (severity && !['error','warning'].includes(severity)) continue;
    const valid = r.prefixes.some(p=>d.name.startsWith(p) && r.suffixes.some(s=>d.name.endsWith(s) &&
      r.formats.some(f=>formats[f]?.test(d.name.slice(p.length,s ? -s.length : undefined)))));
    if (!valid) diagnostics.push({path,line:d.line,column:d.column,rule:r.rule.key,severity:severity === 'error' ? 'error':'warning',message:d.kind+'「'+d.name+'」的命名應符合 '+r.prefixes.filter(Boolean).join('/')+' '+r.formats.join('/')+' '+r.suffixes.filter(Boolean).join('/'),source:r.rule.source});
  }
  return diagnostics;
}
