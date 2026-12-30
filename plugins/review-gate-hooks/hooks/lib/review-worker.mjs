import {isEntryPoint} from './common.mjs';
import {parseInput} from './review-input.mjs';
import {readFileSync} from 'node:fs';
import {startBudget} from './verification.mjs';
import {evaluateCommit} from '../commit-review-gate.mjs';
import {evaluatePush} from '../push-review-guard.mjs';

/** 隔離同步審查。輸入損壞或工作失敗時由監督程序產生固定拒絕訊息。 */
export function review(){
  const [kind,until]=process.argv.slice(2);
  const remaining=Math.min(10000,Number(until)-Date.now());
  if(!Number.isFinite(remaining)||remaining<1)throw Error('timeout');
  const end=performance.now()+remaining;
  startBudget(remaining);
  const input=parseInput(kind,readFileSync(0,'utf8'));
  const decision=kind==='commit'?evaluateCommit(input):evaluatePush(input);
  if(performance.now()>=end)throw Error('timeout');
  return decision??{decision:'pass'};
}

if(isEntryPoint(import.meta.url)){
  try{process.stdout.write(JSON.stringify(review()));}
  catch{process.exitCode=1;}
}
