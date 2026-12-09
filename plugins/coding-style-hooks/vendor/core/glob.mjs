// @ts-check

const generatedDirectories = ['**/node_modules/**', '**/obj/**', '**/bin/**', '**/dist/**', '**/coverage/**'];
const generatedFiles = {
  csharp: ['**/*.g.cs', '**/*.g.i.cs', '**/*.{Designer,designer}.cs', '**/*.generated.cs'],
  typescript: ['**/*.generated.ts', '**/*.d.ts', '**/eslint.naming.generated.js'],
};

/**
 * 統一 glob 的路徑分隔符，並去除相對路徑開頭的 ./。
 * @param {string} path
 * @returns {string}
 */
export function normalizeGlobPath(path) {
  return path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
}

/**
 * 遇到星號時，所有已達位置之後的索引都可達。
 * @param {Set<number>} positions
 * @param {number} length
 */
function consumeStar(positions, length) {
  let first = length;
  for (const position of positions) first = Math.min(first, position);
  for (let position = first + 1; position <= length; position++) positions.add(position);
}

/**
 * 以可達位置比對片段內的字面字元、星號及問號，避免近似字串造成重複回溯。
 * @param {string[]} characters
 * @param {string} pattern
 * @param {Set<number>} from
 */
function consumeSegment(characters, pattern, from) {
  let positions = new Set(from);
  for (const token of pattern) {
    if (positions.size === 0) break;
    if (token === '*') {
      consumeStar(positions, characters.length);
      continue;
    }
    const next = new Set();
    for (const position of positions) {
      if (position < characters.length && (token === '?' || token === characters[position])) {
        next.add(position + 1);
      }
    }
    positions = next;
  }
  return positions;
}

/**
 * 依序解析單一片段中的字面與替代項，避免展開所有替代項的組合。
 * @param {string} segment
 */
function segmentChoices(segment) {
  const parts = [];
  let start = 0;
  for (const match of segment.matchAll(/\{([^{}]*)\}/g)) {
    if (!match[1].includes(',')) continue;
    parts.push([segment.slice(start, match.index)], match[1].split(','));
    start = match.index + match[0].length;
  }
  parts.push([segment.slice(start)]);
  return parts;
}

/**
 * 比對單一路徑片段，合併各替代項已達的字元位置。
 * @param {string} name
 * @param {string[][]} parts
 */
function matchesSegment(name, parts) {
  const characters = Array.from(name);
  let positions = new Set([0]);
  for (const choices of parts) {
    const next = new Set();
    for (const choice of choices) {
      for (const position of consumeSegment(characters, choice, positions)) next.add(position);
    }
    if (next.size === 0) return false;
    positions = next;
  }
  return positions.has(characters.length);
}

/**
 * 比對相對路徑與區分大小寫的 glob。單一片段內可使用 *、? 與 {a,b}，
 * 整段 ** 可比對零層或多層。斜線與反斜線均視為路徑分隔符。
 * @param {string} path 相對於 Git 根目錄或非 Git 情境的當前目錄。
 * @param {string} pattern 相對於同一根目錄的 glob。
 * @returns {boolean}
 */
export function matchesGlob(path, pattern) {
  const pathSegments = normalizeGlobPath(path).split('/');
  const patternSegments = normalizeGlobPath(pattern).split('/');
  let reachable = new Set([0]);

  for (const segment of patternSegments) {
    if (segment === '**') {
      consumeStar(reachable, pathSegments.length);
      continue;
    }

    const parts = segmentChoices(segment);
    const next = new Set();
    for (const index of reachable) {
      if (index < pathSegments.length && matchesSegment(pathSegments[index], parts)) next.add(index + 1);
    }
    if (next.size === 0) return false;
    reachable = next;
  }
  return reachable.has(pathSegments.length);
}

/**
 * 判斷路徑是否命中全域產物或語言的有效排除規則。
 * @param {string} path 相對於 Git 根目錄或目前目錄。
 * @param {'csharp'|'typescript'} language
 * @param {import('./config-loader.mjs').EffectiveConfig} config
 * @returns {boolean}
 */
export function isExcluded(path, language, config) {
  return exclusionPatterns(language, config).some(pattern => matchesGlob(path, pattern));
}

/**
 * 列出輕量檢查器與產物共用的語言排除規則。
 * @param {'csharp'|'typescript'} language
 * @param {import('./config-loader.mjs').EffectiveConfig} config
 * @returns {string[]} 全域產物與語言的有效排除樣式。
 */
export function exclusionPatterns(language, config) {
  return [...generatedDirectories, ...generatedFiles[language], ...config[language].excludes];
}
