---
name: agent-roster
description: 自動偵測已安裝的插件、技能與子代理，比對工作流文件找出失效、停用或未接上的引用並提出修正，再依環境產生、建立或更新 Claude Code 子代理。在使用者要求健檢或修正工作流、安裝或移除插件後、要新增或更新 agent，或派工反覆以 general-purpose 搭配臨時指示時使用。
---

# 工作流與子代理配置

先自動偵測環境並健檢工作流，再依結果產生子代理，最後把修正與新子代理接回工作流。所有寫入都要先取得使用者同意。範本、觸發條件與佔位符見 [catalog.md](references/catalog.md)，健檢結果的判讀見 [workflow-audit.md](references/workflow-audit.md)，產生專案層級子代理前依 [project-probe.md](references/project-probe.md) 探測專案。下文以 `agent-roster` 代表 `node "<本技能目錄>/bin/agent-roster.mjs"`，需要 Node.js 20 以上。

使用者只要求健檢或修正工作流時，執行第 1、2、7 節；只要求產生子代理時，仍先執行第 1 節，再從第 3 節開始。

## 更新第三方插件引用

第三方插件升級後，執行 `agent-roster update-refs`。核對 JSON 中各 `scopes` 的根目錄、`plugins`、`skipped` 及 `changes` 的變動理由，經同意後用相同參數加 `--apply`。重跑預覽應得到空的 `changes`。

- 批次模式一次掃描家目錄及 Git 根目錄（或目前目錄）。`--project` 替換專案根目錄，仍會掃描家目錄。只掃個人設定可把專案指定為家目錄。額外的 `--file` 相對於專案。用 `--agent claude` 或 `--agent codex` 限定平台。
- Claude 依使用者設定與 installed_plugins.json 選取安裝版本，專案另套用 settings.json 和 settings.local.json，排除停用技能。Codex 自動執行 `codex plugin list --json`，可用 `--codex-plugins <JSON 檔或 ->` 離線傳入相同輸出。自訂家目錄時請提供對應清單。清單讀取失敗會停止。
- 排除本套插件與 Codex 內建市場。僅使用啟用市場及版本相符的技能快取。同端同名來源衝突、版本不明、缺少技能等情況列入 `skipped`。共用提示詞只自動補入兩端都判定需要且市場相同的技能，保留各端獨立版本，無平台資訊的共用快取路徑維持原樣。`--no-auto` 僅更新既有引用。

- 兩種模式都會在各掃描根目錄的 `.claude/skills`、`.agents/skills` 和 `.codex/skills` 下讀取每個實體技能目錄的 `SKILL.md` 與 `references/` 各層 Markdown。略過隱藏目錄及連結。批次的 `scopes[].scanned` 計算去重後的檔案數。已登記的自訂技能副本只提供 `managedChanges` 建議，請核對來源再以 `custom-skills sync` 同步。
- `invalidRefs` 依寫入前的原稿列出檔案、行號、平台與原因，涵蓋插件不存在或停用、技能不存在或停用、快取市場不符與版本過期。批次將缺少可驗證快取、版本不明或來源衝突等列在 `unverifiedRefs`。檢查以具名引用及技能快取路徑為主，略過註解、圍欄程式碼、範例與否定句。未登記的簡短名稱請用反引號或明確叫用語句標示。分端標記會限制該插件的適用平台。
- `--apply` 僅寫入 `changes`，不猜測替代技能或刪除引用。寫入後重跑確認剩餘項目。若只有失效或待核對項目，`changes` 仍可為空。

單一插件模式使用 `agent-roster update-refs --plugin demo --version 2.0.0`，僅在 `inference` 為 `ready` 時檢查指定插件的技能與版本。`--rename` 和 `--expect` 僅適用此模式。

- 兩端版本不同或保留舊快取時，先核對實際啟用版本，再分別加 `--agent claude` 或 `--agent codex`。指定端找不到該版本會停止，`--no-auto` 仍檢查版本。未指定時依符合版本的快取選端。Claude 處理 `.claude` 和根目錄 `CLAUDE.md`，Codex 處理 `.codex`、`.agents` 和根目錄 `AGENTS.md`。跨端的 `--file` 或 `--expect` 會報錯。
- 共用提示詞分端更新時，各自記錄帶有 `agent=claude` 或 `agent=codex` 的版本註解。共用本文仍會影響兩端，套用前請核對技能名稱與可用性。
- 通用代理被某技能列為派工對象，不代表每次受派都要啟動該技能。BDD 情境審核以同句中的明確審核任務判斷。審核檔、情境版次及其他技能的命名空間不足以觸發。

- 從家目錄（可用 `--home` 指定）的 `.claude` 及 `.codex` 讀取 `plugins/cache/<市場>/<插件>/<版本>/skills/*/SKILL.md`。快取只提供比對資料，請另確認已啟用該插件。若 `inference` 為 `not-found`（未找到技能）、`ambiguous`（不同來源內容衝突）或 `disabled`（指定 `--no-auto`），僅處理既有引用與明確指定的例外。
- 預設根目錄為 Git 根或目前目錄。掃描根下的 `AGENTS.md`、`CLAUDE.md`、`.claude/CLAUDE.md`、`.codex/AGENTS.md`，以及 `prompts/`、`.claude/commands/` 和 `.claude`、`.codex`、`.github` 下的 `agents/`、`prompts/` 內各層 Markdown。個人層級請另用 `--project <家目錄>`。只處理既有檔案。
- `ready` 時自動比對新版技能點名的子代理、技能簡稱、內建 BDD 審核與 Superpowers 派工職責，以及與單一技能描述重合的連續六個漢字或三個英文詞。推斷會略過程式碼圍欄、HTML 註解和常見否定語句。這些文字規則可能漏掉同義改寫，或把相同措辭當成同一任務，套用前要核對預覽。
- 可重複使用 `--file <路徑>`、`--rename 舊技能=新技能` 和 `--expect 路徑=新版技能`。路徑相對於根目錄。依文字辨識 `demo:技能`（含範例）與 `plugins/cache/市場/demo/版本/skills/技能`，更新快取路徑和改名，對具名引用以 HTML 註解記錄版本。缺少指定引用時追加使用指示。僅有簡稱的引用需人工確認。
- 遇到已修改的受管子代理或必須改動的 workflow-config 受管區塊，先處理衝突再重跑。寫入前整批檢查，逐檔替換。若途中遇到磁碟錯誤，已寫入的檔案不會自動回復。

## 1. 偵測與健檢

全程唯讀。

1. 把執行環境目前列出的技能與子代理名稱（含內建項目，例如系統提示中的可用技能與 Agent 類型清單）寫到暫存檔，每行一個。這份清單用來辨識磁碟上找不到定義檔的內建項目。
2. 在目標專案的工作目錄執行 `agent-roster detect`。Claude Code 為預設環境，會列出插件、技能、子代理與指令。在 Codex 執行 `agent-roster detect --agent codex`，盤點使用者與專案 `.agents/skills` 的技能。不在 Git 專案內時，只檢查使用者層級。
3. 沿用同一執行環境，執行 `agent-roster audit --available <暫存檔>` 或 `agent-roster audit --agent codex --available <暫存檔>`。Claude Code 模式讀取 `CLAUDE.md`、專案 `AGENTS.md` 與 `.claude/skills` 的說明檔。Codex 模式讀取 `~/.codex/AGENTS.md`、專案 `AGENTS.md` 與 `.agents/skills` 的說明檔。兩種模式都會追蹤指令文件的 `@` 匯入。要額外納入的文件用 `--file <路徑>` 指定。
4. 回報 Codex 結果時，說明檔案盤點範圍是技能。Codex 模式不盤點插件，專案指令引用插件提供的技能時，只把執行環境目前實際列出的已啟用插件技能與子代理名稱寫進 `--available`，否則會誤報為 `missing`。這些名稱會被判為 `builtin`、不再核對是否存在，不可為了消除 `missing` 自行補上未列出的名稱。

## 2. 修正工作流

依 workflow-audit.md 逐項判讀 `audit` 結果，先排除誤判，再整理成下表：

| 類別 | 項目 | 位置（`檔案:行號`） | 判讀 | 建議修正 | 修正落點 |
| --- | --- | --- | --- | --- | --- |

依修正落點處理：

- **共用規範或共用技能**（例如團隊共用 repo 的 `AGENTS.md`、技能原始碼）：交給 `propose-workflow-rule` 提案。已安裝的技能副本只供讀取，不直接修改。
- **使用者私人指令**（例如 `~/.claude/CLAUDE.md`）與**專案指令**（例如 `<Git 根>/CLAUDE.md`）：提供修改差異，取得使用者同意後才寫入。
- **插件啟用狀態**：只說明要啟用或停用哪個插件及其影響，由使用者自行調整設定。

修正後重跑第 1 節的同一條 `agent-roster audit` 命令，沿用環境、掃描範圍與 `--available` 清單。確認已處理的項目消失，並列出刻意保留的項目及理由。

## 3. 選擇子代理

1. 確認寫入目標。Claude Code 的使用者層級為 `~/.claude/agents/`，專案層級為 `<Git 根>/.claude/agents/`。Codex 或無法確認子代理目錄格式的環境，只在對話中提供產生結果，不寫檔，並說明原因。
2. 從第 1 節的偵測結果確認可用能力：已啟用的插件、技能、MCP 工具名稱，以及插件自帶的子代理。插件已有同職責的子代理時，不重複產生。
3. 用 `agent-roster inspect <目的地目錄下所有 .md>` 讀取既有子代理的 `name` 與管理標記，分成本技能產生且未修改（`pristine`）、已修改（`modified`）及他人撰寫（`unmanaged`）三類。
4. 位於 Git 專案內時，依 project-probe.md 收集事實。不在 Git 專案內就略過專案層級範本。


依 catalog.md 判定每個範本是否適用，並寫出觸發依據，例如「已啟用 BDD 審核技能，且技能要求派獨立唯讀審核者」或「偵測到四個前端應用各自維護 services」。

- 觸發條件不成立的範本，列出略過理由。
- 範本需要的工具不存在時，從工具清單移除該工具。缺少核心能力時，略過該範本並說明。
- 已有同職責的子代理，或其他檔案已宣告相同 `name`（即使檔名不同），標為已有，不另建子代理，避免兩個檔案宣告同一個名稱。

## 4. 產生

1. 讀取 `references/templates/<範本>.md`，依 catalog.md 的佔位符表填值，移除所有未填的佔位符。完成的檔案不得殘留 `{{`。
2. 專案層級範本只能填入探測得到且附 repo 內路徑佐證的事實。探測不到的檢查項整項刪除，不得以其他專案的經驗補上。
3. 唯讀範本以 `tools` 白名單排除 Edit、Write、NotebookEdit 與寫入型 MCP 工具。範本保留 Bash 以讀取 Git 差異與執行測試，Bash 仍能改檔，只靠本文約束。向使用者說明時，稱為「不授予檔案寫入工具」，不要稱為完全唯讀。
4. 輸出語言與 `model` 依使用者的全域或專案指令。沒有指定時，語言沿用對話語言，並省略 `model` 行。
5. 產出不得含憑證、真實客戶資料、工單內文、主機位址或個人信箱。
6. `{{PROJECT_NAME}}`、`{{SCOPE_PATHS}}` 等會進入 frontmatter 的值，移除冒號接空白、井號與開頭的括號或引號；無法改寫時，以雙引號包住整個 description 並跳脫內部引號。
7. 準備安裝至 Claude Code 時，先把候選檔寫到暫存目錄，檔名為 `<name>.md`。依序執行 `agent-roster stamp <候選檔>`、`agent-roster validate <候選檔>`；validate 未通過就修正後重新蓋章，不得進入預覽。validate 會擋下 `name`、`description`、`tools`、`model` 以外或重複的 frontmatter 行、含引號或反斜線的 `tools`，以及唯讀範本缺少 `tools` 或含白名單以外工具的情況。唯讀範本只允許 Read、Grep、Glob、Bash、LSP、WebFetch、WebSearch，以及名稱含讀取動詞且不含寫入動詞的 MCP 工具。再用 `agent-roster status <候選檔> <目的地>` 取得狀態。status 以退出碼 1 表示 Newer 或 Conflict，串接指令時不可忽略。

## 5. 預覽與確認

在對話列出下表，附上每個 WouldInstall 檔案的完整內容，以及 WouldUpdate 與 Conflict 檔案的差異。

| 子代理 | 層級 | 目的地 | 狀態 | 觸發依據 | 採用的探測事實 |
| --- | --- | --- | --- | --- | --- |

| 狀態 | 條件 | 處理方式 |
| --- | --- | --- |
| WouldInstall | 目的地不存在 | 同意後建立 |
| Unchanged | 內容與候選相同 | 不寫入 |
| WouldUpdate | 目的地由同一範本的相同或較舊版本產生，且未經修改 | 同意後覆寫 |
| Newer | 目的地由同一範本的較新版本產生，且未經修改 | 不寫入，提醒使用者更新本技能 |
| Conflict | 目的地沒有管理標記、已被修改，或屬於不同範本 | 保留原檔，提供差異與合併建議 |

詢問使用者：「要建立或更新哪些子代理？（全部、指定名稱，或這次略過）」。取得明確同意前不寫入任何目的地。Conflict 項目必須由使用者針對該檔明確同意覆寫，才能寫入。

## 6. 寫入與驗證

1. 對使用者同意的每個候選檔執行 `agent-roster install <候選檔> <目的地>`。安裝器以暫存檔發布內容，首次建立需使用支援硬連結的檔案系統。它會拒絕同時安裝同一目的地、拒絕含連結的目的地路徑，並在取代既有檔案前再次核對原內容。只有使用者針對該檔同意覆寫 Conflict 或 Newer 時，才加 `--overwrite`。寫入後由使用者決定是否提交或推送。
2. 對每個目的地重跑 `agent-roster status` 與 `agent-roster validate`，結果都應為 Unchanged 與 PASS。
3. 專案層級的檔案會出現在 Git 狀態中，請使用者決定要提交給團隊，還是加入忽略清單。
4. 提醒使用者開新工作階段或重新載入後，新的子代理才會生效。

## 7. 接上工作流

新子代理不會被自動採用。寫入後重跑 `agent-roster audit`，新子代理會出現在「未接上」清單。依清單整理「哪個步驟派哪個子代理」的建議條文，並依範圍送出：

- 跨專案的派工規則，例如 SDD 實作者與審查者、BDD 審核者，交給 `propose-workflow-rule` 提案，不直接修改共用技能或本機技能副本。
- 專案層級的派工規則，例如後端變更加跑 backend-guard，提供可貼入專案 `CLAUDE.md` 或 `AGENTS.md` 的段落，取得同意後才寫入。

## 回報

依序列出：健檢摘要（各狀態引用數）、已修正與刻意保留的工作流項目、已建立、已更新、未變動、衝突保留與略過的子代理及理由、寫入的檔案（絕對路徑），以及接上工作流的待辦項目。

## 兩端一致性比對

使用者要求 Claude Code 與 Codex 一致性健檢時，執行唯讀的 `agent-roster compare [--home <家目錄>] [--project <專案根目錄>] [--available <Codex 清單>] [--claude-available <Claude 清單>] [--codex-plugins <JSON 或 ->] [--memory <Markdown>…]`。只做比對時到此為止。清單格式同 audit，兩端清單分開提供，只填寫該端本輪實際列出的技能、內建能力和獨立代理。可用 `/` 或 `$` 前綴。依下列順序核對 JSON。

1. `plugins` 以完整名稱和 marketplace 合併。stateMismatch 標出啟用狀態差異，unknown 表示無明確設定。Claude 採使用者、專案和本機設定及安裝紀錄。Codex 只辨識使用者 config.toml 常見的 `[plugins."名稱@來源"]` 與 enabled 布林值，遇多行字串停止解析。未涵蓋其他 TOML 語法、政策或執行時覆寫。candidates 只列明確啟用且 manifest 名稱吻合的快取版本。versionMismatch 為 true 代表 Claude 版本不在候選中，null 代表證據不足。即使只有一份快取也要向執行環境確認實際載入版本。
2. `hookDifferences` 列出設定檔中單側宣告的 Hook 事件。事件同名不代表命令相同或確實執行。另核對 Claude 插件 hasHooks 與啟用狀態。
3. 對照兩端 duplicates、documents 和 findings。duplicates 依 detect 的範圍列重複定義，Codex 不擅自將快取技能當成已載入。findings 依 audit 規則列工作流找不到、停用或短名有歧義的引用，需回各端 audit 查來源和行號，人工核對重複、衝突與歷史引用。報告不輸出 Hook 命令、設定原文或工作流內文。退出碼 0 只代表比對成功，不代表兩端一致。

提供會話清單的一端會輸出 `reviewPlan`，逐項列出五種審查能力及待審原因，只作盤點。實際必審項目由 delivery-review 的候選決定。健檢不授權替代者，也不產生審查證據。遇到 ambiguous，使用 audit 查看 candidates 並改用完整名稱。記憶檢查也標記 ambiguous，但不輸出記憶原文或候選名稱。

當一般或資安審查引用缺失或停用，且存在 readonly-auditor 時，`reviewAlternatives` 會列出待核准的人選。Claude 提供 --claude-available 時只採本輪清單，省略時只提示磁碟上已啟用的代理，Codex 只接受 --available 的明示清單。保留原 findings，另依 [交付審查](../delivery-review/SKILL.md) 核實可用能力、授權與證據。

### 核對停用與實際呼叫

在 Claude Code 與 Codex 各取本輪清單。對要檢查的技能，用隔離的測試資料分開驗證自動選用、手動指定。只在獲授權的環境使用無副作用的測試技能，核對是否真的執行或被拒絕。不可上傳私人正文、嘗試繞過限制或執行業務操作。僅看到名稱、沒有選用或無法確認時填 unknown。將觀測結果放在工作樹外的本機 JSON 檔，不含命令或對話。

```json
[
  {"agent":"claude","name":"sample:demo","automatic":"blocked","manual":"allowed"},
  {"agent":"codex","name":"sample:demo","automatic":"unknown"}
]
```

```sh
node bin/agent-roster.mjs compare --claude-available claude.txt --available codex.txt --skill-checks checks.json
```

- `skillHealth` 列出實測、停用及 Claude 明示拒絕的名稱。installed 只表示盤點找到技能檔，Codex 插件需另給 --codex-plugins 且版本與快取吻合。disabled 表示 off 或相符的檔案來源皆停用，denied 只辨識 Claude 的精確 `permissions.deny` 規則 `Skill(完整名)`，不推測萬用字元、政策或內建能力。listed 依當輪完整名稱，未給清單為 null。
- automatic、manual 各自只接受 allowed、blocked、unknown，省略即未知。off-listed、automatic-allowed、manual-allowed 分別提醒停用後仍列名、自動或手動仍可執行。automatic-unverified 需補驗證。更改設定後開新會話重測，切勿重用先前會話結果。CLI 只匯入觀測，不發起模型呼叫。

### 核對等效審查人選

同一指令可加 `--reviewers reviewers.json`。每端、每項僅一位候選人，provider 填當輪清單中的確切名稱。分別核實專案或使用者已授權該項、能力適任、未參與實作及工具唯讀。以下為合成範例。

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
node bin/agent-roster.mjs compare --available codex.txt --codex-session-id cx-42 --claude-available claude.txt --claude-session-id cc-31 --review-checks checks.json --reviewers reviewers.json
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

### 補充安裝與記憶證據

在任一端可執行 `codex plugin list --json | node "<本技能目錄>/bin/agent-roster.mjs" compare --codex-plugins -`。也可指定已取得的 UTF-8 JSON 檔，勿上傳原檔。無清單時 `pluginSource=config`，提供時為 `installed`，只採用 installed 中的名稱、來源名、版本及啟用狀態。此時 `runtime` 為 CLI 安裝快照，stateMismatch 優先用快照，已提供快照但缺列時 runtimeState 為 unlisted、stateMismatch 為 null，versionMismatch 改比兩端已啟用安裝版本，cacheMismatch 標示本機找不到對應版本。仍須用 --available 確認會話能力。

- `duplicatePlugins` 列同端啟用的同名多來源，`disabledSkills` 列 Claude 合併後的 off 覆寫，detect 和 audit 也套用完全同名覆寫。`identicalSkills` 以 SKILL.md 去 BOM 和統一換行後的 SHA-256 比對，含 Codex 個人 .codex/skills 與安裝快照吻合的預設 skills 快取。腳本或資源可能不同，不能據此刪除。
- `duplicateHooks` 核對同事件、matcher、類型、命令、args、條件及執行選項，含 Claude 已啟用插件預設 hooks/hooks.json 和內嵌宣告。`similarHooks` 另列可能相同的寫法，辨識簡單工具清單排序、引號、參數分隔、Windows 磁碟路徑及插件的 `${CLAUDE_PLUGIN_ROOT}/` 前綴。不執行命令或展開其他變數。複雜 Shell 或正規表示式須人工確認，不據此自動移除。
- `memoryFindings` 僅對明示的記憶檔或記憶清單檢查工具、技能或子代理語境下的反引號名稱、反引號內的 `$技能`／`/插件:技能` 及兩端 plugins/cache 版本路徑。依 `memory`（參數序號自 1 起）、`line`、`agent` 定位，不輸出引用或讀取所指路徑。disabled 表示停用，outdated 表示版本不同，unlisted 表示安裝快照未列出，missing 表示非空 Codex 可用清單與盤點皆未找到，unknown 表示證據不足。以完整 `--available` 和 `--codex-plugins` 複核，歷史敘述須人工確認。
- `overlap` 對兩端指令及技能文件去重後，計算跨文件重複長行。依授權指定清單或重複指定 `--memory` 加入家目錄或專案內的本機 Markdown，不主動掃描記憶庫。去除首尾及合併空白，略過標題、註解開頭、程式碼圍欄與不足 20 字元的行。duplicateRuleLines、memoryRuleLines、duplicateMemoryLines 分別是文件間、記憶與文件間、記憶間的相同行數。語意重疊或相反規則仍須人工核對。

### 依穩定識別碼比對記憶

先用 [custom-skills](../custom-skills/SKILL.md) 的 memory-update 核對清單。經授權後，使用 `compare --memory-index <清單.json> --memory-root <projects絕對路徑>` 代替 --memory。根目錄須在家目錄或專案內。只掃描清單內未標為 missing 的記憶，逐檔核對 SHA-256，不符即停止。memoryId 沿用清單 identity，memory 仍是本次選取序號。兩次用相同家目錄、專案、根目錄及專案代碼集合，report 即可比對新增、移除、改名或重排後的清單。舊序號報告不可混用，請先建立清單模式基準。

## 來源、技能資源及重複規則

兩端用同一個 `compare`。提供 --codex-plugins 的安裝快照，並在獲准比較本機記憶後使用 --memory-index 或 --memory。原始報告僅在本機保存。

- marketplaceGroups 依插件短名跨 marketplace 群組。sources 分列平台、完整 ID、狀態和版本。duplicateAgents 表示同端同時啟用，versionMismatch 只比較已啟用的已知版本，證據不足為 null。不同來源同名未必是同一產品。
- resourceGroups 比對已啟用且同短名或說明內容相同的技能目錄。以相對路徑、執行位、原始位元組核對 SKILL.md、scripts、references、assets、bin、lib 及其他檔案。differences 列出相異類別。identical 表示本機目錄一致，different 表示有差異。遇連結、不可讀、超過 20 層、2048 項或 64 MiB 時標為 unknown。舊欄位 identicalSkills 只比較說明檔。外部依賴及實際權限仍須人工核對，不自動刪除或停用。
- overlap.ruleSources 按優先順序區分已知插件技能文件 pluginDocs、其餘技能文件 skillDocs、全部位於 workflow-config 管理標記內的 managed 及其他 manual。管理標記是來源線索，完整性請另用 workflow-config 核實。納入已啟用插件的 SKILL.md 後請重建重複行數基準。
- memoryFindings 略過程式碼圍欄、常見歷史敘述、CLI 旗標、常見原生工具及未登記的程式識別字。明確的 $ 或 / 引用仍依目標平台核對。遇混合語境或不同拼法須回原文確認。

## 插件版本健檢

兩端均可在 compare 加 `--versions <可信任的 JSON 檔>`，並傳入 `--codex-plugins` 的 CLI 安裝快照。以完整插件 ID 為鍵。released 填已核實的正式版，claude、codex 只填各自本次會話實際載入的版本，無法確認就省略。不可把快取或設定當成會話證據。

```json
{"agent-workflows@zokmi-workflows":{"released":"v0.2.18","codex":"0.2.18"}}
```

逐端核對 health 的 installed、state、loaded 和 issues。version 表示安裝與發布不符，disabled 表示停用，cache 表示 Codex 安裝與快取不符，restart 表示會話與安裝或啟用狀態不符。unknown、unlisted、installation-unknown、version-unknown、session-unknown 均須補證據。多來源插件分開查，重新開啟會話後再核對。

## 健檢報告與差異

將 compare 的 JSON 透過標準輸入交給同一 CLI 的 `report - --format markdown`，或以 `report <本次檔案> --before <上次檔案> --format json` 比較。接受 compare JSON 及本工具輸出的 JSON、Markdown（須保留結尾資料區）。只讀本機授權檔案，報告保存於工作樹外。使用 --memory 時兩次須用相同家目錄、專案、清單來源、記憶選取和順序。工具核對插件清單來源、記憶數量和版本健檢對象，其他範圍須自行核對。

以平台、類別和短碼比對。current 表示單次快照，added、removed、changed、unchanged 分別為新增、未再出現、數量變化與持續。同名技能與插件計算來源數，Hook 依事件彙總註冊數，記憶依 memoryId 或舊模式的序號加上行號定位。未再出現可能源於掃描範圍或行號改變，仍須回原始健檢核實。短碼只供對照，報告仍屬私人資料。

## Hook 把關用途

兩端執行 `node bin/agent-roster.mjs compare`，核對 hookCoverage.purposes。configured 是在對應事件辨識到直接由 Node 執行已知腳本的登記數，涵蓋提交單號、提交與推送審查、編輯與提交風格、工作樹移除、相依目錄及快取清理。configuredOnly 顯示僅一端有登記。unclassified 是未能分類的命令筆數。設定來源包括 Claude 已啟用插件及設定、Codex hooks.json，未涵蓋所有原生能力。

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

## 多輪趨勢

```sh
node bin/agent-roster.mjs trend first.json second.md latest.json --format markdown
```

按時間由早到晚提供 2 至 100 份 compare 或 report 快照。只接受無連結的本機一般檔，單份上限 4 MiB、合計 16 MiB，識別碼數乘以輪數最多一百萬。可用一次標準輸入 -，預設 JSON。使用同一版、相同來源範圍及實測條件，範圍碼不符會中止。順序和證據完整性須人工核對。第一輪作為基準，rounds 計算每輪不同短碼的存在、新增、持續、消失及復發數量。items 記錄各輪數量、連續存在輪數、復發次數及最後出現輪次。短碼消失不等於人工結案。僅在本機彙整，不自動保存檔案。

## 雙端差異與健檢基準

Claude Code 和 Codex 都使用同一個 compare。先讀 resourceGroups 的 differences 定位檔案類別，再用 impact 篩選檢查順序。scripts 包含執行腳本，permissions 包含執行位元及工具權限文字，workflow 涵蓋步驟、標題、必須事項及判定詞，documentation 和 resources 則表示文件及其他資源變動。標記可重疊，僅作靜態線索。確認實際行為仍須核對差異並用隔離資料實測。無法完整讀取的群組維持 unknown。

以 --execution-checks 加入本次觀測的 JSON 陣列，每端、名稱和模式各限一筆。模式為 host、script、manual 或 mcp，結果為 passed、failed、blocked 或 unknown。使用兩端當輪能力清單，檢查 MCP 時也列出工具完整名稱。

```json
[
  {"agent":"claude","name":"push-review","mode":"script","outcome":"passed"},
  {"agent":"codex","name":"push-review","mode":"host","outcome":"unknown"},
  {"agent":"codex","name":"delivery-review","mode":"manual","outcome":"passed"},
  {"agent":"codex","name":"mcp__demo__read","mode":"mcp","outcome":"blocked"}
]
```

```sh
node bin/agent-roster.mjs compare --available codex.txt --claude-available claude.txt --execution-checks observations.json
```

execution 分列觀測與前置條件。listed 為完整名稱可見性，restricted 表示設定受限，unregistered 表示已知宿主用途缺少登記，unlisted 表示 MCP 名稱未列在提供的清單，unknown 表示沒有確認前置條件。缺席時先查清單範圍。這些資料不會授予審查資格或取代 --review-checks。直接執行腳本只記 script，宿主真正觸發的正反案例才交給 --hook-checks。

記憶掃描會略過常見元件、型別與布林常值，保留已知名稱、明示叫用、命名空間及斜線或錢號引用。overlap.manualOrigins 每組對應一行混合或人工重複規則。document 是本輪規則輸入序號，line 從 1 起算。以 scope、file 和 managed 核對專案覆寫或受管段落。匯入文件只標 import，報告不輸出規則正文。

baseline.analyzer 為分析規則版本。report 與 trend 區分家目錄、專案、記憶範圍、會話清單提供狀態、實測項目及插件清單與快取是否一致。變更範圍或從舊版升級時重新建立比較基準。cacheAligned 為 false 時先更新安裝清單再重掃，保留舊快照。相同範圍的結果變動仍能追蹤。

每個技能的 Markdown 分析上限為 4 MiB 及 100,000 個非空行，超限時資源比較回報 unknown。不同的 Hook 預期決策集合或技能 automatic／manual 測試模式須重建比較基準。

## 插件升級健檢

在新版執行 `node bin/agent-roster.mjs compare --codex-plugins <本機清單檔>`，使用最新的 `codex plugin list --json` 輸出。兩個欄位皆唯讀。

- `workflowConfig` 以執行副本內的規範檢查兩端全域指令。依 `action` 決定無需處理、預覽同步（preview-sync）或人工查明（inspect）。同步程序見 [workflow-config](../workflow-config/SKILL.md)。
- `pluginReviews` 依啟用的同名插件列出來源、版本差異、單端技能與共用技能差異。先確認安裝證據（verify-installation）、多重來源（resolve-sources）或不同市場（verify-source）。只有版本不同時建議 align-version。只有文件改變時 review-docs。權限、腳本、測試或技能範圍不同時 review-and-test，在兩端分別重測。none 僅表示可見技能資源未發現差異，未驗證插件根目錄或實際執行行為。
- `report` 以 policyDrift、pluginReview 短碼列出待處理項目。舊格式缺少檢查欄位時需重建同範圍基準。

## 兩端審查與 Hook 實測對照

沿用上面的 compare 參數。reviewCoverage 對照五種審查，route 顯示 native、equivalent 或 pending。status 為 no-session 時先補該端清單，planned 僅表示可規劃，verified 表示該項人選通過當輪可用性實測。其餘狀態沿用 reviewPlan 的待審原因。missing 列出替代者缺少的 authorized、independent、readOnly 或 qualified。未收到當輪清單時，不從磁碟推斷人選。實際交付仍需依 [delivery-review](../delivery-review/SKILL.md) 另行逐項授權並保存審查報告。

將同一組合成情境在兩個宿主的隔離專案各執行一次，先記錄預期，再從宿主事件及結果確認 triggered 和 actual。勿向遠端推送、清除真實快取或改寫使用者檔案。直接呼叫腳本只能使用 script。以下為格式範例，請替換為實際會話與 UTC 時間。清單僅保留非敏感代號，不填命令及路徑。

```json
[
  {"agent":"claude","purpose":"push-review","mode":"host","sessionId":"cc1","checkedAt":"2026-01-01T00:00:00.000Z","cases":[{"expected":"allow","triggered":true,"actual":"allow"},{"expected":"ask","triggered":true,"actual":"ask"}]},
  {"agent":"codex","purpose":"push-review","mode":"host","sessionId":"cx1","checkedAt":"2026-01-01T00:00:00.000Z","cases":[{"expected":"allow","triggered":true,"actual":"allow"},{"expected":"ask","triggered":false,"actual":null}]}
]
```

```sh
node bin/agent-roster.mjs compare --hook-checks checks.json --claude-session-id cc1 --codex-session-id cx1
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

### 雙端差異與記憶整併預覽

Claude Code、Codex 沿用上面的 `compare` 指令，直接讀取 JSON。提供兩端會話清單、插件清單及已驗證的記憶索引，可減少無法判定的項目。

| 欄位 | 判讀與處理 |
| --- | --- |
| `skillDifferences` | 先看 agent 與 reasons。disabled、denied 保留政策，若實測允許則核對政策是否生效。automatic-blocked、manual-blocked 分別檢查自動和手動權限。multiple-sources、different-source 先查來源。different-version、not-found 核對版本與安裝。清單不足時一併查看 pluginReviews，不逕行補裝。 |
| `pluginReviews[].skills[].behavior`、`resourceGroups[].behavior` | 按 Markdown 變動行辨識 permissions、command、delegation、branch。與 impact 的腳本差異一起判讀。這些關鍵字只能提示複驗方向，範例文字也可能命中。 |
| `memoryReviews` | 疑似引用按檔案狀態與歷史行線索分類。current、pending、unspecified 核對當輪能力，expired 檢查時效，archived、historical 保留追溯。沿用 memoryFindings 時仍排除純歷史行。 |
| `memoryMerges` | 比對跨檔至少 20 個 UTF-16 單位的段落，正規化水平空白並保留換行。依 locations 的 memory、memoryId（有索引時）與起迄行核對來源。遇到過期或封存先保留歷史。其餘逐段核對適用範圍，預覽不改檔。實際整併前另取得授權並備份原檔和索引，重建索引複查，必要時一併還原。 |
| `hookCoverage.auxiliary` | 逐端統計 RTK、Orca、Herdr 及 Codex 包裝入口。只辨識字面命令或固定的 Orca 回退格式。未知命令留在 unclassified，入口名稱不證明執行效果，也不計入八項用途實測。 |
