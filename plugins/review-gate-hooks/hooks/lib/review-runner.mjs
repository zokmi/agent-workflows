import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {emitPreToolUse} from './common.mjs';

const worker=fileURLToPath(new URL('./review-worker.mjs',import.meta.url));
const failure={decision:'deny',message:'審查無法完成，請重新驗證交付候選。'};
const expired={decision:'deny',message:'審查逾時，請重新驗證交付候選。'};

/** 子程序必須正常退出且只傳回一個結構正確的結果。 */
function decode(output){
  try{
    const data=JSON.parse(output);
    if(data?.decision==='pass'&&Object.keys(data).length===1)return data;
    if(['ask','deny'].includes(data?.decision)&&typeof data.message==='string'&&
       data.message.trim()&&Object.keys(data).length===2)return data;
  }catch{ /* 不回顯子程序輸出 */ }
  return failure;
}

/** 獨立監督阻塞的 Git 與檔案操作。只接受第一個終止結果，超時後不等待子程序退出。 */
export function supervise(kind,input,{exe=process.execPath,args,limit=12000}={}){
  const deadline=performance.now()+limit;
  return new Promise(resolve=>{
    let child,done=false,output='';
    const timer=setTimeout(()=>finish(expired),limit);
    /** 先鎖定決策，避免遲到的 close 或 error 覆寫拒絕。 */
    function finish(result){
      if(done)return;
      done=true;
      clearTimeout(timer);
      resolve(performance.now()>=deadline?expired:result);
      if(child&&child.exitCode===null){
        child.stdin.destroy();
        child.stdout.destroy();
        child.kill('SIGKILL');
        child.unref();
      }
    }
    if(limit<1)return finish(expired);
    try{
      child=spawn(exe,args??[worker,kind,String(Date.now()+Math.min(10000,limit))],{
        windowsHide:true,stdio:['pipe','pipe','ignore'],
      });
      child.on('error',()=>finish(failure));
      child.stdin.on('error',()=>finish(failure));
      child.stdout.on('error',()=>finish(failure));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data',chunk=>{
        output+=chunk;
        if(output.length>16384)finish(failure);
      });
      child.on('close',(code,signal)=>finish(code===0&&!signal?decode(output):failure));
      child.stdin.end(input);
    }catch{finish(failure);}
  });
}

/** 模組載入也計入預算。未完成初始化時不得因事件迴圈清空而無輸出。 */
async function checkQuery(kind,raw,deadline){
  const end=Math.min(deadline,performance.now()+10000);
  let timer;
  const timeout=new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('timeout')),Math.max(1,end-performance.now()));
  });
  try{
    const {parseInput,isSimpleQuery}=await Promise.race([import('./review-input.mjs'),timeout]);
    if(!isSimpleQuery(parseInput(kind,raw)))return false;
    // 仍核對實際工作模組及兩支入口，避免損壞的安裝被視為成功。
    const module=await Promise.race([import('./review-worker.mjs'),timeout]);
    if(typeof module.review!=='function'||performance.now()>=end)throw Error('invalid worker');
    return true;
  }finally{clearTimeout(timer);}
}

/** 將 stdin 等待時間計入宿主預算。只有明確通過時才不輸出決策。 */
export async function runReviewGate(kind){
  const deadline=performance.now()+12000;
  const timer=setTimeout(()=>process.stdin.destroy(new Error('timeout')),12000);
  let result=failure;
  try{
    let input='';
    process.stdin.setEncoding('utf8');
    for await(const chunk of process.stdin){
      input+=chunk;
      if(input.length>8*1024*1024)throw Error('oversized');
    }
    clearTimeout(timer);
    if(await checkQuery(kind,input,deadline)){
      result={decision:'pass'};
    }else{
      result=await supervise(kind,input,{limit:deadline-performance.now()});
    }
    if(performance.now()>=deadline)result=expired;
  }catch{
    result=performance.now()>=deadline?expired:failure;
  }finally{clearTimeout(timer);}
  if(result.decision!=='pass')emitPreToolUse(result.decision,result.message);
}
