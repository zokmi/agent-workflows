import { rejectDirectEntry } from '../../agent-roster/lib/cli-entry.mjs';
import { parseRequest } from '../lib/options.mjs';
import { executeRequest } from '../lib/operations.mjs';
import { rejected } from './verification.mjs';

rejectDirectEntry(import.meta, 'delivery-review');

/** 由統一 CLI 呼叫，保留工具原有的輸出和結束碼。 */
export function runCommand() {
  let checking = false;
  try {
    const request = parseRequest(process.argv.slice(2));
    checking = request.explain;
    const { output, code } = executeRequest(request);
    process.exitCode = code;
    console.log(JSON.stringify(output, null, 2));
  } catch (error) {
    if(checking){
      console.log(JSON.stringify(rejected(error.reason??(error.status!=null||error.code==='ENOENT'?'git-unavailable':'verification-failed'))));
      process.exitCode=error.reason?1:2;
    }else if (error.reason) {
      console.log(JSON.stringify({ status: 'rejected', reasons: [error.reason] }));
      process.exitCode = 1;
    } else {
      console.error('無法固定候選或記錄證據。請檢查參數、能力清單、證據清單、Git 分支、基準、衝突、檔案權限與差異大小。');
      process.exitCode = 2;
    }
  }
}
