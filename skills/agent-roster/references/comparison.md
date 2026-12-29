# 兩端一致性比對

使用者要求 Claude Code 與 Codex 一致性健檢時，執行唯讀的 `agent-roster compare [--home <家目錄>] [--project <專案根目錄>] [--available <Codex 清單>] [--claude-available <Claude 清單>] [--codex-plugins <JSON 或 ->] [--memory <Markdown>…]`。只做比對時到此為止。清單格式同 audit，兩端清單分開提供，只填寫該端本輪實際列出的技能、內建能力和獨立代理。可用 `/` 或 `$` 前綴。依下列順序核對 JSON。

1. `plugins` 以完整名稱和 marketplace 合併。stateMismatch 標出啟用狀態差異，unknown 表示無明確設定。Claude 採使用者、專案和本機設定及安裝紀錄。Codex 只辨識使用者 config.toml 常見的 `[plugins."名稱@來源"]` 與 enabled 布林值，遇多行字串停止解析。未涵蓋其他 TOML 語法、政策或執行時覆寫。candidates 只列明確啟用且 manifest 名稱吻合的快取版本。versionMismatch 為 true 代表 Claude 版本不在候選中，null 代表證據不足。即使只有一份快取也要向執行環境確認實際載入版本。
2. `hookDifferences` 列出設定檔中單側宣告的 Hook 事件。事件同名不代表命令相同或確實執行。另核對 Claude 插件 hasHooks 與啟用狀態。
3. 對照兩端 duplicates、documents 和 findings。duplicates 依 detect 的範圍列重複定義，Codex 不擅自將快取技能當成已載入。findings 依 audit 規則列工作流找不到、停用或短名有歧義的引用，需回各端 audit 查來源和行號，人工核對重複、衝突與歷史引用。報告不輸出 Hook 命令、設定原文或工作流內文。退出碼 0 只代表比對成功，不代表兩端一致。

提供會話清單的一端會輸出 `reviewPlan`，逐項列出五種審查能力及待審原因，只作盤點。實際必審項目由 delivery-review 的候選決定。健檢不授權替代者，也不產生審查證據。遇到 ambiguous，使用 audit 查看 candidates 並改用完整名稱。記憶檢查也標記 ambiguous，但不輸出記憶原文或候選名稱。

當一般或資安審查引用缺失或停用，且存在 readonly-auditor 時，`reviewAlternatives` 會列出待核准的人選。Claude 提供 --claude-available 時只採本輪清單，省略時只提示磁碟上已啟用的代理，Codex 只接受 --available 的明示清單。保留原 findings，另依 [交付審查](../../delivery-review/SKILL.md) 核實可用能力、授權與證據。

### 核對停用與實際呼叫

在 Claude Code 與 Codex 各取本輪清單。對要檢查的技能，用隔離的測試資料分開驗證自動選用、手動指定。只在獲授權的環境使用無副作用的測試技能，核對是否真的執行或被拒絕。不可上傳私人正文、嘗試繞過限制或執行業務操作。僅看到名稱、沒有選用或無法確認時填 unknown。將觀測結果放在工作樹外的本機 JSON 檔，不含命令或對話。

```json
[
  {"agent":"claude","name":"sample:demo","automatic":"blocked","manual":"allowed"},
  {"agent":"codex","name":"sample:demo","automatic":"unknown"}
]
```

```sh
node "<技能絕對路徑>/bin/agent-roster.mjs" compare --claude-available claude.txt --available codex.txt --skill-checks checks.json
```

- `skillHealth` 列出實測、停用及 Claude 明示拒絕的名稱。installed 只表示盤點找到技能檔，Codex 插件需另給 --codex-plugins 且版本與快取吻合。disabled 表示 off 或相符的檔案來源皆停用，denied 只辨識 Claude 的精確 `permissions.deny` 規則 `Skill(完整名)`，不推測萬用字元、政策或內建能力。listed 依當輪完整名稱，未給清單為 null。
- automatic、manual 各自只接受 allowed、blocked、unknown，省略即未知。off-listed、automatic-allowed、manual-allowed 分別提醒停用後仍列名、自動或手動仍可執行。automatic-unverified 需補驗證。更改設定後開新會話重測，切勿重用先前會話結果。CLI 只匯入觀測，不發起模型呼叫。

### 補充安裝與記憶證據

在任一端可執行 `codex plugin list --json | node "<本技能目錄>/bin/agent-roster.mjs" compare --codex-plugins -`。也可指定已取得的 UTF-8 JSON 檔，勿上傳原檔。無清單時 `pluginSource=config`，提供時為 `installed`，只採用 installed 中的名稱、來源名、版本及啟用狀態。此時 `runtime` 為 CLI 安裝快照，stateMismatch 優先用快照，已提供快照但缺列時 runtimeState 為 unlisted、stateMismatch 為 null，versionMismatch 改比兩端已啟用安裝版本，cacheMismatch 標示本機找不到對應版本。仍須用 --available 確認會話能力。

- `duplicatePlugins` 列同端啟用的同名多來源，`disabledSkills` 列 Claude 合併後的 off 覆寫，detect 和 audit 也套用完全同名覆寫。`identicalSkills` 以 SKILL.md 去 BOM 和統一換行後的 SHA-256 比對，含 Codex 個人 .codex/skills 與安裝快照吻合的預設 skills 快取。腳本或資源可能不同，不能據此刪除。
- `duplicateHooks` 核對同事件、matcher、類型、命令、args、條件及執行選項，含 Claude 已啟用插件預設 hooks/hooks.json 和內嵌宣告。`similarHooks` 另列可能相同的寫法，辨識簡單工具清單排序、引號、參數分隔、Windows 磁碟路徑及插件的 `${CLAUDE_PLUGIN_ROOT}/` 前綴。不執行命令或展開其他變數。複雜 Shell 或正規表示式須人工確認，不據此自動移除。
- `memoryFindings` 僅對明示的記憶檔或記憶清單檢查工具、技能或子代理語境下的反引號名稱、反引號內的 `$技能`／`/插件:技能` 及兩端 plugins/cache 版本路徑。依 `memory`（參數序號自 1 起）、`line`、`agent` 定位，不輸出引用或讀取所指路徑。disabled 表示停用，outdated 表示版本不同，unlisted 表示安裝快照未列出，missing 表示非空 Codex 可用清單與盤點皆未找到，unknown 表示證據不足。以完整 `--available` 和 `--codex-plugins` 複核，歷史敘述須人工確認。
- `overlap` 對兩端指令及技能文件去重後，計算跨文件重複長行。依授權指定清單或重複指定 `--memory` 加入家目錄或專案內的本機 Markdown，不主動掃描記憶庫。去除首尾及合併空白，略過標題、註解開頭、程式碼圍欄與不足 20 字元的行。duplicateRuleLines、memoryRuleLines、duplicateMemoryLines 分別是文件間、記憶與文件間、記憶間的相同行數。語意重疊或相反規則仍須人工核對。

### 依穩定識別碼比對記憶

先用 [custom-skills](../../custom-skills/references/memory-inventory.md) 的 memory-update 核對清單。經授權後，使用 `compare --memory-index <清單.json> --memory-root <projects絕對路徑>` 代替 --memory。根目錄須在家目錄或專案內。只掃描清單內未標為 missing 的記憶，逐檔核對 SHA-256，不符即停止。memoryId 沿用清單 identity，memory 仍是本次選取序號。兩次用相同家目錄、專案、根目錄及專案代碼集合，report 即可比對新增、移除、改名或重排後的清單。舊序號報告不可混用，請先建立清單模式基準。

## 來源、技能資源及重複規則

兩端用同一個 `compare`。提供 --codex-plugins 的安裝快照，並在獲准比較本機記憶後使用 --memory-index 或 --memory。原始報告僅在本機保存。

- marketplaceGroups 依插件短名跨 marketplace 群組。sources 分列平台、完整 ID、狀態和版本。duplicateAgents 表示同端同時啟用，versionMismatch 只比較已啟用的已知版本，證據不足為 null。不同來源同名未必是同一產品。
- resourceGroups 比對已啟用且同短名或說明內容相同的技能目錄。以相對路徑、執行位、原始位元組核對 SKILL.md、scripts、references、assets、bin、lib 及其他檔案。differences 列出相異類別。identical 表示本機目錄一致，different 表示有差異。遇連結、不可讀、超過 20 層、2048 項或 64 MiB 時標為 unknown。舊欄位 identicalSkills 只比較說明檔。外部依賴及實際權限仍須人工核對，不自動刪除或停用。
- overlap.ruleSources 按優先順序區分已知插件技能文件 pluginDocs、其餘技能文件 skillDocs、全部位於 workflow-config 管理標記內的 managed 及其他 manual。管理標記是來源線索，完整性請另用 workflow-config 核實。納入已啟用插件的 SKILL.md 後請重建重複行數基準。
- memoryFindings 略過程式碼圍欄、常見歷史敘述、CLI 旗標、常見原生工具及未登記的程式識別字。明確的 $ 或 / 引用仍依目標平台核對。遇混合語境或不同拼法須回原文確認。

### 雙端差異與記憶整併預覽

Claude Code、Codex 沿用上面的 `compare` 指令，直接讀取 JSON。提供兩端會話清單、插件清單及已驗證的記憶索引，可減少無法判定的項目。

| 欄位 | 判讀與處理 |
| --- | --- |
| `skillDifferences` | 先看 agent 與 reasons。disabled、denied 保留政策，若實測允許則核對政策是否生效。automatic-blocked、manual-blocked 分別檢查自動和手動權限。multiple-sources、different-source 先查來源。different-version、not-found 核對版本與安裝。清單不足時一併查看 pluginReviews，不逕行補裝。 |
| `pluginReviews[].skills[].behavior`、`resourceGroups[].behavior` | 按 Markdown 變動行辨識 permissions、command、delegation、branch。與 impact 的腳本差異一起判讀。這些關鍵字只能提示複驗方向，範例文字也可能命中。 |
| `memoryReviews` | 疑似引用按檔案狀態與歷史行線索分類。current、pending、unspecified 核對當輪能力，expired 檢查時效，archived、historical 保留追溯。沿用 memoryFindings 時仍排除純歷史行。 |
| `memoryMerges` | 比對跨檔至少 20 個 UTF-16 單位的段落，正規化水平空白並保留換行。依 locations 的 memory、memoryId（有索引時）與起迄行核對來源。遇到過期或封存先保留歷史。其餘逐段核對適用範圍，預覽不改檔。實際整併前另取得授權並備份原檔和索引，重建索引複查，必要時一併還原。 |
| `hookCoverage.auxiliary` | 逐端統計 RTK、Orca、Herdr 及 Codex 包裝入口。只辨識字面命令或固定的 Orca 回退格式。未知命令留在 unclassified，入口名稱不證明執行效果，也不計入八項用途實測。 |
