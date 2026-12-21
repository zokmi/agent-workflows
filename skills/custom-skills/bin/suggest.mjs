import { Invalid, read } from './source.mjs';

// 固定類別避免把檔名、專案名稱或外來指令帶入報告。
const topics = [
  ['worktree','工作樹與環境隔離',/worktree|loopback|occupied-port/],
  ['redmine','工單站台及附件',/redmine|ticket|issue-note/],
  ['bdd','測試環境與驗收',/bdd|playwright|chromium|uat|acceptance/],
  ['database','資料庫升級與驗證',/sql|migration|database/],
  ['delivery','分支與交付流程',/branch|release|commit|merge|push|handoff/],
  ['build','建置與相依性',/node-version|angular|webpack|build|karma|npm/],
  ['workflow','工具與規範維護',/workflow|plugin|codegraph|graphify|business-graph/],
];
const sensitive = /secret|credential|password|passwd|token|auth|login|account|api[-_]?key|private[-_]?key|2fa|mailbox|帳號|密碼|授權|憑證/i;

/** 僅以明示清單的後設資料分組，不沿路徑讀取原文，也不產生可執行的技能。 */
export function suggest(file) {
  return groupSuggestions(JSON.parse(read(file)).records);
}

/** 依清單主題彙整候選，讓定期健檢與單次建議使用同一份輸入。 */
export function groupSuggestions(records) {
  if (!Array.isArray(records)) throw new Invalid('需要含 records 的記憶清單');
  const groups = new Map();
  const seen = new Set();
  const skipped = {inactive:0,duplicate:0,restricted:0,unclassified:0,single:0};
  let pending = 0;
  for (const [i,row] of records.entries()) {
    if (!row || typeof row.project !== 'string' || !row.project.trim() ||
        typeof row.file !== 'string' || !/^[^/\\:\x00-\x1f]+\.md$/i.test(row.file) ||
        typeof row.status !== 'string' || !Array.isArray(row.skillsMatching) ||
        row.skillsMatching.some(name=>typeof name !== 'string' || !name.trim())) {
      throw new Invalid('記憶清單欄位錯誤');
    }
    if (row.missing || row.status !== '待確認') { skipped.inactive++; continue; }
    pending++;
    const name = row.file.toLowerCase();
    const identity = JSON.stringify([row.project.toLowerCase(),name]);
    if (seen.has(identity)) { skipped.duplicate++; continue; }
    seen.add(identity);
    if (row.topic === 'branch' || /^branch-|^memory\.md$/.test(name) || sensitive.test(name)) {
      skipped.restricted++; continue;
    }
    const topic = topics.find(([, ,pattern])=>pattern.test(name));
    if (!topic) { skipped.unclassified++; continue; }
    const [id,title] = topic;
    const action = row.skillsMatching.length ? 'review-existing' : 'review-new';
    const key = JSON.stringify([id,action,[...row.skillsMatching].sort()]);
    if (!groups.has(key)) groups.set(key,{id,title,action,records:[],projects:new Set()});
    const group = groups.get(key);
    group.records.push(i+1);
    group.projects.add(row.project.toLowerCase());
  }
  const suggestions = [];
  for (const {projects,...group} of groups.values()) {
    if (group.records.length < 2) { skipped.single++; continue; }
    suggestions.push({...group,projects:projects.size,scope:projects.size>1?'personal':'project'});
  }
  suggestions.sort((a,b)=>b.projects-a.projects || b.records.length-a.records.length || a.records[0]-b.records[0]);
  return {action:'suggest',total:records.length,pending,skipped,suggestions};
}
