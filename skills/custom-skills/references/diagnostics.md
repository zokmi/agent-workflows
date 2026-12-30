# 唯讀健檢與經驗建議

```sh
agent-workflows custom-skills doctor
agent-workflows custom-skills doctor --agent codex --project <專案絕對路徑> --codex-available <會話清單>
agent-workflows custom-skills suggest <本機記憶清單.json>
```

- doctor 預設逐一檢查所有已登記的範圍與代理。可用 --project 或 --agent 縮小範圍，來源與歷史為共用檢查。index 對應 list 中自 1 起的順序。檢查依本機資料與提供的會話清單，sessionChecks 表示已提供的端。發現問題時保留 JSON 並以 1 結束，不修復或刪除任何檔案。
- source-missing、source-invalid、source-changed 請先核對來源。copy-missing、copy-changed、copy-invalid 先保存副本再人工比對。version-skew 表示目前端與核准版不同，可能是刻意回復。history-missing 或 history-invalid 要先核對舊版本。name-conflict 或 reserved-name 先辨識同名項目的來源。不要因診斷結果自動同步。
- suggest 只讀取指定的 UTF-8 JSON 清單，最多 512 KiB。records 每筆需要 project、file、status、skillsMatching，另可附 topic。file 為檔名，不接受路徑。範例如下。

```json
{"records":[
  {"project":"alpha","file":"worktree-port.md","status":"待確認","skillsMatching":[]},
  {"project":"beta","file":"worktree-cleanup.md","status":"待確認","skillsMatching":[]}
]}
```

只處理「待確認」，排除索引、分支紀錄、重複項與常見敏感檔名。依檔名主題及既有技能標記分組，至少兩筆才列出。records 是自 1 起的輸入序號。多專案標記 personal，單專案標記 project。review-existing 先核對既有技能，review-new 先比對正式插件與私人技能。這些都是線索，不能證明內容可重用。不得傳送私人正文、批次轉換或沿用過往授權。取得使用者同意後才另行整理、審閱及登記。兩個唯讀命令都拒絕 --apply。
