// @ts-check
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { agentName, parseMarker, stamp, validate } from '../lib/marker.mjs';

const references = new URL('../references/', import.meta.url);
const templateDir = fileURLToPath(new URL('templates/', references));
const catalog = readFileSync(new URL('catalog.md', references), 'utf8');

/** 從 catalog.md 的範本表取出「範本 → 版本」對照。 */
function catalogVersions() {
  /** @type {Map<string, number>} */
  const versions = new Map();
  for (const line of catalog.split(/\r?\n/)) {
    const cells = line.split('|').map((cell) => cell.trim());
    if (cells.length >= 7 && /^[a-z][a-z-]+$/.test(cells[1]) && /^\d+$/.test(cells[5])) {
      versions.set(cells[1], Number(cells[5]));
    }
  }
  return versions;
}

/** 取得 catalog.md 佔位符表列出的名稱。 */
function documentedPlaceholders() {
  return new Set([...catalog.matchAll(/`\{\{([A-Z_]+)\}\}`/g)].map((match) => match[1]));
}

const templates = readdirSync(templateDir).filter((name) => name.endsWith('.md'));

test('catalog.md 與範本檔一一對應，版本一致', () => {
  const versions = catalogVersions();
  assert.deepEqual([...versions.keys()].sort(), templates.map((name) => name.replace(/\.md$/, '')).sort());
  for (const file of templates) {
    const marker = parseMarker(readFileSync(new URL(file, new URL('templates/', references)), 'utf8'));
    const name = file.replace(/\.md$/, '');
    assert.ok(marker, `${file} 缺少管理標記`);
    assert.equal(marker.template, name);
    assert.equal(marker.templateVersion, versions.get(name), `${file} 版本與 catalog.md 不符`);
    assert.equal(marker.sha256, undefined, `${file} 的範本不應預先蓋章`);
  }
});

test('範本有 name 與 description，且只用 catalog.md 記載的佔位符', () => {
  const allowed = documentedPlaceholders();
  for (const file of templates) {
    const text = readFileSync(new URL(file, new URL('templates/', references)), 'utf8');
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)?.[1] ?? '';
    const name = file.replace(/\.md$/, '');
    assert.match(frontmatter, new RegExp(`^name: (\\{\\{NAME_PREFIX\\}\\})?${name}$`, 'm'), `${file} 的 name 與檔名不符`);
    assert.match(frontmatter, /^description: \S/m, `${file} 缺少 description`);
    for (const [, placeholder] of text.matchAll(/\{\{([A-Z_]+)\}\}/g)) {
      assert.ok(allowed.has(placeholder), `${file} 使用未記載的佔位符 ${placeholder}`);
    }
  }
});

test('唯讀範本以 tools 白名單排除檔案寫入工具（Bash 由本文約束）', () => {
  for (const file of templates.filter((name) => name !== 'sdd-implementer.md')) {
    const text = readFileSync(new URL(file, new URL('templates/', references)), 'utf8');
    const tools = /^tools: (.*)$/m.exec(text)?.[1];
    assert.ok(tools, `${file} 必須以 tools 白名單限制工具`);
    assert.doesNotMatch(tools, /\b(Edit|Write|NotebookEdit)\b/, `${file} 授予了寫入工具`);
  }
});

/** 以示範值填入所有佔位符，模擬產生步驟。 @param {string} text */
function fill(text) {
  /** @type {Record<string, string>} */
  const values = {
    NAME_PREFIX: 'demo-', PROJECT_NAME: '示範專案', READONLY_TOOLS: 'Read, Grep, Glob, Bash', OPTIONAL_MCP_TOOLS: '',
    OUTPUT_LANGUAGE: '繁體中文', INSTRUCTION_FILES: 'AGENTS.md', SCOPE_PATHS: 'src/api',
    CHECKS: '1. 註冊：新服務要在每個 API 註冊。檢查方式：比對註冊檔。依據：`AGENTS.md:1`',
  };
  return text.replace(/^\{\{MODEL_LINE\}\}$/m, 'model: sonnet').replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => values[key]);
}

test('每個範本填值並蓋章後都能通過 validate', () => {
  for (const file of templates) {
    const generated = stamp(fill(readFileSync(new URL(file, new URL('templates/', references)), 'utf8')));
    assert.deepEqual(validate(generated, `${agentName(generated)}.md`), [], file);
  }
});
