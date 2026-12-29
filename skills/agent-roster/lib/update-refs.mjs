import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { discovery } from './active-plugins.mjs';
import { checkRefs, referenceScope } from './check-refs.mjs';
import { existsSync, lstatSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { local, read } from './local-file.mjs';
import { isWithin, pathKey } from './paths.mjs';
import { inspect, stamp, validate } from './marker.mjs';
import { inferRefs, skillCatalog } from './infer-refs.mjs';

const name = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const repeated = { type: 'string', multiple: true, default: [] };

/** 僅接受明確的一對一規則，避免重跑時繼續改名。 */
function pair(value) {
  const [left, right, ...extra] = value.split('=');
  if (!left || !right || !name.test(right) || extra.length) throw new Error('請使用 檔案=技能 或 舊技能=新技能');
  return [left, right];
}

/** 依平台目錄優先辨識文件；目錄以外再看指令檔名稱。 */
function ownerOf(root, path) {
  const parts = relative(root, path).toLowerCase().split(/[\\/]/);
  const config = /(?:^|[\\/])(\.claude|\.codex|\.agents)(?:[\\/](?:skills|agents|commands|prompts)(?:[\\/].*)?)?$/.exec(root.toLowerCase());
  const platform = config?.[1] ?? parts.find(part => ['.claude', '.codex', '.agents'].includes(part));
  if (platform) return platform === '.claude' ? 'claude' : 'codex';
  if (parts.at(-1) === 'claude.md') return 'claude';
  if (parts.at(-1) === 'agents.md') return 'codex';
}

/** 自動選取指令、子代理與常用提示詞目錄，其他文件可額外點名。 */
function targets(root, options, renames, hosts) {
  const files = new Map();
  /** 依實際路徑辨識所屬端，避免 --project 或相對路徑繞過範圍。 */
  function allowed(path) {
    const owner = ownerOf(root, path);
    return !owner || hosts.has(owner);
  }
  /** 合併同一路徑的多項預期引用。 */
  function add(input, skill) {
    const path = resolve(root, input);
    const file = relative(root, path);
    if (!allowed(path)) throw new Error('指定檔案不屬於本次插件版本的執行端：' + file);
    if (!isWithin(path, [root]) || !/\.md$/i.test(file) || /(^|[\\/])(\.git|plugins[\\/]cache)([\\/]|$)/i.test(path)) {
      throw new Error('只接受根目錄內的 Markdown 提示詞，禁止 Git 內部及插件快取');
    }
    const key = pathKey(path);
    if (!files.has(key)) files.set(key, { path, file, owner: ownerOf(root, path), expected: new Set() });
    if (skill) files.get(key).expected.add(skill);
  }
  for (const file of ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', '.codex/AGENTS.md']) {
    if (allowed(join(root, file)) && existsSync(local(join(root, file)))) add(file);
  }
  /** 只走訪實體子目錄，避免循環及寫入外部連結。 */
  function collect(dir) {
    if (!allowed(join(root, dir))) return;
    const path = local(join(root, dir));
    if (!existsSync(path)) return;
    for (const item of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.name.startsWith('.') || item.name === 'node_modules') continue;
      if (item.isDirectory()) collect(join(dir, item.name));
      else if (item.isFile() && /\.md$/i.test(item.name) && allowed(join(path, item.name))) add(join(dir, item.name));
    }
  }
  for (const dir of ['.claude/agents', '.codex/agents', 'prompts', '.claude/prompts', '.codex/prompts',
    '.github/prompts', '.github/agents', '.claude/commands']) collect(dir);
  for (const dir of ['.claude/skills', '.agents/skills', '.codex/skills']) {
    const path = join(root, dir);
    if (!allowed(path) || !existsSync(local(path))) continue;
    for (const item of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!item.isDirectory() || item.name.startsWith('.') || item.name === 'node_modules') continue;
      const skill = join(dir, item.name);
      const entry = join(skill, 'SKILL.md');
      if (!existsSync(local(join(root, entry)))) continue;
      add(entry);
      collect(join(skill, 'references'));
    }
  }
  for (const file of options.file) add(file);
  for (const rule of options.expect) {
    const [file, skill] = pair(rule);
    if (renames.has(skill)) throw new Error('--expect 請指定改名後的技能');
    add(file, skill);
  }
  return files.values();
}

/** 只改完整命名空間與插件快取路徑，保留受管理的共用規範。 */
function plan(target, { plugin, version, market }, renames, { skills, hosts }, before = read(target.path), inferredSkills) {
  const { path, file, expected } = target;
  const scope = target.owner && referenceScope(before).get(plugin);
  if (scope && !scope.has(undefined) && !scope.has(target.owner)) return;
  const enabled = new Set(skills.map(skill => skill.name));
  const newline = before.includes('\r\n') ? '\r\n' : '\n';
  const actions = new Set();
  const found = new Set();
  const ref = new RegExp('(?<![\\w.-])' + plugin + ':([\\w-]+)', 'g');
  const cache = new RegExp(String.raw`(?<![\w.-])(plugins[\\/]cache[\\/][\w.-]+[\\/]${plugin}[\\/])([\w.+-]+)([\\/]skills[\\/])([\w-]+)`, 'g');
  /** 記錄實際對應，預覽不輸出私人段落。 */
  function update(skill) {
    const next = renames.get(skill) ?? skill;
    if (next !== skill) actions.add(`${plugin}:${skill} → ${plugin}:${next}`);
    return next;
  }
  let after = before.replace(ref, (_, skill) => {
    if (enabled.size && !enabled.has(skill) && !renames.has(skill)) return _;
    const next = update(skill);
    found.add(next);
    return plugin + ':' + next;
  }).replace(cache, (match, prefix, old, dir, skill, offset, source) => {
    const owner = /\.(claude|codex)[\\/]$/i.exec(source.slice(0, offset))?.[1].toLowerCase();
    if (owner && !hosts.has(owner)) return match;
    if (enabled.size && !enabled.has(skill) && !renames.has(skill)) return match;
    if (market && (prefix.split(/[\\/]/)[2] !== market || !enabled.has(skill) || (!owner && !target.owner))) return match;
    if (old !== version) actions.add(`快取 ${old} → ${version}`);
    return prefix + version + dir + update(skill);
  });
  /** 依原換行方式追加單行。 */
  function append(line) {
    if (after && !after.endsWith('\n')) after += newline;
    after += line + newline;
  }
  const inferred = inferredSkills ?? inferRefs(file, after, plugin, skills, renames);
  for (const skill of new Set([...expected, ...inferred.keys()])) {
    if (found.has(skill)) continue;
    const reason = expected.has(skill) ? '明確指定' : inferred.get(skill);
    actions.add('補上 ' + plugin + ':' + skill + '（' + reason + '）');
    append(referenceLine(plugin + ':' + skill, reason));
    found.add(skill);
  }
  if (found.size || expected.size) {
    const prefix = '<!-- plugin-ref ' + plugin;
    const separate = before.includes(prefix + ' agent=') || (!target.owner && hosts.size === 1);
    if (separate) after = after.replace(new RegExp('^' + prefix + ' version=[\\w.+-]+ -->(?:\\r?\\n|$)', 'm'), '');
    const owners = target.owner ? [target.owner] : [...hosts];
    const scopes = separate ? owners.map(host => ' agent=' + host) : [''];
    for (const scope of scopes) {
      const marker = prefix + scope + ' version=' + version + ' -->';
      const pattern = new RegExp('^' + prefix + scope + ' version=[\\w.+-]+ -->$', 'm');
      if (!pattern.test(after)) append(marker);
      else after = after.replace(pattern, marker);
      if (!before.includes(marker)) actions.add('標記版本 ' + version + scope);
    }
  }
  if (before === after) return;
  const block = /<!-- workflow-config:begin[\s\S]*?(?:<!-- workflow-config:end -->|$)/g;
  if (JSON.stringify(before.match(block)) !== JSON.stringify(after.match(block))) {
    throw new Error(file + ' 請先從 workflow-config 來源更新受管區塊');
  }
  const state = inspect(before);
  if (state === 'modified') throw new Error(file + ' 已手動修改，停止更新');
  if (state === 'pristine') {
    after = stamp(after).replaceAll('\n', newline);
    if (validate(after, basename(path)).length) throw new Error(file + ' 子代理驗證失敗');
  }
  return { path, file, before, after, actions: [...actions] };
}

/** 專用子代理只讀取受派任務對應的規範，避免啟動上游派工流程。 */
function referenceLine(id, reason) {
  if (reason === '範本職責') {
    if (id === 'superpowers:subagent-driven-development') {
      return '- 依 `' + id + '` 的受派角色規範執行單一任務，派工與進度管理由主代理負責。';
    }
    const task = {
      'bdd-skills:bdd-scenario-audit': 'BDD 情境',
      'bdd-skills:bdd-result-audit': 'BDD 實測報告',
      'bdd-skills:bdd-issue-reply-audit': 'BDD 工單回覆',
    }[id];
    if (task) return '- 受派審核' + task + '時，依 `' + id + '` 的獨立審核清單執行，僅回報結果。';
  }
  return '- 使用 `' + id + '`。';
}

/** 在同目錄準備完整內容，再確認目的地未變動才替換。 */
function applyChange({ path, before, after }) {
  const temp = local(path) + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, after, { flag: 'wx', mode: lstatSync(path).mode & 0o777 });
  try {
    if (read(path) !== before) throw new Error('檔案已變動，請重新預覽');
    renameSync(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}

/** 只以原稿判斷缺漏，同名簡稱與相同任務命中多個插件時保留人工判斷。 */
function batchPlan(target, active, disabled, before) {
  const markers = referenceScope(before);
  const candidates = active.filter(item => {
    if (target.owner) return item.agent === target.owner;
    const scope = markers.get(item.plugin);
    return !scope || scope.has(undefined) || scope.has(item.agent);
  });
  const matches = candidates.map(({ plugin, skills, agent }) =>
    disabled ? new Map() : inferRefs(target.file, before, plugin, skills, undefined,
      candidates.filter(item => item.agent === agent).flatMap(item => item.skills)));
  let after = before;
  const actions = [];
  for (const [i, item] of candidates.entries()) {
    const inferred = new Map(matches[i]);
    for (const [skill, reason] of inferred) {
      if (candidates.some((other, j) => other.plugin !== item.plugin && matches[j].has(skill)) ||
          (!target.owner && !candidates.some((other, j) => other.agent !== item.agent &&
            other.plugin === item.plugin && other.market === item.market && matches[j].has(skill)))) inferred.delete(skill);
    }
    const change = plan(target, item, new Map(), item, after, inferred);
    if (!change) continue;
    after = change.after;
    actions.push(...change.actions.map(action => ({ agent: item.agent, plugin: item.plugin, action })));
  }
  if (after !== before) return { ...target, before, after, actions };
}

/** 受管副本必須透過 custom-skills 從來源同步，避免破壞登記的雜湊。 */
function managedRoots(home) {
  const file = local(join(home, '.agent-workflows/config.json'));
  if (!existsSync(file)) return [];
  try {
    const data = JSON.parse(read(file).replace(/^\uFEFF/, ''));
    if (data.version !== 1 || !Array.isArray(data.sources)) throw new Error();
    return data.sources.flatMap(item => ['.claude', '.agents'].map(dir =>
      join(item.project ?? home, dir, 'skills', item.name)));
  } catch { throw new Error('無法確認 custom-skills 受管副本'); }
}

/** 分開盤點全域與專案，所有檔案完成檢查後才逐檔寫入。 */
function batch(values, root) {
  if (values.rename.length || values.expect.length) throw new Error('--rename 和 --expect 需要指定 --plugin 與 --version');
  const home = local(values.home ?? homedir());
  const discover = discovery(home, values);
  const hosts = new Set(values.agent ? [values.agent] : ['claude', 'codex']);
  const scopes = [];
  const plans = [];
  const managed = managedRoots(home);
  const managedChanges = [];
  const invalidRefs = [];
  const unverifiedRefs = [];
  const seen = new Set();
  for (const base of pathKey(home) === pathKey(root) ? [home] : [home, root]) {
    const catalog = discover(base === home ? undefined : base);
    const { active, skipped } = catalog;
    const plugins = active.map(({ skills, hosts, ...info }) => ({ ...info, skillCount: skills.length }));
    const scope = { root: base, plugins, skipped, scanned: 0 };
    scopes.push(scope);
    const options = base === root ? values : { ...values, file: [] };
    for (const target of targets(base, options, new Map(), hosts)) {
      if (seen.has(pathKey(target.path))) continue;
      seen.add(pathKey(target.path));
      scope.scanned++;
      const before = read(target.path);
      for (const issue of checkRefs(before, target, hosts, catalog)) {
        const uncertain = ['ambiguous', 'unknown-version', 'install-path', 'cache-mismatch', 'not-found'];
        const issues = uncertain.includes(issue.reason) ? unverifiedRefs : invalidRefs;
        issues.push({ root: base, file: target.file, ...issue });
      }
      const change = batchPlan(target, active, values['no-auto'], before);
      if (!change) continue;
      if (isWithin(target.path, managed)) managedChanges.push({ root: base, file: target.file, actions: change.actions });
      else plans.push({ ...change, root: base });
    }
  }
  if (values.apply) for (const change of plans) applyChange(change);
  return { root, apply: values.apply, scopes, invalidRefs, unverifiedRefs, managedChanges,
    changes: plans.map(({ root, file, actions }) => ({ root, file, actions })) };
}

/** 先完成所有檔案的檢查與預覽計畫，再依明確選項寫入。 */
export function updateRefs(args, defaultRoot) {
  const { values } = parseArgs({ args, options: {
    plugin: { type: 'string' }, version: { type: 'string' }, project: { type: 'string' },
    home: { type: 'string' }, agent: { type: 'string' }, 'no-auto': { type: 'boolean' }, 'codex-plugins': { type: 'string' },
    file: repeated, expect: repeated, rename: repeated, apply: { type: 'boolean', default: false },
  } });
  const { plugin, version, apply } = values;
  if (values.agent !== undefined && !['claude', 'codex'].includes(values.agent)) throw new Error('--agent 必須為 claude 或 codex');
  const root = local(values.project ?? defaultRoot);
  if (!lstatSync(root).isDirectory()) throw new Error('--project 必須是目錄');
  if (plugin === undefined && version === undefined) return batch(values, root);
  if (!plugin || !name.test(plugin) || !version || !/^[a-zA-Z0-9][\w.+-]*$/.test(version)) {
    throw new Error('請指定有效的 --plugin 與 --version');
  }
  const renames = new Map(values.rename.map(pair));
  for (const [old, next] of renames) {
    if (!name.test(old) || renames.has(next) || renames.size !== values.rename.length) throw new Error('技能改名重複、串接或格式錯誤');
  }
  const catalog = skillCatalog(values);
  const managed = managedRoots(local(values.home ?? homedir()));
  const plans = [];
  const managedChanges = [];
  const invalidRefs = [];
  for (const target of targets(root, values, renames, catalog.hosts)) {
    const before = read(target.path);
    if (catalog.status === 'ready') {
      const active = [...catalog.hosts].map(agent => ({ agent, plugin, version, skills: catalog.skills }));
      const issues = checkRefs(before, target, catalog.hosts, { active, inventory: [], skipped: [] });
      for (const issue of issues) if (issue.plugin === plugin) invalidRefs.push({ file: target.file, ...issue });
    }
    const change = plan(target, values, renames, catalog, before);
    if (!change) continue;
    if (isWithin(target.path, managed)) managedChanges.push({ file: target.file, actions: change.actions });
    else plans.push(change);
  }
  if (apply) for (const change of plans) applyChange(change);
  return { root, plugin, version, apply, agents: [...catalog.hosts], inference: catalog.status, skillCount: catalog.skills.length,
    invalidRefs, managedChanges, changes: plans.map(({ file, actions }) => ({ file, actions })) };
}
