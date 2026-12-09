// @ts-check
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import { planStatus, validate } from './marker.mjs';

/**
 * 確認目的地可安全寫入：路徑上每一個已存在的層級都不是符號連結或 junction，目的地不是硬連結。
 * 以 lstat 逐層檢查，避免順著連結把子代理寫到預期以外的位置。
 * @param {string} destination 目的地檔案路徑
 */
export function assertSafeDestination(destination) {
  const full = resolve(destination);
  const { root } = parse(full);
  let current = root;
  for (const part of full.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new Error(`路徑含符號連結或 junction，拒絕寫入：${current}`);
    if (current === full && stat.nlink > 1) throw new Error(`目的地是硬連結，拒絕寫入：${full}`);
  }
}

/** 讀取檔案；不存在時回傳 undefined。 @param {string} path */
function readOptional(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * 依狀態安裝候選子代理：判定與寫入在同一次執行完成，寫入時先寫暫存檔再改名取代，避免寫一半或檢查後被換掉。
 * @param {string} candidatePath 已蓋章的候選檔
 * @param {string} destination 目的地檔案路徑
 * @param {{ overwrite?: boolean }} [options] overwrite 為 true 時，Conflict 與 Newer 也寫入（須取得使用者針對該檔的同意）
 * @returns {{ status: import('./marker.mjs').PlanStatus, written: boolean }}
 */
export function installAgent(candidatePath, destination, { overwrite = false } = {}) {
  const candidate = readFileSync(candidatePath, 'utf8');
  const problems = validate(candidate, basename(destination));
  if (problems.length) throw new Error(`候選檔未通過驗證：${problems.join('；')}`);
  assertSafeDestination(destination);
  const status = planStatus(candidate, readOptional(destination));
  if (status === 'Unchanged') return { status, written: false };
  if ((status === 'Conflict' || status === 'Newer') && !overwrite) return { status, written: false };
  mkdirSync(dirname(destination), { recursive: true });
  assertSafeDestination(destination);
  const temporary = join(dirname(destination), `.${basename(destination)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, candidate, { encoding: 'utf8', flag: 'wx' });
    renameSync(temporary, destination);
  } finally {
    rmSync(temporary, { force: true });
  }
  return { status, written: true };
}
