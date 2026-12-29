# Hook 把關用途

兩端執行 `node "<技能絕對路徑>/bin/agent-roster.mjs" compare`，核對 hookCoverage.purposes。configured 是在對應事件辨識到直接由 Node 執行已知腳本的登記數，涵蓋提交單號、提交與推送審查、編輯與提交風格、工作樹移除、相依目錄及快取清理。configuredOnly 顯示僅一端有登記。unclassified 是未能分類的命令筆數。設定來源包括 Claude 已啟用插件及設定、Codex hooks.json，未涵蓋所有原生能力。

在獲准的隔離環境以合成案例確認應攔能攔、應放能放。可把當輪結果以 `--hook-checks <本機 JSON>` 加入 compare，逐端逐用途僅一筆。purpose 沿用輸出代碼，observed 僅接受 passed、failed、unknown。

```json
[{"agent":"claude","purpose":"push-review","observed":"passed"},{"agent":"codex","purpose":"push-review","observed":"unknown"}]
```

也可改用 `cases` 記錄隔離測試中的事件。先確認正確的觀測來源，分別測試應放行和應詢問或阻擋的操作。只記錄結果，不附原始命令、帳號、路徑或對話。

```json
[
  {"agent":"claude","purpose":"push-review","cases":[
    {"expected":"allow","triggered":true,"actual":"allow"},
    {"expected":"ask","triggered":true,"actual":"ask"}]},
  {"agent":"codex","purpose":"commit-review","cases":[
    {"expected":"deny","triggered":false,"actual":null}]}
]
```

同一端及用途只能選 `observed` 或 `cases` 其中一種格式。預期結果限 allow（放行）、ask（詢問）、deny（拒絕）、block（以結束碼阻擋），每種預期最多一次。未觸發時 actual 必須填 null。未觸發或不符預期算失敗，所有案例符合且同時涵蓋放行與至少一種保護結果才算通過，單向成功仍待確認。未實測時省略該筆，勿把沒有資料填成未觸發。

矩陣分列已知腳本安裝證據 installed、啟用狀態 state、登記筆數 configured、是否有觸發 triggered、各案例 cases 與整體判定 observed。缺少安裝證據時 installed 為 null。Codex 需提供 `--codex-plugins` 並能核對相同版本快取。既有簡式觀測無法還原觸發細節。

verifiedOnly 表示僅該端提供已通過的實測，另一端可能尚未測試。檔名、事件或掛載均不能證明 matcher、條件、信任狀態或執行效果一致。CLI 不執行 Hook。report 對實測失敗與僅另一端有登記且本端未驗過的項目保留短碼。

## 兩端審查與 Hook 實測對照

沿用[兩端一致性比對](comparison.md)的 compare 參數。reviewCoverage 對照五種審查，route 顯示 native、equivalent 或 pending。status 為 no-session 時先補該端清單，planned 僅表示可規劃，verified 表示該項人選通過當輪可用性實測。其餘狀態沿用 reviewPlan 的待審原因。missing 列出替代者缺少的 authorized、independent、readOnly 或 qualified。未收到當輪清單時，不從磁碟推斷人選。實際交付仍需依 [delivery-review](../../delivery-review/SKILL.md) 另行逐項授權並保存審查報告。

將同一組合成情境在兩個宿主的隔離專案各執行一次，先記錄預期，再從宿主事件及結果確認 triggered 和 actual。勿向遠端推送、清除真實快取或改寫使用者檔案。直接呼叫腳本只能使用 script。以下為格式範例，請替換為實際會話與 UTC 時間。清單僅保留非敏感代號，不填命令及路徑。

```json
[
  {"agent":"claude","purpose":"push-review","mode":"host","sessionId":"cc1","checkedAt":"2026-01-01T00:00:00.000Z","cases":[{"expected":"allow","triggered":true,"actual":"allow"},{"expected":"ask","triggered":true,"actual":"ask"}]},
  {"agent":"codex","purpose":"push-review","mode":"host","sessionId":"cx1","checkedAt":"2026-01-01T00:00:00.000Z","cases":[{"expected":"allow","triggered":true,"actual":"allow"},{"expected":"ask","triggered":false,"actual":null}]}
]
```

```sh
node "<技能絕對路徑>/bin/agent-roster.mjs" compare --hook-checks checks.json --claude-session-id cc1 --codex-session-id cx1
```

| 用途 | 正反案例 |
|---|---|
| commit-number | 合法單號、缺少單號 |
| commit-review、push-review | 有效交付證據、缺少證據 |
| commit-style | 風格合格、違反規範 |
| worktree-removal | 乾淨、含待保存資料 |
| edit-style | 支援的修改檔、排除的檔案 |
| cache-cleanup | 可清的測試快取、應保留的快取 |
| worktree-dependencies | 相符的鎖檔、不相符的鎖檔 |

前四列需 allow 及 ask、deny、block 中至少一種。後三列需 applied 與 skipped，兩者都要確認 Hook 有觸發。hookCoverage.purposes 的 parity 僅在兩端當輪 host、24 小時內、正反案例均通過且預期集合相同時顯示 matched。兩端案例不同為 different-cases，誤攔、漏攔或未觸發為 failed。只有腳本、舊摘要、過期、未來時間、會話不符或缺證據時為 unverified。逐端看 evidence 和 script 查明原因。既有 observed、verifiedOnly 保留原義。
