import { branchPolicy } from './branch.mjs';
import { boundedGit, difference, expiryReason } from './verification.mjs';
import { createHash } from 'node:crypto';
import { deliveryTree, digest, reject } from './delivery-tree.mjs';
import { compareAdvanced, compareDelivery } from './equivalence.mjs';
import { lstatSync, readFileSync, readlinkSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** 從目標倉庫讀取 Git 資料，失敗時不得產出部分指紋。 */
function git(...args) {
  // 從家目錄啟動，避免 Windows 優先找到待審工作樹內的 git.exe。
  return boundedGit(['-C', process.cwd(), ...args], {
    cwd: homedir(), env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, windowsHide: true, stdio: 'pipe', maxBuffer: 128 * 1024 * 1024,
  });
}

/** 解析單行輸出，保留路徑尾端空格。 */
function line(...args) {
  return git(...args).toString().replace(/\r?\n$/, '');
}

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

/** 對每段資料分別雜湊，避免路徑或二進位內容的分隔歧義。 */
export function snapshot(base, flags) {
  const worktree = line('rev-parse', '--show-toplevel');
  process.chdir(worktree);
  const repository = line('rev-parse', '--path-format=absolute', '--git-common-dir');
  const branch = line('branch', '--show-current');
  const head = line('rev-parse', '--verify', 'HEAD');
  const target = line('rev-parse', '--verify', '--end-of-options', base + '^{commit}');
  const mergeBase = line('merge-base', '--all', target, head);
  if (!branch || mergeBase.includes('\n') || git('ls-files', '-u').length) {
    throw new Error('請先確認分支、唯一共同祖先及衝突狀態');
  }
  const reviews = required(branch, flags);
  const identity = { repository, worktree, branch, head, target, mergeBase, reviews };
  const hash = createHash('sha256');
  const add = data => hash.update(createHash('sha256').update(data).digest());
  add(JSON.stringify(identity));
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--binary', '--no-color', '--ignore-submodules=none'];
  add(git(...diff, '--cached', head, '--'));
  add(git(...diff, '--'));
  const paths = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(git('ls-files', '-z', '--others', '--exclude-standard')).split('\0');
  for (const path of paths) {
    if (!path) continue;
    const stat = lstatSync(path);
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error('請另行確認特殊檔案或巢狀倉庫');
    add(JSON.stringify([path, stat.mode]));
    add(stat.isSymbolicLink() ? readlinkSync(path, { encoding: 'buffer' }) : readFileSync(path));
  }
  return { ...identity, branchPolicy: branchPolicy(branch), fingerprint: hash.digest('hex') };
}

/** 定位每個 worktree 的私有紀錄。 */
export function evidencePath() {
  return join(line('rev-parse', '--absolute-git-dir'), 'delivery-review.json');
}

/** 只接受完整清單與逐項證據 SHA-256，禁止自由文字。 */
export function valid(result, proofs) {
  return Array.isArray(proofs) && result.reviews.length === proofs.length &&
    result.reviews.every(name => proofs.some(entry =>
      typeof entry === 'string' && entry.startsWith(name + '=') && /^[a-f0-9]{64}$/.test(entry.slice(name.length + 1))));
}

/** 只讀取一般檔，拒絕超長、無效或未知版本的證據。 */
export function readEvidence(detailed=false) {
  const path = evidencePath();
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
export function saveEvidence(data, confirm) {
  const path = evidencePath();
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
export function record(base, flags, result, proofs) {
  if (!valid(result, proofs)) throw new Error('證據不完整');
  saveEvidence({ base, flags: [...flags], fingerprint: result.fingerprint, proofs }, () => {
    if (snapshot(base, flags).fingerprint !== result.fingerprint) reject('candidate-changed');
  });
}

/** 在候選已定位到工作樹根目錄後取得完整交付基準。 */
export function capture(base, flags, result, inspect) {
  return { ...result, base, flags: [...flags].sort(), ...deliveryTree(inspect) };
}


/** 核對精確候選。僅缺少紀錄可回傳 null，其他錯誤不得降級為對話審查。 */
export function verifyDetailed(cwd,expected,request){
  const previous=process.cwd();
  const fail=reason=>({evidence:false,reason});
  try{
    process.chdir(cwd);
    const data=readEvidence(true);
    if(!data)return {evidence:null,reason:'evidence-missing'};
    const {base,flags,fingerprint,proofs}=data;
    const selected=new Set(flags);
    const result=snapshot(base,selected);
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
        if(state.ref!==line('rev-parse','--symbolic-full-name','--verify','--end-of-options',base)||
           state.tree!==line('rev-parse','--verify',result.target+'^{tree}'))return fail('target-changed');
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
    return {evidence:result};
  }catch(error){
    return fail(error.reason??(error.code==='ENOENT'||error.status!=null?'git-unavailable':'verification-failed'));
  }finally{
    process.chdir(previous);
  }
}

/** 保留原本的三態介面，Hook 不會因診斷功能改變證據要求。 */
export function verified(cwd,expected,request){
  return verifyDetailed(cwd,expected,request).evidence;
}

export const options = ['--feature', '--security', '--bdd', '--sql'];
