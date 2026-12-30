# Claude hooks 核對紀錄

2026-12-09 核對全域 `settings.json`、對應 JavaScript 與已啟用的 `security-guidance` 2.0.23。各 agent 執行 [共用審查要求](../AGENTS.md)。

| 來源 | 觸發 | 實際檢查與差異 |
| --- | --- | --- |
| `commit-number-guard.js`、`commit-review-gate.js`、`push-review-guard.js` | PreToolUse，Bash | 已移入 `review-gate-hooks` 插件，見下方「review-gate-hooks 行為」。安裝插件後移除全域設定。 |
| `worktree-remove-guard.js` | PreToolUse，`Bash\|PowerShell\|ExitWorktree`，程式內判斷是否 remove | 已移入 `worktree-env-hooks` 插件，安裝插件後移除全域設定，見下節。先比較被忽略的 `.bdd/`、`.superpowers/` 檔案在主 checkout 是否存在且大小相同。遇缺件或大小不同以 exit 2 擋下，通過後才拆除 worktree 內的 `node_modules` 連結。同大小異內容仍需人工比對。 |
| `security-guidance` | SessionStart 初始化、UserPromptSubmit、PostToolUse、Stop | 改檔工具後做樣式提示。符合 matcher 與 if 的 Bash／PowerShell commit、push 及 Bash `gt` 可啟動操作後的背景審查。全域 `ENABLE_STOP_REVIEW=0` 停用停止時的審查；`ENABLE_COMMIT_REVIEW` 預設開啟，仍受插件內部條件與環境影響。 |

Commit gate 對子代理 commit、未辨識改檔、讀不到 transcript、明確略過前綴及錯誤有放行條件。略過限使用者明確授權。兩個審查 hook 辨識 Edit／Write／MultiEdit／NotebookEdit、可寫 Task／Agent 與 Workflow；審查期間的 Task／Agent 例外由 transcript 推斷。Shell 直接改檔可能漏掉。呼叫訊號涵蓋整個對話，未確認審查完成、候選版本或發現處置。命令解析可用字面 `-C`，不展開 shell 變數，也不模擬 `cd` 後 CWD。

## Bash 與 PowerShell 觸發條件

四支提交及推送 hook 比照 worktree guard 分開登記 PreToolUse。Bash 保留原有的 `if`。PowerShell 每次都會啟動程序，依 `tool_name` 在程式內辨識命令，避免未經驗證的文字過濾漏掉完整路徑、呼叫運算子或續行。下表中的 Bash 條件只適用於 Bash。最上方的全域腳本表保留移植前的核對紀錄。

PowerShell 可辨識 `git`、`git.exe`、`& git`、`& "C:\Program Files\Git\cmd\git.exe"`、`git --% commit`、字面 `-C` 目錄、分號、管線、雙與、雙或、換行、反引號續行及區塊內的指令。單雙引號、成對引號跳脫、反引號跳脫和多行 here-string 會保留參數邊界。單號檢查只取可確定的訊息首行，變數展開等不確定訊息不介入。字串範例、註解和 Write-Output 的一般參數不視為命令。

兩端都不模擬前置 `cd` 或 `Set-Location`。請分開操作或明寫 `git -C`。風格檢查遇到先執行其他命令再提交時，沿用索引不確定的放行提示。靜態解析不判斷區塊是否執行，無法可靠涵蓋別名、動態組合、巢狀展開、Invoke-Expression、pwsh -Command、外部 .ps1 或停止解析標記後的完整原生參數語法。

PowerShell 的 `-C` 目錄含變數，或以 `--git-dir`、`--work-tree`、`--namespace` 指定其他環境時，需要把關的操作會要求確認。不得以目前倉庫或部分路徑的單號、索引或交付紀錄代替。請改用明確的 `git -C` 路徑或在目標倉庫執行。

解析器正本為 `skills/coding-style/lib/powershell.mjs`。修改後執行 `node scripts/vendor-core.mjs` 同步風格和審查插件的兩份副本，以 `node scripts/vendor-core.mjs --check` 和 `tests/delivery-review.test.mjs` 核對獨立封裝。


## coding-style-hooks 選裝行為

前端排版使用前端套件或工作區內精確安裝的 Prettier。請先完成專案導入，設定適用的 `.prettierrc` 與 `.prettierignore`。 [Prettier 導入步驟](../skills/coding-style/references/project-init.md#前端預設使用-prettier)

只在確認可信任的工作區從其目錄以 `--scope local` 選裝插件。命令型 hooks 以本機帳號權限在 Claude 的 Bash 沙箱外執行。`claude -p` 與 Agent SDK 不會顯示工作區信任提示。啟用前請確認專案、工具及其設定均可信任，包括已安裝的 ESLint、Prettier 及 .NET 工具。C# 提交檢查在暫存快照中執行 .NET 還原，可能連線至已設定的套件來源。 [工作區信任](https://code.claude.com/docs/en/hooks#workspace-trust) · [Bash 沙箱範圍](https://code.claude.com/docs/en/sandboxing#what-runs-outside-the-sandbox) · [插件安裝範圍](https://code.claude.com/docs/en/plugins/cli-reference#plugin-install)

Hook 以 Claude 啟動目錄為基準，在 Git 工作區內也涵蓋同一儲存庫登記的 worktree。`git -C` 指向另一個儲存庫時略過檢查，指回同一工作根時仍適用提交檢查。

| Hook | 觸發 | 範圍 |
| --- | --- | --- |
| `post-edit.mjs` | PostToolUse，`Edit\|Write\|MultiEdit` | 使用專案已安裝的 Prettier 排版，C# 用 `dotnet format whitespace`。只檢查 C# 新增或修改行的命名。專案模式對適用的 TypeScript／HTML 執行 ESLint，通用模式用輕量命名檢查。診斷回饋於工具結果。 |
| `commit-gate.mjs` | PreToolUse，PowerShell 或 Bash（`if: Bash(*git*commit*)`） | 專案模式由索引檢查版控規範、已暫存產物與程式碼。檢出確認的 error 或同步漂移時拒絕提交，必要檢查逾時時詢問，單純 warning 只回報。C# 提交檢查適用主對話；有 `agent_id` 的子代理與隊友略過 C# 檢查，仍檢查適用的 TypeScript、HTML 和同步。 |

索引缺少專案規範時以通用模式放行。專案模式即使沒有相關的已暫存程式碼，也會核對產物。工具缺少、設定或快照無法讀取時回報未完成的檢查。其餘檢查若已確認有 error 或同步漂移，仍會拒絕。`git commit -a`、指定路徑、互動式提交，或在同一指令先更新索引再提交等形式，當次放行並提示改成分開暫存及提交。先用 `git diff --cached` 核對候選，再用一般 `git commit` 讓索引檢查生效。

### 多個 C# 專案的快照檢查

兩個以上適用的獨立 SDK 專案會在索引快照內合併成一個暫存 `.sln`，一次執行 `dotnet format style`。方案只收錄本次受測專案，`--include` 使用相對於快照根的檔名。原有方案可能漏列專案，因此不會直接借用或覆寫。暫存方案隨檢查清除，受測工作樹不會建立方案或 obj/bin。

合併適用於使用預設編譯項目、單一 `netX.Y` 目標的簡單 `Microsoft.NET.Sdk` 專案，可含 Nullable、ImplicitUsings 和一般固定版本套件參照。若專案目錄相互巢狀，或含其他 MSBuild 設定、專案參照、分層 global.json 或 NuGet.Config，或無法安全表示路徑，整批沿用逐專案模式。CLI 一般檢查不合併。

方案檢查核對每個專案載入的 SDK EditorConfig 路徑，以及還原清單內的直接與間接套件。若套件包含建置資產、分析器或內容檔，會回到逐專案檢查。若無法確認涵蓋、還原失敗或報告無法判讀，就在同一個 150 秒預算內逐專案重驗。方案本身逾時則回報未驗檔案。已確認的 error 優先，重驗的 warning 不會覆蓋 error。

### 提交檢查逾時與手動重驗

Bash 和 PowerShell 共用 150 秒檢查時限，宿主維持 180 秒，預留 30 秒清理快照與輸出決策。從解析指令起計時，Git、索引快照、ESLint 和所有 .NET 專案共用剩餘時間。ESLint 每組最多 30 秒，.NET 每組最多 120 秒，含首次 format 的隱含還原、結束碼 4 時的 restore 和重驗。單次工具逾時或總時間用盡而未驗完時回傳 `ask`。已確認的 error 或同步漂移優先回傳 `deny`。

回覆列出前 16 個未驗檔案及其餘數量。若 Git 取得索引前就逾時，請先用 `git diff --cached --name-only` 確認範圍。手動重驗請建立空的暫存目錄，從倉庫根目錄用 `git checkout-index --all --prefix=../gate-copy/` 匯出索引（改用實際空目錄，保留尾端斜線）。在副本備妥專案依賴，分別進入各未驗檔案所屬的專案目錄執行適用的命令。避免在原工作樹執行還原，以免寫入原專案的 obj 或 bin。

```sh
dotnet restore
dotnet format style --no-restore --verify-no-changes --severity info
npx --no-install eslint .
```

Hook 將 SDK 家目錄、NuGet HTTP 快取和新還原套件放在快照。既有的絕對路徑 `NUGET_PACKAGES`（未設定時為家目錄下的 `.nuget/packages`）若為可用目錄，會加入 `NUGET_FALLBACK_PACKAGES`，讓 NuGet 可直接使用已展開的套件。未命中時仍需從設定來源還原，新增套件隨快照清理。這會讓檢查結果依賴使用者快取的內容及完整性。備援目錄沒有作業系統的唯讀保護，專案設定及建置程式仍以本機帳號執行，僅限可信任的專案及套件。

編輯後的 ESLint 快取位於當前 Git worktree 根的 `.eslintcache`，即使多個 worktree 共用依賴也各自建立快取。首次導入時檢查此路徑已加入 `.gitignore`。安裝時依正式切換步驟移除重疊的 `auto-format.js` 設定。 [正式環境切換](migration.md#claude-hooks-正式環境切換)

## worktree-env-hooks 行為

插件以使用者範圍安裝，對所有專案生效：`claude plugin install worktree-env-hooks@zokmi-workflows --scope user`。安裝後從全域 `settings.json` 移除同用途的舊設定，避免重複執行。 [正式環境切換](migration.md#worktree-env-hooks-正式環境切換)

| Hook | 觸發 | 範圍 |
| --- | --- | --- |
| `link-node-modules.mjs` | SessionStart（startup，async）、PostToolUse `EnterWorktree`；`--restore-pending`：移除 worktree 的 Bash／PowerShell／`ExitWorktree` 呼叫結束、失敗或被自動模式拒絕後，以及每次 UserPromptSubmit（涵蓋在權限對話框手動拒絕） | 在主 checkout 往下 6 層找含 `package.json` 與實體 `node_modules` 的目錄。worktree 同路徑的 lock 檔相同且沒有 `node_modules` 時建立連結；連結斷掉且 lock 相同時改指回主 checkout。repo 根目錄預設略過，因為在根目錄執行 `npm install` 會寫進主 checkout。`--restore-pending` 只依 guard 記下的清單，把移除前拆掉的連結還原成原目標（含根目錄與手動建立的連結）；worktree 已移除或路徑已有東西時略過。沒有清單時立即結束。清單每個 worktree 一個檔案；工具事件只還原該次移除目標的清單，避免並行移除中的其他 worktree 被提前還原。還原失敗的項目留在清單。連結路徑未被 `.gitignore` 涵蓋時寫入共用的 `info/exclude`。不刪除實體目錄，手動加 `--replace` 才替換；lock 不同一律略過，手動加 `--force` 才連結。 |
| `prune-angular-cache.mjs` | SessionStart（startup，async） | 刪除專案與其 worktree 中超過 3 天未修改的 `.angular/cache/*/angular-webpack/*`。這些是 `ng test` 的 webpack 快取，快取名稱含專案絕對路徑與 build options，無法跨 worktree 共用。天數可用 `ANGULAR_WEBPACK_CACHE_MAX_AGE_DAYS` 調整。判定依檔案修改時間；快取完全命中時 webpack 不改寫檔案，每天使用但原始碼未變的快取組仍可能被刪，代價只是下次測試完整編譯。 |
| `worktree-remove-guard.mjs` | PreToolUse，Bash 加 `if: Bash(*worktree*remove*)`；`PowerShell\|ExitWorktree` 不加 `if` | 只處理 linked worktree，目標一律換算成 worktree 根目錄（cwd 在子目錄也一樣）。指令解析涵蓋串接 `-C`、前置 `cd`／`Set-Location`／`pushd`、`~` 與跳脫空白，引號內提到的字串不算。先檢查被忽略的 `.bdd/`、`.superpowers/` 檔案，缺件以 exit 2 擋下且不動連結；通過後才拆除 `node_modules` 連結，只移除連結本身，並把原目標記入 session 的待還原清單（`~/.claude/worktree-env-hooks`，權限 0700；還原時只接受 worktree 內名為 node_modules 的連結）。PowerShell 指令以反引號為跳脫字元，反斜線不跳脫；`<`、`>` 重新導向不算進路徑。任一目標路徑不存在，或指令在引號外有 `worktree remove` 卻解析不出目標（例如含空白的 git 全路徑）時，輸出 ask 交由使用者確認，且不拆任何連結；其他檢查出錯時放行。手動拒絕不會觸發 PostToolUse 類事件，被拆的連結要等使用者下一則訊息才還原。 |

連結以 Node 的 `fs.symlinkSync(..., 'junction')` 建立，Windows 不需要系統管理員權限，其他平台建立目錄符號連結。Git Bash 的 `cmd //c mklink /J` 會靜默失敗，手動建立時改用 PowerShell `New-Item -ItemType Junction` 或 Node。手動用法與參數見各腳本開頭註解。

## review-gate-hooks 行為

優先規則適用於 [delivery-review](../skills/delivery-review/SKILL.md) 的 `--record` 紀錄。兩支審查 hook 在辨識到要檢查的命令時，從實際 worktree 私有 Git 目錄核對候選與每項報告雜湊格式。有效時採用跨會話紀錄，過期、損毀或缺項時 deny。提交後 HEAD 改變，推送前需重新確認並更新紀錄。紀錄由本機使用者提供，無法防止本機竄改。Hook 不讀報告原文，仍需由交付者核對報告及實際提交與推送範圍。下列對話判定只在無紀錄時使用。Codex 用相同 CLI 的 `--verify`。兩個插件各帶一份 evidence.mjs，修改後同步副本並執行 tests/delivery-review.test.mjs。

插件以使用者範圍安裝，對所有專案生效。安裝指令為 `claude plugin install review-gate-hooks@zokmi-workflows --scope user`。三支 hook 都掛在 Bash 和 PowerShell 的 PreToolUse。單號提醒維持既有例外政策。兩支審查 Hook 對需要完整判定的命令使用獨立工作程序，無效輸入、工作程序異常、逾時或無法核實的回覆一律 deny。無對話檔時仍核對既有證據及各端原有要求。 [正式環境切換](migration.md#review-gate-hooks-正式環境切換)

只有明確的 Bash 或 PowerShell 單一固定查詢可省去工作程序啟動。允許的完整字串為 `git status`（可單獨加 `-s`、`-sb`、`--short`、`--porcelain`、`--branch`）、`git --version`、`git branch --show-current`、`git rev-parse HEAD`、`git diff --stat`、`git diff --cached --stat`、`git diff --check`。既有解析器須同時確認沒有提交和推送，且工作模組及相依入口須成功載入。此路徑不讀對話或審查紀錄，也不執行 Git。其他命令（含前後空白、換行、動態語法、試跑）仍傳原始輸入給工作程序重新核對。命令辨識只決定是否需要這兩支 Hook 審查，並未授權執行命令。

兩支審查 Hook 的宿主設定各為 15 秒，監督程序含輸入等待限 12 秒，工作程序共用 10 秒，每次 Git 最多 5 秒。宿主直接終止監督程序或 Node 無法啟動時，程式無法保證送出拒絕。仍須依[精確驗證](../skills/delivery-review/references/verification.md)核實候選及授權。

| Hook | 觸發 | 範圍 |
| --- | --- | --- |
| `commit-number-guard.mjs` | `if: Bash(*git*commit*)` | 分支末段符合[共用分支規則](../skills/development-workflow/references/git-push.md)時（如 `6587-grid`、`feature/#6587_fix`），比對訊息開頭單號，不同或缺少時 ask。分支沒有單號但訊息有單號時附提醒並放行，兩邊皆無時 ask。無法解析訊息（如 `-F`、`--no-edit`）不介入。支援 `git -C <目錄>`。 |
| `commit-review-gate.mjs` | `if: Bash(*git*commit*)` | 只對 `feature/*` 與符合 `^\d+(?:$|[-_])` 的分支檢查。從本對話第一次辨識到改檔起，要求 `code-review`、`security-review`、`iso27001-secure-code-review` 的 Skill 呼叫或 slash 指令都出現過，缺項 deny。子代理（有 `agent_id`）的 commit、本對話沒改檔、`git` 前綴 `SKIP_REVIEW_GATE=1` 時放行；略過限使用者明確授權。熱修與 BDD 審核仍由共用規範要求。 |
| `push-review-guard.mjs` | `if: Bash(*git*push*)` | 對話紀錄可讀時，從最後一次辨識到的改檔後檢查 `code-review`。沒有辨識到改檔時仍檢查整段對話（含僅用 Bash 改檔），`hotfix` 和 `hotfix/*` 另查 `security-review`，缺少時 ask。純刪除、單獨推送 `--tags`、試跑（`--dry-run` 或 `-n`）不檢查。混合推送分支時仍檢查。 |

與原本 `~/.claude/hooks` 腳本的差異：commit／push 解析可略過 `-c`、`--no-pager` 等 git 全域選項，單號檢查也認得 `-am "…"` 這類合併短旗標；三支 hook 都改用 `git branch --show-current` 取分支，detached HEAD 時提示訊息顯示「(未知)」；`commit-review-gate` 的 deny 訊息把審查範圍寫成「相對整合分支 merge base」，不再寫死 develop。

三支 hook 逐段檢查串接的 Git 指令。Bash 未加引號的 `-C ~/repo` 會展開家目錄，未涵蓋巢狀指令替換與任意 heredoc。`readonly-auditor`、`sdd-reviewer`、`screenshot-verifier` 視為唯讀。

只有使用者明確授權時才能略過提交審查。Bash 用 `SKIP_REVIEW_GATE=1 git commit`，PowerShell 用 `$env:SKIP_REVIEW_GATE='1'; git commit`。只辨識同一工具輸入內緊接提交前的獨立賦值，後面的提交仍逐段檢查。單號與風格不受此略過影響。

改檔的辨識涵蓋 Edit／Write／MultiEdit／NotebookEdit、可寫的 Task／Agent 與 Workflow。審查技能呼叫到下一則真人訊息之間派出的子代理視為審查的一部分，不算改檔。Shell 直接改檔（sed、重新導向）看不到。審查訊號以整個對話計，不分 repo 或分支，也不確認審查結論與發現處置。

有有效交付紀錄時，只對單一 git push 命令中明確指定的 HEAD、目前分支全名或相同的完整 commit SHA 採用該紀錄。多來源、其他分支、隱含來源、複合命令和無法識別的形式要求人工確認。仍須自行核對目的地、Git 設定與實際送出的 refs。
