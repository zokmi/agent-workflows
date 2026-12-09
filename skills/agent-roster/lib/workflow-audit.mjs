// @ts-check
import { readFileSync } from 'node:fs';
import { dirname, join, parse, resolve, sep } from 'node:path';
import { createReader, userEntries } from './fs-guard.mjs';
import { isRemotePath, isWithin, pathKey, realRoot, safeRealPath } from './paths.mjs';

/** @typedef {import('./inventory.mjs').Inventory} Inventory */
/** @typedef {import('./fs-guard.mjs').Reader} Reader */

/**
 * @typedef {object} Reference
 * @property {string} ref 文件中引用的名稱
 * @property {'ok' | 'builtin' | 'disabled' | 'missing'} status ok＝已安裝且啟用；builtin＝由執行環境提供；disabled＝只存在於停用的插件；missing＝找不到
 * @property {string[]} resolved 對應到的項目名稱或插件 ID
 * @property {string} file 引用所在檔案
 * @property {number} line 行號（從 1 起算）
 * @property {string} text 該行內容（去除前後空白）
 */

/** 讀取 discoverFiles 已核可的文件並去除 UTF-8 BOM；失敗時回傳 undefined。 @param {string} path */
function readText(path) {
  try {
    return readFileSync(path, 'utf8').replace(/^﻿/, '');
  } catch {
    return undefined;
  }
}

/**
 * 列出技能根目錄下各技能（含連結安裝）的 SKILL.md 與 references/*.md。
 * @param {Reader} reader 檔案讀取器；專案技能須使用有 guard 的讀取器
 * @param {string} root 技能根目錄
 */
function skillDocs(reader, root) {
  return reader.list(root).map((name) => join(root, name)).filter((dir) => reader.kind(dir) === 'dir').flatMap((dir) => skillDirDocs(reader, dir));
}

/** 單一技能目錄的說明檔：SKILL.md 與 references 下的 .md。 @param {Reader} reader @param {string} dir */
function skillDirDocs(reader, dir) {
  return [join(dir, 'SKILL.md'), ...reader.list(join(dir, 'references')).filter((ref) => ref.endsWith('.md')).map((ref) => join(dir, 'references', ref))];
}

/**
 * 依執行環境找出工作流指令、`@` 匯入及使用者與專案技能的說明檔。
 * 匯入範圍依「被匯入檔案的實際位置」決定，不沿用上層：位於專案內的文件來源不一定可信，其匯入只限專案根目錄內；
 * 其他文件（使用者自己的）可匯入家目錄與專案內的檔案。路徑上的連結不得指向範圍外或遠端共享。
 * 回傳的路徑已展開連結，之後讀取不會再經過連結。
 * @param {{ home: string, project?: string, extra?: string[], agent?: import('./inventory.mjs').AuditAgent }} options extra 為 CLI 指定的額外本機文件
 */
export function discoverFiles({ home, project, extra = [], agent = 'claude' }) {
  const projectRoots = project ? [project] : [];
  const userRoots = [home, ...projectRoots];
  /** 本機任何位置（所在磁碟根目錄），只排除遠端。 @param {string} path */
  const anyLocal = (path) => [parse(resolve(path)).root];
  /** 依檔案實際位置決定其匯入可落在的範圍。 @param {string} real */
  // 匯入路徑以文件的實際位置解析，所以範圍也用展開後的實際根目錄。
  const projectReal = projectRoots.map(realRoot);
  const userReal = userRoots.map(realRoot);
  const importRoots = (real) => (project && isWithin(real, projectReal) ? projectReal : userReal);
  /** @type {{ path: string, roots: string[] }[]} */
  const codex = agent === 'codex';
  const userInstruction = codex ? join(home, '.codex', 'AGENTS.md') : join(home, '.claude', 'CLAUDE.md');
  const skillRoot = codex ? '.agents' : '.claude';
  const queue = [userInstruction, ...extra].map((path) => ({ path: resolve(path), roots: anyLocal(path) }));
  if (project) {
    const projectInstructions = codex ? ['AGENTS.md'] : ['CLAUDE.md', 'AGENTS.md', join('.claude', 'CLAUDE.md')];
    for (const name of projectInstructions) queue.push({ path: join(project, name), roots: projectRoots });
  }
  /** @type {Map<string, string>} */
  const visited = new Map();
  /** 登記已核可的文件；同一實際路徑只登記一次。 @param {string} real */
  const accept = (real) => {
    if (visited.has(pathKey(real)) || readText(real) === undefined) return false;
    visited.set(pathKey(real), real);
    return true;
  };
  while (queue.length) {
    const { path, roots } = /** @type {{ path: string, roots: string[] }} */ (queue.shift());
    const real = safeRealPath(path, roots);
    if (!real || !accept(real)) continue;
    const text = /** @type {string} */ (readText(real));
    const nextRoots = importRoots(real);
    for (const match of text.matchAll(/(?:^|\s)@(~?[^\s`'")]+\.md)\b/gm)) {
      if (isRemotePath(match[1])) continue;
      queue.push({ path: resolve(match[1].startsWith('~') ? join(home, match[1].slice(1)) : resolve(dirname(real), match[1])), roots: nextRoots });
    }
  }
  // 使用者技能可能來自第三方，逐一以技能目錄的實際位置為範圍展開連結後才讀取。
  for (const { path: dir, reader } of userEntries(join(home, skillRoot, 'skills'))) {
    if (reader.kind(dir) !== 'dir') continue;
    for (const path of skillDirDocs(reader, dir)) {
      const real = safeRealPath(path, [dir]);
      if (real) accept(real);
    }
  }
  if (project) {
    for (const path of skillDocs(createReader(project), join(project, skillRoot, 'skills'))) {
      const real = safeRealPath(path, projectRoots);
      if (real) accept(real);
    }
  }
  return [...visited.values()];
}

/**
 * 列出已啟用插件所提供技能的說明檔（SKILL.md 與 references/*.md），只用來判定使用者與專案項目是否已接上工作流。
 * 已安裝的插件副本不能直接修改，因此這些檔案內的失效引用不回報。插件內容不可信，
 * 以插件安裝目錄為範圍讀取，不跟隨指向範圍外或遠端的連結。
 * @param {Inventory} inventory detect() 的結果
 * @returns {string[]} 展開連結後的實際路徑
 */
export function pluginSkillDocs(inventory) {
  /** @type {Map<string, string>} */
  const files = new Map();
  for (const plugin of inventory.plugins) {
    if (!plugin.enabled) continue;
    const reader = createReader(plugin.installPath);
    const skills = inventory.items.filter((item) => item.type === 'skill' && item.source === `plugin:${plugin.id}`);
    for (const skill of skills) {
      for (const path of skillDirDocs(reader, dirname(skill.path))) {
        const real = safeRealPath(path, [plugin.installPath]);
        if (real && readText(real) !== undefined) files.set(pathKey(real), real);
      }
    }
  }
  return [...files.values()];
}

const tokenPattern = /`\/?([a-z0-9][a-z0-9-]*(?::[a-z0-9][a-z0-9-]*)?)`/g;
const contextPattern = /叫用|技能|子代理|插件|派|skill|agent|plugin/i;

/**
 * 從文件內容擷取可能指向技能、子代理或插件的引用。
 * 同一行有技能、子代理、插件等關鍵字時，收帶冒號、含連字號或已知的名稱；
 * 沒有關鍵字時，只收前綴為已知插件的冒號名稱，以及含連字號的已知名稱，避免把一般單字或 `host:port` 當成引用。
 * @param {string} text 文件內容
 * @param {Set<string>} known 已知名稱（含插件名稱與內建項目）
 * @param {Set<string>} [plugins] 已安裝的插件名稱
 */
export function extractReferences(text, known, plugins = new Set()) {
  /** @type {{ ref: string, line: number, text: string }[]} */
  const refs = [];
  text.split(/\r?\n/).forEach((content, index) => {
    const context = contextPattern.test(content);
    for (const [, token] of content.matchAll(tokenPattern)) {
      const colon = token.includes(':');
      const accepted = context
        ? colon || token.includes('-') || known.has(token)
        : (colon && plugins.has(token.split(':')[0])) || (token.includes('-') && known.has(token));
      if (accepted) {
        refs.push({ ref: token, line: index + 1, text: content.trim() });
      }
    }
  });
  return refs;
}

/**
 * 比對工作流文件引用與已安裝項目，回報失效、停用、未接上與重複定義。
 * @param {Inventory} inventory detect() 的結果
 * @param {string[]} files 工作流文件
 * @param {string[]} available 執行環境目前列出的技能與子代理名稱（含內建項目）
 * @param {string[]} pluginFiles 已啟用插件的技能說明檔（見 pluginSkillDocs）；其中的引用只用於判定 unused，
 *   不列入 findings、summary 與 unusedPlugins
 */
export function audit(inventory, files, available = [], pluginFiles = []) {
  const builtins = new Set(available);
  /** @type {Map<string, { name: string, enabled: boolean }[]>} */
  const byName = new Map();
  /** 登記名稱與別名。 @param {string} key @param {{ name: string, enabled: boolean }} value */
  const add = (key, value) => byName.set(key, [...(byName.get(key) ?? []), value]);
  for (const item of inventory.items) {
    add(item.name, item);
    const short = item.name.split(':').pop();
    if (short && short !== item.name) add(short, item);
  }
  for (const plugin of inventory.plugins) {
    add(plugin.name, { name: plugin.id, enabled: plugin.enabled });
    add(plugin.id.replace('@', ':'), { name: plugin.id, enabled: plugin.enabled });
  }
  const known = new Set([...byName.keys(), ...builtins]);
  const pluginNames = new Set(inventory.plugins.map((plugin) => plugin.name));

  /**
   * 擷取並解析一批文件中的引用。
   * @param {string[]} list 文件路徑
   * @returns {Reference[]}
   */
  const collect = (list) => list.flatMap((file) => {
    const text = readText(file);
    if (text === undefined) return [];
    return extractReferences(text, known, pluginNames).map(({ ref, line, text: content }) => {
      const matches = byName.get(ref) ?? [];
      const enabled = matches.filter((match) => match.enabled);
      /** @type {Reference['status']} */
      let status = 'missing';
      if (enabled.length) status = 'ok';
      else if (builtins.has(ref)) status = 'builtin';
      else if (matches.length) status = 'disabled';
      return { ref, status, resolved: (enabled.length ? enabled : matches).map((match) => match.name), file, line, text: content };
    });
  });
  const references = collect(files);
  // 插件技能內的引用只證明項目已接上工作流；插件副本不能直接修改，不回報其中的失效引用。
  const usage = [...references, ...collect(pluginFiles)];

  /**
   * 判斷項目是否被自身定義以外的工作流文件或已啟用插件的技能引用；技能排除整個技能目錄（含 references），子代理只排除定義檔。
   * @param {import('./inventory.mjs').Item} item
   */
  const isReferenced = (item) => {
    const own = pathKey(item.path);
    const ownDir = pathKey(dirname(item.path)) + sep;
    return usage.some((ref) => {
      const file = pathKey(ref.file);
      const isOwn = item.type === 'skill' ? file.startsWith(ownDir) : file === own;
      return ref.resolved.includes(item.name) && !isOwn;
    });
  };
  const unused = inventory.items
    .filter((item) => item.enabled && item.type !== 'command' && (item.source === 'user' || item.source === 'project'))
    .filter((item) => !isReferenced(item))
    .map(({ type, name, source, path }) => ({ type, name, source, path }));
  const unusedPlugins = inventory.plugins
    .filter((plugin) => plugin.enabled && !plugin.hasHooks && inventory.items.some((item) => item.source === `plugin:${plugin.id}`))
    .filter((plugin) => !references.some((ref) => ref.resolved.includes(plugin.id) ||
      inventory.items.some((item) => item.source === `plugin:${plugin.id}` && ref.resolved.includes(item.name))))
    .map(({ id }) => id);

  return {
    files,
    pluginFiles,
    findings: references.filter((ref) => ref.status === 'missing' || ref.status === 'disabled'),
    unused,
    unusedPlugins,
    duplicates: inventory.duplicates,
    summary: Object.fromEntries(['ok', 'builtin', 'disabled', 'missing'].map((status) => [status, references.filter((ref) => ref.status === status).length])),
  };
}
