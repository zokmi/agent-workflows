import {gitCommands} from './common.mjs';

// 僅比對原始完整字串，不裁切、不展開、不正規化 Shell 語法。
const queries=new Set([
  'git status','git status -s','git status -sb','git status --short',
  'git status --porcelain','git status --branch','git --version',
  'git branch --show-current','git rev-parse HEAD','git diff --stat',
  'git diff --cached --stat','git diff --check',
]);

/** 主程序及工作程序分別驗證原始輸入，拒絕未知入口或損壞資料。 */
export function parseInput(kind,raw){
  if(!['commit','push'].includes(kind)||raw.length>8*1024*1024)throw Error('invalid input');
  const input=JSON.parse(raw);
  if(typeof input?.tool_input?.command!=='string')throw Error('invalid input');
  return input;
}

/** 僅接受固定查詢，兩種操作都須由現有解析器確認沒有命中。 */
export function isSimpleQuery(input,parse=gitCommands){
  const {tool_name:tool,tool_input:{command}}=input;
  if(!['Bash','PowerShell'].includes(tool)||command.length>256||!queries.has(command))return false;
  return ['commit','push'].every(kind=>{
    const matches=parse(command,kind,tool);
    return Array.isArray(matches)&&matches.length===0;
  });
}
