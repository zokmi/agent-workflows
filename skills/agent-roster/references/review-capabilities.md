# 核對等效審查人選

在[兩端一致性比對](comparison.md)的 `agent-roster compare` 指令加 `--reviewers reviewers.json`。每端、每項僅一位候選人，provider 填當輪清單中的確切名稱。分別核實專案或使用者已授權該項、能力適任、未參與實作及工具唯讀。以下為合成範例。

```json
[
  {"agent":"claude","review":"code-review","provider":"readonly-auditor","authorized":true,"qualified":true,"independent":true,"readOnly":true},
  {"agent":"codex","review":"security-review","provider":"team:security","authorized":true,"qualified":true,"independent":true,"readOnly":true}
]
```

`reviewPlan` 優先採原生能力。替代僅限 code-review 和 security-review，任何條件不明、清單缺項、名稱有歧義或已辨識為停用、拒絕、自動呼叫被擋時維持 pending。equivalent 只表示依輸入可規劃人選，仍要依 delivery-review 逐項明示授權、執行並保存報告。

### 審查能力與會話時效

一般、資安替代人選的 passed 實測須附 effectiveTools。逐端逐人從本輪受限代理取得完整有效工具名稱，禁止刪除未知工具、依名稱推測或複製範例。Claude 限 Read、Glob、Grep 且必須有 Read。Codex 限 read_file、list_dir、grep_files 且必須有 read_file。若宿主無法提供完整清單，或有 Shell、寫入、派工、延遲載入工具，保留待審。無實測的舊式規劃不證明唯讀或審查完成。

要確認本輪確有能力執行審查，在可信任的工作樹外準備 `--review-checks` JSON 陣列。逐項記錄隔離測試結果。用當輪另行取得的非機密代號比對，勿用帳號、憑證、私人對話或直接從舊檔複製代號。兩端可分開執行。

```sh
node "<技能絕對路徑>/bin/agent-roster.mjs" compare --available codex.txt --codex-session-id cx-42 --claude-available claude.txt --claude-session-id cc-31 --review-checks checks.json --reviewers reviewers.json
```

```json
[
  {"agent":"claude","review":"code-review","provider":"code-review","sessionId":"cc-31","checkedAt":"2026-01-01T01:00:00Z","outcome":"passed"},
  {"agent":"codex","review":"security-review","provider":"team:security","effectiveTools":["read_file","grep_files"],"sessionId":"cx-42","checkedAt":"2026-01-01T01:03:00Z","outcome":"passed"}
]
```

- 範例為歷史資料。用本輪 UTC 時間，精確到秒或三位毫秒。每端、每個審查與完整能力名稱只能有一筆。代號限 1～128 個英數字、底線或連字號。每份會話清單都須提供相應端的代號。
- 以無副作用合成案例實際叫用各項審查，確認能指出已知問題才填 `passed`。能力遭拒、停用、實測失敗或結果未知分別填 `blocked`、`disabled`、`failed`、`unknown`。只看到名稱或啟動指令時仍為未知。
- 只選用當輪清單列出、實測通過且未被停用或拒絕的能力。缺實測、會話不符、未來時間及滿 24 小時分別列為 `unverified`、`session-mismatch`、`future`、`expired`。設定或權限有變要重新實測並更換代號。替代者仍要核對 `--reviewers`。report 以短碼列出實測模式下的待審原因。
- 省略實測參數沿用名稱盤點，不提供時效保證。差異或趨勢報告必須使用相同的實測端別。CLI 不會叫用模型或驗證輸入者身分。規劃結果不代表候選已通過審查。
