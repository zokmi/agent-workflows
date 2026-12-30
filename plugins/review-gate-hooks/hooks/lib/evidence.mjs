import { branchPolicy } from './branch.mjs';
import { difference, expiryReason } from './verification.mjs';
import { createHash } from 'node:crypto';
import { deliveryTree, digest, reject } from './delivery-tree.mjs';
import { compareAdvanced, compareDelivery } from './equivalence.mjs';
import { lstatSync, readFileSync, readlinkSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { createGitContext } from './git-context.mjs';
import { join } from 'node:path';

/** 依分支及人工核對的風險組合應做審查。 */
function required(branch, flags) {
  const policy = branchPolicy(branch);
  const feature = policy.feature || flags.has('--feature');
  const reviews = ['code-review'];
  if (feature || policy.hotfix || flags.has('--security')) reviews.push('security-review');
  if (feature) reviews.push('iso27001-secure-code-review');
  if (flags.has('--bdd')) reviews.push('bdd-skills:bdd-scenario-audit');
  if (flags.has('--sql')) reviews.push('sql-migration-review');
  return reviews;
}

/** 重新解析所有可變的 ref 與共同祖先，不將分支或提交放入操作層快取。 */
function identityOf(base, flags, { worktree, repository, line }) {
  const branch = line('branch', '--show-current');
  const head = line('rev-parse', '--verify', 'HEAD');
  const target = line('rev-parse', '--verify', '--end-of-options', base + '^{commit}');
  const mergeBase = line('merge-base', '--all', target, head);
  if (!branch || mergeBase.includes('\n')) throw new Error('請先確認分支及唯一共同祖先');
  return { repository, worktree, branch, head, target, mergeBase, reviews: required(branch, flags) };
}

/** 取得公開候選，內部的乾淨狀態不寫入 JSON 或指紋。 */
export function snapshot(base, flags, context = createGitContext()) {
  return takeSnapshot(base, flags, context).result;
}

/** 對每段資料分別雜湊，避免路徑或二進位內容的分隔歧義。 */
function takeSnapshot(base, flags, context) {
  const { worktree, git } = context;
  const identity = identityOf(base, flags, context);
  if (git('ls-files', '-u').length) throw new Error('請先確認衝突狀態');
  const hash = createHash('sha256');
  const add = data => hash.update(createHash('sha256').update(data).digest());
  add(JSON.stringify(identity));
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--binary', '--no-color', '--ignore-submodules=none'];
  // 只留下長度與雜湊，避免同時持有兩份大型二進位差異。
  let clean = true;
  for (const args of [['--cached', identity.head, '--'], ['--']]) {
    const bytes = git(...diff, ...args);
    add(bytes);
    if (bytes.length) clean = false;
  }
  const paths = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(git('ls-files', '-z', '--others', '--exclude-standard')).split('\0');
  for (const path of paths) {
    if (!path) continue;
    const file = join(worktree, path);
    const stat = lstatSync(file);
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error('請另行確認特殊檔案或巢狀倉庫');
    add(JSON.stringify([path, stat.mode]));
    add(stat.isSymbolicLink() ? readlinkSync(file, { encoding: 'buffer' }) : readFileSync(file));
  }
  const result = { ...identity, branchPolicy: branchPolicy(identity.branch), fingerprint: hash.digest('hex') };
  return { result, clean: clean && !paths.some(Boolean) };
}

/** 定位每個 worktree 的私有紀錄。 */
export function evidencePath(context = createGitContext()) {
  return join(context.gitDir, 'delivery-review.json');
}

/** 只接受完整清單與逐項證據 SHA-256，禁止自由文字。 */
export function valid(result, proofs) {
  return Array.isArray(proofs) && result.reviews.length === proofs.length &&
    result.reviews.every(name => proofs.some(entry =>
      typeof entry === 'string' && entry.startsWith(name + '=') && /^[a-f0-9]{64}$/.test(entry.slice(name.length + 1))));
}

/** 只讀取一般檔，拒絕超長、無效或未知版本的證據。 */
export function readEvidence(detailed = false, context) {
  const path = evidencePath(context);
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile() || stat.size > 16384) reject('invalid-evidence');
  let data;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    reject('invalid-evidence');
  }
  if (!data || typeof data.base !== 'string' || !data.base || data.base.startsWith('-') ||
      !Array.isArray(data.flags) || data.flags.some(flag => !options.includes(flag)) ||
      !/^[a-f0-9]{64}$/.test(data.fingerprint)) reject('invalid-evidence');
  if (data.schemaVersion === 2 || data.schemaVersion === 3) {
    const { checksum, ...body } = data;
    if (digest(body) !== checksum || data.current?.fingerprint !== data.fingerprint ||
        data.baseline !== digest(data.original) || !valid(data.original, data.proofs) ||
        !Number.isFinite(data.expires)) reject(detailed?'invalid-evidence':'invalid-or-expired-evidence');
    if(expiryReason(data.expires))reject(detailed?'evidence-expired':'invalid-or-expired-evidence');
    if (data.schemaVersion === 3 && (!data.original.targetState || !data.current.targetState ||
        data.original.targetState.advanceCount !== 0 || data.original.targetState.policyDigest !== data.reviewContext?.policyDigest ||
        data.current.targetState.policyDigest !== data.reviewContext?.policyDigest)) reject('invalid-evidence');
  } else if (Object.keys(data).sort().join(',') !== 'base,fingerprint,flags,proofs') reject('invalid-evidence');
  return data;
}

/** 以專屬鎖序列化寫入，完成最後一次核對才原子替換舊紀錄。 */
export function saveEvidence(data, confirm, context) {
  const path = evidencePath(context);
  const lock = path + '.lock';
  const json = JSON.stringify(data);
  if (Buffer.byteLength(json) > 16384) reject('oversized-evidence');
  writeFileSync(lock, '', { mode: 0o600, flag: 'wx' });
  try {
    writeFileSync(lock, json);
    confirm();
    renameSync(lock, path);
  } catch (error) {
    unlinkSync(lock);
    throw error;
  }
}

/** 舊式記錄只能精確核對。 */
export function record(base, flags, result, proofs, context = createGitContext(result.worktree)) {
  if (!valid(result, proofs)) throw new Error('證據不完整');
  saveEvidence({ base, flags: [...flags], fingerprint: result.fingerprint, proofs }, () => {
    const fresh = createGitContext(result.worktree);
    if (fresh.gitDir !== context.gitDir || snapshot(base, flags, fresh).fingerprint !== result.fingerprint) {
      reject('candidate-changed');
    }
  }, context);
}

/** 在候選已定位到工作樹根目錄後取得完整交付基準。 */
export function capture(base, flags, result, inspect) {
  return { ...result, base, flags: [...flags].sort(), ...deliveryTree(inspect, result.worktree) };
}


/** 僅將穩定的錯誤代碼交給 Hook 或診斷輸出。 */
function verificationError(error) {
  const unavailable = error.code === 'ENOENT' || error.status != null;
  return { evidence: false, reason: error.reason ?? (unavailable ? 'git-unavailable' : 'verification-failed') };
}

/** 僅在範圍一致且可再次核實內容時共用快照。舊版有變動時仍需重算完整指紋。 */
function canShare(data, { base, flags }, current) {
  return data && (data.schemaVersion || current.clean) && data.base === base &&
    digest([...flags].sort()) === digest([...data.flags].sort());
}

/** CLI 在同一個操作內建立快照，僅當紀錄和請求的基準、旗標皆一致時共用。 */
export function verifyRequest(context, request) {
  const { base, flags, expected } = request;
  // 前後讀取紀錄，防止快照期間被替換。候選錯誤及 --expect 的優先順序維持不變。
  let before;
  let failure;
  try {
    before = readEvidence(true, context);
  } catch (error) {
    failure = verificationError(error);
  }
  const current = takeSnapshot(base, flags, context);
  const { result } = current;
  if (expected && result.fingerprint !== expected) {
    return { result, detail: { evidence: false, reason: 'fingerprint-mismatch' } };
  }
  if (failure) return { result, detail: failure };
  try {
    const shared = canShare(before, request, current) ? result : undefined;
    const detail = verifyStored(context, before, result, request, shared);
    return { result, detail };
  } catch (error) {
    return { result, detail: verificationError(error) };
  }
}

/** Hook 必須自行取得快照，外部提供的預期指紋只能用來比對。 */
export function verifyDetailed(cwd, expected, request) {
  try {
    const context = createGitContext(cwd);
    return verifyStored(context, readEvidence(true, context), expected, request);
  } catch (error) {
    return verificationError(error);
  }
}

/** 僅缺少紀錄可回傳 null，其他錯誤不得降級為對話審查。 */
function verifyStored(context, data, expected, request, current) {
  const fail = reason => ({ evidence: false, reason });
  if (!data) return { evidence: null, reason: 'evidence-missing' };
  const {base,flags,fingerprint,proofs}=data;
  const selected=new Set(flags);
  const result = current ? { ...current } : snapshot(base, selected, context);
  // 先複查身分，後續再以交付樹或乾淨狀態確認其間的工作檔變動。
  if (current) {
    const latest = identityOf(base, selected, context);
    if (latest.branch !== result.branch) return fail('review-scope-changed');
    if (latest.head !== result.head) return fail('fingerprint-mismatch');
    if (latest.target !== result.target) return fail('target-changed');
    if (latest.mergeBase !== result.mergeBase) return fail('merge-base-changed');
  }
  const exact=(!expected||expected.fingerprint===result.fingerprint)&&fingerprint===result.fingerprint;
  if(data.schemaVersion===2||data.schemaVersion===3){
    if(request&&(request.base!==base||digest([...request.flags].sort())!==digest(flags))){
      return fail('review-scope-changed');
    }
    if(!exact&&!request?.explain)return fail('fingerprint-mismatch');
    const before=data.current;
    const identity=difference(before,{...before,...result});
    if(identity&&identity!=='parent-mismatch')return fail(identity);
    if(!valid(result,proofs))return fail('invalid-evidence');
    const now=capture(base,selected,result);
    const change=difference(before,now);
    if(change)return fail(change);
    if(!exact)return fail('fingerprint-mismatch');
    if(data.schemaVersion===3){
      // 精確驗證不走訪前進歷程，也不建立新證據。
      const state=before.targetState;
      if(state.ref!==context.line('rev-parse','--symbolic-full-name','--verify','--end-of-options',base)||
         state.tree!==context.line('rev-parse','--verify',result.target+'^{tree}'))return fail('target-changed');
      now.targetState=state;
    }
    const comparison=data.schemaVersion===3?compareAdvanced(data.original,before,now):compareDelivery(data.original,now);
    if(!comparison.equivalent)return fail(comparison.reasons[0]);
    if(digest(now)!==digest(before))return fail('fingerprint-mismatch');
    if(expiryReason(data.expires))return fail('evidence-expired');
    result.commitReady=now.indexTree===now.deliveryTree;
    result.pushReady=result.commitReady&&now.headTree===now.deliveryTree;
  }else{
    if(!exact)return fail('fingerprint-mismatch');
    if(!valid(result,proofs))return fail('invalid-evidence');
  }
  // 回傳成功前重新定位私有紀錄，避免工作樹的 .git 在查詢期間改指別處。
  const fresh = createGitContext(context.worktree);
  if (['worktree', 'repository', 'gitDir'].some(key => fresh[key] !== context[key])) {
    return fail('review-scope-changed');
  }
  // 舊版沒有交付樹可再次核對，必須在身分複查後確認仍無任何差異。
  if (current && !data.schemaVersion &&
      fresh.git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none').length) {
    return fail('fingerprint-mismatch');
  }
  if (digest(readEvidence(true, fresh)) !== digest(data)) return fail('invalid-evidence');
  return { evidence: result };
}

/** 保留原本的三態介面，Hook 不會因診斷功能改變證據要求。 */
export function verified(cwd,expected,request){
  return verifyDetailed(cwd,expected,request).evidence;
}

export const options = ['--feature', '--security', '--bdd', '--sql'];
