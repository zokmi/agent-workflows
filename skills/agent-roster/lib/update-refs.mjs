import { randomUUID } from 'node:crypto';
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

/** 自動選取指令、子代理與常用提示詞目錄，其他文件可額外點名。 */
function targets(root, options, renames) {
  const files = new Map();
  /** 合併同一路徑的多項預期引用。 */
  function add(input, skill) {
    const path = resolve(root, input);
    const file = relative(root, path);
    if (!isWithin(path, [root]) || !/\.md$/i.test(file) || /(^|[\\/])(\.git|plugins[\\/]cache)([\\/]|$)/i.test(path)) {
      throw new Error('只接受根目錄內的 Markdown 提示詞，禁止 Git 內部及插件快取');
    }
    const key = pathKey(path);
    if (!files.has(key)) files.set(key, { path, file, expected: new Set() });
    if (skill) files.get(key).expected.add(skill);
  }
  for (const file of ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', '.codex/AGENTS.md']) {
    if (existsSync(local(join(root, file)))) add(file);
  }
  /** 只走訪實體子目錄，避免循環及寫入外部連結。 */
  function collect(dir) {
    const path = local(join(root, dir));
    if (!existsSync(path)) return;
    for (const item of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.name.startsWith('.') || item.name === 'node_modules') continue;
      if (item.isDirectory()) collect(join(dir, item.name));
      else if (item.isFile() && /\.md$/i.test(item.name)) add(join(dir, item.name));
    }
  }
  for (const dir of ['.claude/agents', '.codex/agents', 'prompts', '.claude/prompts', '.codex/prompts',
    '.github/prompts', '.github/agents', '.claude/commands']) collect(dir);
  for (const file of options.file) add(file);
  for (const rule of options.expect) {
    const [file, skill] = pair(rule);
    if (renames.has(skill)) throw new Error('--expect 請指定改名後的技能');
    add(file, skill);
  }
  return files.values();
}

/** 只改完整命名空間與插件快取路徑，保留受管理的共用規範。 */
function plan(target, { plugin, version }, renames, skills) {
  const { path, file, expected } = target;
  const before = read(path);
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
    const next = update(skill);
    found.add(next);
    return plugin + ':' + next;
  }).replace(cache, (_, prefix, old, dir, skill) => {
    if (old !== version) actions.add(`快取 ${old} → ${version}`);
    return prefix + version + dir + update(skill);
  });
  /** 依原換行方式追加單行。 */
  function append(line) {
    if (after && !after.endsWith('\n')) after += newline;
    after += line + newline;
  }
  const inferred = inferRefs(file, after, plugin, skills, renames);
  for (const skill of new Set([...expected, ...inferred.keys()])) {
    if (found.has(skill)) continue;
    const reason = expected.has(skill) ? '明確指定' : inferred.get(skill);
    actions.add('補上 ' + plugin + ':' + skill + '（' + reason + '）');
    append('- 使用 `' + plugin + ':' + skill + '`。');
    found.add(skill);
  }
  if (found.size || expected.size) {
    const marker = '<!-- plugin-ref ' + plugin + ' version=' + version + ' -->';
    const pattern = new RegExp('^<!-- plugin-ref ' + plugin + ' version=[\\w.+-]+ -->$', 'm');
    if (!pattern.test(after)) append(marker);
    else after = after.replace(pattern, marker);
    if (!before.includes(marker)) actions.add('標記版本 ' + version);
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

/** 先完成所有檔案的檢查與預覽計畫，再依明確選項寫入。 */
export function updateRefs(args, defaultRoot) {
  const { values } = parseArgs({ args, options: {
    plugin: { type: 'string' }, version: { type: 'string' }, project: { type: 'string' },
    home: { type: 'string' }, 'no-auto': { type: 'boolean' },
    file: repeated, expect: repeated, rename: repeated, apply: { type: 'boolean', default: false },
  } });
  const { plugin, version, apply } = values;
  if (!plugin || !name.test(plugin) || !version || !/^[a-zA-Z0-9][\w.+-]*$/.test(version)) {
    throw new Error('請指定有效的 --plugin 與 --version');
  }
  const root = local(values.project ?? defaultRoot);
  if (!lstatSync(root).isDirectory()) throw new Error('--project 必須是目錄');
  const renames = new Map(values.rename.map(pair));
  for (const [old, next] of renames) {
    if (!name.test(old) || renames.has(next) || renames.size !== values.rename.length) throw new Error('技能改名重複、串接或格式錯誤');
  }
  const catalog = skillCatalog(values);
  const plans = [...targets(root, values, renames)].map(target => plan(target, values, renames, catalog.skills)).filter(Boolean);
  if (apply) for (const change of plans) applyChange(change);
  return { root, plugin, version, apply, inference: catalog.status, skillCount: catalog.skills.length,
    changes: plans.map(({ file, actions }) => ({ file, actions })) };
}
