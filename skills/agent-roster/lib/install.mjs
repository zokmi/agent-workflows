// @ts-check
import { linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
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

/** 讀取檔案原始位元組；不存在時回傳 undefined。 @param {string} path */
function readOptional(path) {
  try {
    return readFileSync(path);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * 保留安裝期間被變更的目的地；已符合候選內容或已有新版時回報對應狀態。
 * @param {string} candidate 已通過驗證的候選內容
 * @param {Buffer | undefined} current 目的地最新內容
 * @returns {{ status: import('./marker.mjs').PlanStatus, written: false }}
 */
function preserveConcurrentChange(candidate, current) {
  const status = planStatus(candidate, current?.toString('utf8'));
  return { status: status === 'Unchanged' || status === 'Newer' ? status : 'Conflict', written: false };
}

/**
 * 依狀態安裝候選子代理。以獨占目錄防止並行安裝，建立時使用不覆蓋的原子操作，更新前核對目的地仍與原內容相同。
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
  const previous = readOptional(destination);
  const status = planStatus(candidate, previous?.toString('utf8'));
  if (status === 'Unchanged') return { status, written: false };
  if ((status === 'Conflict' || status === 'Newer') && !overwrite) return { status, written: false };
  mkdirSync(dirname(destination), { recursive: true });
  assertSafeDestination(destination);
  const lock = join(dirname(destination), `.${basename(destination)}.agent-roster-install`);
  try {
    mkdirSync(lock);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    throw new Error(`目的地正在安裝中或留有安裝鎖：${lock}`);
  }
  try {
    const temporary = join(lock, 'candidate.tmp');
    try {
      writeFileSync(temporary, candidate, { encoding: 'utf8', flag: 'wx' });
      assertSafeDestination(destination);
      const current = readOptional(destination);
      if (previous ? !current?.equals(previous) : current !== undefined) {
        return preserveConcurrentChange(candidate, current);
      }
      if (previous) renameSync(temporary, destination);
      else {
        try {
          linkSync(temporary, destination);
        } catch (error) {
          if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
          assertSafeDestination(destination);
          return preserveConcurrentChange(candidate, readOptional(destination));
        }
      }
    } finally {
      rmSync(temporary, { force: true });
    }
  } finally {
    rmdirSync(lock);
  }
  return { status, written: true };
}
