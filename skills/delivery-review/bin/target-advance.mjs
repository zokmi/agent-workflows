import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { digest, reject } from './delivery-tree.mjs';
import { integrationTree } from './integration-tree.mjs';

/** 由新到舊逐步檢查，不准略過前次核准位置，也不在每次沿用後重設上限。 */
export function historyDistance(rows, original, previous, tree) {
  let seen = false;
  for (const [i,row] of rows.entries()) {
    if (i > 64) reject('target-history-limit');
    if (row.tree !== tree) reject('target-tree-changed');
    if (row.id === previous) seen = true;
    if (row.id === original) {
      if (!seen) reject('target-not-fast-forward');
      return i;
    }
    if (i === 64) reject('target-history-limit');
    if (row.parents.length > 1) reject('target-merge-commit');
    if (!row.parents.length) reject('target-not-fast-forward');
    if (!rows[i+1]) reject('target-history-incomplete');
    if (row.parents[0] !== rows[i+1].id) reject('target-not-fast-forward');
  }
  reject('target-history-incomplete');
}

/** 核實每個目標的獨立評估報告，將穩定輸入與本次報告分開綁定。 */
export function readAssessment(file, target, ref, external) {
  if (!file) reject('target-evidence-missing');
  try {
    const input = JSON.parse(external(file).toString('utf8'));
    if (input.historyImpact === 'dependent') reject('history-dependent');
    if (input.historyImpact !== 'independent') reject('history-impact-unknown');
    if (input.target !== target || input.ref !== ref) reject('target-evidence-changed');
    const bytes = external(input.assessmentReport);
    const assessmentReportDigest = createHash('sha256').update(bytes).digest('hex');
    if (assessmentReportDigest !== input.assessmentReportDigest) reject('target-evidence-changed');
    const report = JSON.parse(bytes.toString('utf8'));
    const fields = ['policyDigest','integrationStrategyDigest','buildInputsDigest','deploymentInputsDigest'];
    if (!fields.every(key => typeof input[key] === 'string' && /^[a-f0-9]{64}$/.test(input[key])) ||
        ![...fields,'target','ref','historyImpact'].every(key => input[key] === report[key]) ||
        ![report.assessor,report.basis].every(s => typeof s === 'string' && s.trim()) ||
        typeof report.assessedAt !== 'string' || !(Date.parse(report.assessedAt) <= Date.now())) {
      reject('target-evidence-changed');
    }
    return { policyDigest: input.policyDigest, assessmentReportDigest,
      historyEvidenceDigest: digest(fields.map(key => input[key])) };
  } catch (error) {
    if (error.reason && error.reason !== 'invalid-proof-path') throw error;
    reject('target-evidence-missing');
  }
}

/** 使用可重建的完整歷程與解析後的分支名稱，拒絕替代物件、淺層及自訂合併策略。 */
export function inspectTarget(git, current, previous, file, external) {
  const { line } = git;
  const ref = line('rev-parse','--symbolic-full-name','--verify','--end-of-options',current.base);
  if (!/^refs\/(heads|remotes)\//.test(ref) || ![ref,ref.replace(/^refs\/(heads|remotes)\//,'')].includes(current.base) ||
      (previous && (previous.original.targetState.ref !== ref || previous.original.base !== current.base))) {
    reject('target-ref-mismatch');
  }
  if (line('rev-parse','--is-shallow-repository') !== 'false' || process.env.GIT_REPLACE_REF_BASE ||
      process.env.GIT_GRAFT_FILE || existsSync(line('rev-parse','--path-format=absolute','--git-path','info/grafts')) ||
      line('for-each-ref','--count=1','--format=%(refname)','refs/replace/')) reject('target-history-incomplete');
  const keys = line('config','--name-only','--list').split(/\r?\n/);
  // 合併可能繼承 diff 的改名設定，或由分支及 pull 改寫預設策略。
  if (keys.some(k=>/^(diff\.(renames|renamelimit)|pull\.twohead|branch\..+\.mergeoptions)$/i.test(k)) ||
      keys.some(k=>/^core\.attributesfile$|^merge\.(.*\.driver|default|renormalize|renames|renamelimit|directoryrenames)$/i.test(k)) ||
      existsSync(line('rev-parse','--path-format=absolute','--git-path','info/attributes'))) reject('unsupported-merge-driver');
  if (keys.some(k=>/^extensions\.partialclone$|^remote\..*\.promisor$/i.test(k))) reject('target-history-incomplete');
  let rows;
  try {
    rows = line('log','--first-parent','-65','--no-notes','--no-show-signature',
      '--format=%H %T %P',current.target,'--').split(/\r?\n/).map(row=>{
      const [id,tree,...parents]=row.trim().split(' ');
      return {id,tree,parents};
    });
  } catch {
    reject('target-history-incomplete');
  }
  if (rows[0]?.id !== current.target) reject('target-history-incomplete');
  const tree = previous?.original.targetState.tree ?? rows[0].tree;
  const advanceCount = historyDistance(rows,previous?.original.target ?? current.target,
    previous?.current.target ?? current.target,tree);
  const assessment = readAssessment(file,current.target,ref,external);
  const integration = integrationTree(git,current);
  if (line('rev-parse','--verify','--end-of-options',ref) !== current.target) reject('target-moved-during-check');
  return {ref,tree,advanceCount,...assessment,...integration};
}
