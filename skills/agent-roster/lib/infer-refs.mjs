import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { local, read } from './local-file.mjs';
import { createReader } from './fs-guard.mjs';
import { scanSkills } from './inventory.mjs';
import { agentName } from './marker.mjs';

/** 只讀取指定版本的技能文字。不同市場或兩端內容衝突時不猜測來源。 */
export function skillCatalog({ home = homedir(), plugin, version, agent, market: selected, 'no-auto': disabled }) {
  const hosts = new Set();
  const withSkills = new Set();
  let hasPlugin = false;
  const copies = new Map();
  for (const host of agent ? ['.' + agent] : ['.claude', '.codex']) {
    const cache = local(join(local(home), host, 'plugins', 'cache'));
    if (!existsSync(cache)) continue;
    for (const market of readdirSync(cache, { withFileTypes: true })) {
      if (!market.isDirectory() || (selected && market.name !== selected)) continue;
      const base = local(join(cache, market.name, plugin));
      if (!existsSync(base)) continue;
      hasPlugin = true;
      const root = local(join(base, version));
      if (!existsSync(root)) continue;
      const manifest = join(root, host + '-plugin', 'plugin.json');
      if (existsSync(local(manifest))) {
        let meta;
        try { meta = JSON.parse(read(manifest).replace(/^\uFEFF/, '')); }
        catch { throw new Error('無法讀取插件清單'); }
        if (meta.name !== plugin || (meta.version !== undefined && meta.version !== version)) continue;
      }
      hosts.add(host.slice(1));
      if (disabled) continue;
      const reader = createReader(root);
      // 使用既有技能解析器，另限制檔案型別、大小與連結。
      reader.readText = path => existsSync(local(path)) ? read(path) : undefined;
      const items = scanSkills(reader, join(root, 'skills'), plugin, true)
        .filter(item => /^[a-zA-Z0-9][\w-]*$/.test(item.name))
        .sort((a, b) => a.name.localeCompare(b.name));
      if (!items.length) continue;
      withSkills.add(host.slice(1));
      if (new Set(items.map(item => item.name)).size !== items.length) throw new Error('新版插件含重複技能名稱');
      copies.set(JSON.stringify(items.map(item => [item.name, item.contentHash])), items);
    }
  }
  if (!hosts.size && selected) return { hosts, status: 'cache-mismatch', skills: [] };
  if (!hosts.size && (agent || hasPlugin)) throw new Error('指定端的插件快取沒有符合的版本');
  if (!hasPlugin) {
    hosts.add('claude');
    hosts.add('codex');
  }
  if (disabled) return { hosts, status: 'disabled', skills: [] };
  if (copies.size !== 1) return { hosts, status: copies.size ? 'ambiguous' : 'not-found', skills: [] };
  const skills = [...copies.values()][0].map(({ name, description, path }) =>
    ({ name, description, instructions: positiveLines(read(path)) }));
  return { hosts: withSkills, status: 'ready', skills };
}

const negative = /禁止|不要|不得|不可|不用|無需|不需|不應|不使用|不再|停用|移除|略過|避免|\b(?:not|never|avoid|disable[ds]?|don[’']t)\b/i;

/** 忽略註解、程式碼範例和否定句，避免把說明或反例轉成指令。 */
export function positiveLines(text, positions) {
  let fence;
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, block => block.replace(/[^\n]/g, ' ')).split(/\r?\n/).filter((line, index) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence)) fence = undefined;
      return false;
    }
    if (mark) fence = mark;
    const context = positions ? line.replace(/[\w-]+:[\w-]+/g, '') : line;
    if (mark || negative.test(context) || /^\s*(?:>|範例|例如|example\b)/i.test(line)) return false;
    positions?.push(index + 1);
    return true;
  });
}

/** 取連續六個漢字或三個英文實詞作為用途證據，排除常見套語。 */
function phrases(text) {
  const result = new Set();
  for (const [run] of text.toLowerCase().matchAll(/[\p{Script=Han}]{6,}|[a-z]+(?:[ \t]+[a-z]+){2,}/gu)) {
    const words = /^[a-z]/.test(run) ? run.split(/\s+/) : [...run];
    const size = /^[a-z]/.test(run) ? 3 : 6;
    for (let i = 0; i <= words.length - size; i++) {
      const key = words.slice(i, i + size).join(size === 3 ? ' ' : '');
      if (!/使用者|的時候|此技能|這個技能|執行前|工作流程|\b(the|this|when|use|and|for|with|skill)\b/.test(key)) result.add(key);
    }
  }
  return result;
}

/** 專案範本已明訂的職責，僅在新版仍提供該技能時使用。 */
const roles = new Map([
  ['bdd-skills:bdd-scenario-audit', ['readonly-auditor']],
  ['bdd-skills:bdd-result-audit', ['readonly-auditor']],
  ['bdd-skills:bdd-issue-reply-audit', ['readonly-auditor']],
  ['superpowers:subagent-driven-development', ['sdd-implementer', 'sdd-reviewer']],
]);

/** 對照既有工作流的任務名稱，同一句需要同時指出領域、對象及動作。 */
const duties = new Map([
  ['bdd-skills:bdd-scenario-audit', [/(?<![\w-])(?:BDD|Gherkin)(?![\w-])/i,
    /(?:情境|場景|scenarios?)\s*(?:審查|稽核|審核|複審|audit|review)(?!\s*(?:檔|文件|files?))|(?:審查|稽核|審核|複審|audit|review)\s*(?:(?:BDD|Gherkin)\s*)?(?:情境|場景|scenarios?)(?!版次|版本)/i]],
  ['bdd-skills:bdd-result-audit', [/\bBDD\b/i, /實測報告|測試結果|test results?/i, /審查|稽核|審核|複審|audit|review/i]],
  ['bdd-skills:bdd-issue-reply-audit', [/\bBDD\b/i, /工單註記|驗收回覆|issue reply/i, /審查|稽核|審核|複審|audit|review/i]],
]);

/** 依明確技能名、派工對象或唯一吻合的任務說明判斷，不將第三方原文寫入提示詞。 */
export function inferRefs(file, text, plugin, skills, renames = new Map(), scope = skills) {
  const matches = new Map();
  if (!skills.length) return matches;
  const blocked = text.split(/\r?\n/).filter(line => negative.test(line) || /\b(no|forbid(?:den)?|prohibited|disallowed)\b|禁用|不允許|不准/i.test(line));
  const pluginName = new RegExp('(?<![\\w.-])' + plugin + '(?![\\w:-])');
  if (blocked.some(line => /插件|外掛|\bplug-?ins?\b/i.test(line) || pluginName.test(line))) return matches;
  // 禁用與新增引用使用同一個改名對照，保留已從新版移除的舊名限制。
  const denied = new Set();
  for (const line of blocked) {
    for (const [word] of line.matchAll(/[\w-]+/g)) denied.add(renames.get(word) ?? word);
  }
  const agent = /(^|[\\/])agents[\\/]/.test(file) ? agentName(text) || basename(file, '.md') : '';
  const lines = positiveLines(text).filter(line => !/^(name|tools|model):/.test(line));
  const clauses = lines.flatMap(line => line.split(/[。！？；;]|\.\s+/));
  const body = lines.join('\n');
  const tasks = phrases(body);
  const owners = new Map();
  for (const skill of scope) {
    for (const phrase of phrases(skill.description)) {
      if (tasks.has(phrase)) owners.set(phrase, owners.has(phrase) ? null : skill);
    }
  }
  const delegated = agent !== 'general-purpose' && /^[\w-]+$/.test(agent) && new RegExp('(?<![\\w-])' + agent + '(?![\\w-])');
  const unique = new Set(owners.values());
  for (const skill of skills) {
    const { name, instructions } = skill;
    const token = new RegExp('(?<![\\w:.-])' + name + '(?![\\w-]|:[\\w-])');
    const next = renames.get(name) ?? name;
    if (denied.has(next)) continue;
    const id = plugin + ':' + name;
    const duty = duties.get(id);
    if (roles.get(id)?.includes(agent)) matches.set(next, '範本職責');
    else if (delegated && instructions.some(line => delegated.test(line) && /子代理|派工|交由|delegate|subagent/i.test(line))) {
      matches.set(next, '新版技能指定子代理');
    } else if (token.test(body) && (name.includes('-') || body.includes('`' + name + '`') || body.includes('$' + name))) {
      matches.set(next, '技能簡稱');
    } else if (duty && clauses.some(line => duty.every(pattern => pattern.test(line)))) matches.set(next, '工作流任務');
    else if (unique.has(skill)) matches.set(next, '任務說明吻合');
  }
  return matches;
}
