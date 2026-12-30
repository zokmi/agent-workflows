import {execFileSync} from 'node:child_process';

import {homedir} from 'node:os';

let deadline;

/** 審查專用分支查詢。Git 失敗時交由監督程序拒絕，不視為普通分支。 */
export function reviewBranch(cwd){
  return boundedGit(['-C',cwd,'branch','--show-current'],{
    cwd:homedir(),windowsHide:true,encoding:'utf8',stdio:'pipe',
  }).trim();
}

/** 只在獨立 Hook 工作程序啟用，所有倉庫共用同一個截止時間。 */
export function startBudget(milliseconds){
  deadline=performance.now()+milliseconds;
}

/** 以單調時鐘核對總預算，禁止把零傳成無限等待。 */
export function gitTimeout(end,now=performance.now()){
  const remaining=Math.floor(end-now);
  if(!Number.isFinite(remaining)||remaining<1){
    throw Object.assign(new Error('審查逾時'),{reason:'verification-timeout'});
  }
  return Math.min(5000,remaining);
}

/** 保留一般 CLI 的執行契約。工作程序對每一次 Git 呼叫套用剩餘預算。 */
export function boundedGit(args,options,end=deadline,exe='git',command=args){
  if(end===undefined)return execFileSync(exe,command,options);
  const timeout=gitTimeout(end);
  try{
    const bytes=execFileSync(exe,command,{...options,timeout,killSignal:'SIGKILL'});
    gitTimeout(end);
    return bytes;
  }catch(error){
    if(error.code==='ETIMEDOUT')gitTimeout(0);
    throw error;
  }
}

/** 到期邊界與 readEvidence 使用相同判定。 */
export function expiryReason(expires,now=Date.now()){
  return expires<=now?'evidence-expired':null;
}

/** 比對已核實的候選資料，只產生原因代碼，不以此結果授權沿用。 */
export function difference(before,now){
  if(['repository','worktree','branch','base','flags','reviews'].some(key=>
    JSON.stringify(before[key])!==JSON.stringify(now[key])))return 'review-scope-changed';
  if(before.target!==now.target)return 'target-changed';
  if(before.mergeBase!==now.mergeBase)return 'merge-base-changed';
  if(before.head!==now.head&&(now.parents?.length!==1||now.parents[0]!==before.head))return 'parent-mismatch';
  if(before.deliveryTree!==now.deliveryTree)return 'delivery-tree-mismatch';
  if(before.rawDigest!==now.rawDigest)return 'raw-content-mismatch';
  if(before.indexTree!==now.indexTree)return 'index-tree-mismatch';
  return null;
}

const actions=new Map([
  ['evidence-missing','review'],['invalid-evidence','review'],
  ['evidence-expired','refresh-review-evidence'],['review-scope-changed','review'],
  ['merge-base-changed','review'],['raw-content-mismatch','review'],
  ['delivery-tree-mismatch','review'],['parent-mismatch','review'],
  ['index-tree-mismatch','check-index'],['target-changed','review'],
  ['fingerprint-mismatch','check-candidate'],['verification-timeout','retry-verification'],
  ['git-unavailable','check-environment'],['verification-failed','review'],
]);

/** 拒絕時僅輸出白名單，不能由錯誤訊息推導路徑、命令或機密。 */
export function rejected(code){
  const reason=actions.has(code)?code:'verification-failed';
  return {status:'rejected',verified:false,commitReady:false,pushReady:false,
    reasons:[reason],next:actions.get(reason)};
}

/** 舊紀錄不具備完整交付樹，以 null 表示無就緒資訊。 */
export function explainResult({evidence,reason}){
  if(!evidence)return rejected(reason);
  if(evidence.commitReady===false)return rejected('index-tree-mismatch');
  return {status:'verified',verified:true,commitReady:evidence.commitReady??null,
    pushReady:evidence.pushReady??null,reasons:[],next:evidence.pushReady===false?'check-head':'none'};
}
