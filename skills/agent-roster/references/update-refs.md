# 更新第三方插件引用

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
