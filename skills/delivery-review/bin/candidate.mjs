import { reviewPlan } from './capabilities.mjs';
import { options, record, snapshot, verified } from './evidence.mjs';

try {
  const [base, ...args] = process.argv.slice(2);
  const flags = new Set();
  let expected;
  let capabilities;
  let session;
  const allowed = new Set();
  let verify = false;
  let proofs;
  while (args.length) {
    const arg = args.shift();
    if (arg === '--expect' && !expected) {
      expected = args.shift();
      if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error('指紋錯誤');
    } else if (arg === '--capabilities' && !capabilities) {
      capabilities = args.shift();
      if (!capabilities || capabilities.startsWith('-')) throw new Error('缺少能力清單');
    } else if (arg === '--session' && !session) {
      session = args.shift();
      if (!session || (session !== '-' && session.startsWith('-'))) throw new Error('缺少會話清單');
    } else if (arg === '--allow-auditor') {
      const review = args.shift();
      if (!['code-review', 'security-review'].includes(review)) throw new Error('替代範圍錯誤');
      allowed.add(review);
    } else if (arg === '--record' && expected && !verify) {
      proofs = args.splice(0);
    } else if (arg === '--verify' && !verify) verify = true;
    else if (options.includes(arg)) flags.add(arg);
    else throw new Error('參數錯誤');
  }
  if (!base || base.startsWith('-')) throw new Error('缺少基準');
  if ((session && capabilities) || (allowed.size && !session)) throw new Error('須單獨使用會話清單');
  if ((session || capabilities) && (proofs || verify)) throw new Error('能力規劃與證據操作須分開');
  const result = snapshot(base, flags);
  if (capabilities || session) result.plan = reviewPlan(result.reviews, capabilities, session, allowed);
  if ((expected && result.fingerprint !== expected) || (verify && !verified(process.cwd(), result))) {
    process.exitCode = 1;
  } else if (proofs) record(base, flags, result, proofs);
  console.log(JSON.stringify(result, null, 2));
} catch {
  console.error('無法固定候選或記錄證據。請檢查參數、能力清單、證據清單、Git 分支、基準、衝突、檔案權限與差異大小。');
  process.exitCode = 2;
}
