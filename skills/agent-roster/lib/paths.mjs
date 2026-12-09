// @ts-check
import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

/** 路徑比對用的鍵；Windows 不分大小寫。 @param {string} path */
export function pathKey(path) {
  const full = resolve(path);
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

/**
 * 判斷是否為 Windows 遠端或裝置路徑（`\\host\share`、`//host/share`、`\\?\`）。
 * 讀取這類路徑會發起 SMB／WebDAV 連線並自動送出登入者的 NTLM 認證，掃描時一律拒絕。
 * @param {string} path 原始或解析後的路徑
 */
export function isRemotePath(path) {
  return process.platform === 'win32' && /^[\\/]{2}/.test(path);
}

/**
 * 判斷路徑字串是否為本機路徑，且位於任一允許的根目錄之內（含根目錄本身）。只比對字串，不追蹤連結。
 * @param {string} path 要檢查的路徑
 * @param {string[]} roots 允許的根目錄
 */
export function isWithin(path, roots) {
  if (isRemotePath(path) || isRemotePath(resolve(path))) return false;
  const key = pathKey(path);
  return roots.some((root) => {
    const base = pathKey(root);
    return key === base || key.startsWith(base.endsWith(sep) ? base : base + sep);
  });
}

/** 取得可信根目錄展開連結後的實際路徑；無法取得時沿用原路徑。 @param {string} root */
export function realRoot(root) {
  try {
    return realpathSync.native(root);
  } catch {
    return resolve(root);
  }
}

/**
 * 非 Windows：以 realpath 取得實際路徑（不存在的尾段沿用字串），交由核心處理連結與 `..`，避免字串解析與核心解析不一致。
 * @param {string} target 絕對路徑
 */
function posixRealPath(target) {
  const rest = [];
  let current = target;
  for (;;) {
    try {
      return join(realpathSync.native(current), ...rest);
    } catch {
      const parent = dirname(current);
      if (parent === current) return target;
      rest.unshift(basename(current));
      current = parent;
    }
  }
}

/**
 * Windows：從根目錄逐層走訪到目標，遇到符號連結或 junction 時以 readlink 取得目標（不開啟目標，避免連到遠端共享），
 * 確認目標在根目錄內後，從連結的實際位置繼續走訪。Windows 會先在字串上處理 `..` 再跟隨連結，與 resolve 一致。
 * @param {string} target 絕對路徑 @param {string} root 起點（已展開的根目錄） @param {string[]} roots 允許的根目錄（已展開）
 * @param {number} hops 剩餘可展開的連結數
 * @returns {string | undefined}
 */
function windowsRealPath(target, root, roots, hops) {
  let current = root;
  const rootDevice = lstatSync(root, { throwIfNoEntry: false })?.dev;
  const parts = relative(root, target).split(sep).filter(Boolean);
  for (const [index, part] of parts.entries()) {
    const next = join(current, part);
    let stat;
    try {
      stat = lstatSync(next);
    } catch {
      return join(next, ...parts.slice(index + 1)); // 不存在的路徑讀取時自然失敗，不會連到外部。
    }
    if (!stat.isSymbolicLink()) {
      // 指向其他磁碟區的掛載點不會被判為連結，以磁碟區編號不同擋下。
      if (rootDevice !== undefined && stat.dev !== rootDevice) return undefined;
      current = next;
      continue;
    }
    if (hops <= 0) return undefined;
    let link;
    try {
      link = readlinkSync(next);
    } catch {
      return undefined;
    }
    if (isRemotePath(link)) return undefined;
    const linked = resolve(dirname(next), link);
    const base = roots.find((candidate) => isWithin(linked, [candidate]));
    if (!base) return undefined;
    const real = windowsRealPath(linked, base, roots, hops - 1);
    if (!real) return undefined;
    current = real;
    hops -= 1;
  }
  return current;
}

/**
 * 取得展開所有連結後的實際路徑，且確認它與路徑上的每個連結都留在允許的根目錄內的本機位置；
 * 離開根目錄、指向遠端或無法讀取連結時回傳 undefined。根目錄本身視為可信，先展開為實際路徑再比對。
 * @param {string} path 要檢查的路徑
 * @param {string[]} roots 允許的根目錄
 * @returns {string | undefined}
 */
export function safeRealPath(path, roots) {
  const target = resolve(path);
  if (isRemotePath(path) || isRemotePath(target)) return undefined;
  const logicalRoot = roots.find((candidate) => isWithin(target, [candidate]));
  if (!logicalRoot) return undefined;
  const realRoots = roots.map(realRoot);
  const start = realRoot(logicalRoot);
  const rebased = join(start, relative(resolve(logicalRoot), target));
  const real = process.platform === 'win32' ? windowsRealPath(rebased, start, realRoots, 16) : posixRealPath(rebased);
  return real !== undefined && isWithin(real, realRoots) ? real : undefined;
}

/**
 * 判斷路徑本身與路徑上的連結都留在允許的根目錄內的本機位置。
 * @param {string} path 要檢查的路徑
 * @param {string[]} roots 允許的根目錄
 */
export function isSafeLocal(path, roots) {
  return safeRealPath(path, roots) !== undefined;
}
