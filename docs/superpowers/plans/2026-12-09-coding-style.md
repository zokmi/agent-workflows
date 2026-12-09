# coding-style 實作計畫

> **執行方式**　使用 `superpowers:subagent-driven-development` 逐項實作，由獨立 reviewer 核對各任務。勾選步驟前須保留對應的驗證結果。等使用者核准本計畫後開始。第一次 commit 留到任務 11。

**目標**　讓 Claude Code 與 Codex 共用 Markdown 程式碼規範、設定產生器與 CLI，並提供可選裝的 Claude coding-style-hooks 插件。

**架構**　核心與內建規範放在 `skills/coding-style/`。CLI 直接使用核心，插件使用腳本同步的核心副本及預設規範。CLI 工作目錄與提交閘門各使用明確的檔案讀取來源，產生器共用同一套規則合併與內容比對。

**技術**　Node.js 20+、ESM、JSDoc、`node:test`、`node:assert/strict`。使用目標專案已安裝的 Git、ESLint、Prettier 或 .NET SDK 能力。

**規格**　本文件的已確認設計、介面與驗收條件對應需求附件第〇至十一節。工作分支 `feature/coding-style` 由 `bef749c` 建立。撰寫時本機 `origin/main` 在 `5a2e17b`。實作啟動時重查差異，依分支流程整合時保留上游的機密保存與掃描規範及 v0.2.1 版本異動。

## 全域約束

- Repo 寫入範圍為指定 worktree。正式技能目錄與 Claude 設定僅供唯讀核對。共用檔案、樣本與日誌使用通用名稱與路徑。
- 新增的 `.mjs` 檔啟用 `// @ts-check`，新增或修改的函式加繁體中文 JSDoc。CLI、hook、文件及診斷使用繁體中文。維持零執行期依賴與原始碼發行方式。
- 核心僅用 Node 20.0 可用且穩定的 API，檔案與工具位置由入口傳入。在 CLI 與 hook 入口先判斷 Node 主版本，低於 20 時印提示並回傳 0。既有安裝、同步、發布與完整測試維持 Node 24 的支援契約。
- Windows、macOS、Linux 共用參數陣列呼叫，`shell: false`。ESLint、Prettier 由 Node 執行套件實際 bin 入口。暫存使用 `os.tmpdir()`，測試子程序的 HOME、USERPROFILE、CODING_STYLE_USER_FILE、CLAUDE_PLUGIN_DATA 與必要的工具設定都指向測試暫存。以清理鉤子回收測試資料。可被測試探索誤當入口的 ESLint／Prettier JavaScript fixture 以資料檔保存，執行時才物化為目標檔名。
- Git 檔名輸出採 NUL 分隔。匯入設定、外部執行及寫入均限制在已核對的工作根與對應專案，記錄可行的失敗原因。只在索引快照、報告等暫存區保留必要資料，避免在日誌或快取保存原始碼與機密。

## 已確認的設計

1. 合併順序為內建預設、使用者層、專案層。同鍵覆寫，異鍵聯集，保留來源層。環境變數 CODING_STYLE_USER_FILE 可覆寫個人檔位置。新團隊專案預設以 `extends: false` 固定完整規則與 exclude。選擇繼承時，專案 Markdown 只寫差異。
2. C# 由輕量檢查器檢查可確定的宣告，包含明寫 `async` 的方法。CLI `--full` 與主對話的提交閘門使用 dotnet format 補查可套用的樣式診斷。驗收時用輕量檢查的證據判定命名覆蓋。 [dotnet format](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-format) · [Roslyn IDE1006 修正程式](https://source.dot.net/Microsoft.CodeAnalysis.Features/src/roslyn/src/Analyzers/Core/CodeFixes/NamingStyle/NamingStyleCodeFixProvider.cs.html)
3. TS 完整布林前綴依既有的型別感知 ESLint 啟用，布林優先於頂層常數選項。生成設定提供明確的啟用參數。其他情況由輕量檢查處理可明確認出的布林宣告。 [typescript-eslint naming-convention](https://typescript-eslint.io/rules/naming-convention/)
4. 產物固定為 `eslint.naming.generated.js`，依最近的 `package.json` 判定 CommonJS 或 ESM。以 ESLint 設定副檔名選擇匯入範例，必要時以動態 `import()` 跨模組。 [Node.js 20 套件文件](https://nodejs.org/docs/latest-v20.x/api/packages.html#packagejson-and-file-extensions)
5. `warn` 只回報，`error` 使 check 失敗或拒絕 commit。專案既有 ESLint error 含 HTML。提交時另檢查產物同步。C# 初始嚴重度為 warning。ESLint 舊檔以逐檔方式把 naming-convention 降為 warn，該檔的新增命名違規也適用，直到移出清單。
6. CLI check 取 staged、unstaged 與未忽略的新檔路徑聯集，讀工作目錄最新版。提交閘門自索引取得內容和版控設定。`git commit -a`、指定路徑、互動式提交，以及同一指令先改索引再提交的形式，提示改為分開暫存與提交，當次放行。 [Git commit](https://git-scm.com/docs/git-commit#_description)

### Claude 契約

- Marketplace 根使用相對 source 註冊兩個插件。兩支 hook 採 Node exec form 的 `command`／`args`，使用 `${CLAUDE_PLUGIN_ROOT}` 讀資產。如需持久狀態，放在 `${CLAUDE_PLUGIN_DATA}` 並以同目錄暫存檔加 rename 發布。本期 ESLint 的例行快取依規格另存 Git worktree 根。
- JSON stdin，PostToolUse 回傳 `hookSpecificOutput.additionalContext`，PreToolUse 拒絕時回傳 `permissionDecision: "deny"` 與 `permissionDecisionReason`。有 `agent_id` 代表子代理或同程序隊友，兩者皆依非主對話處理 C#。`agent_type` 單獨出現時按主對話處理。
- 本機 Claude Code 2.1.339 已驗證雙插件 fixture、含空格路徑的 Node exec form 與兩個插件路徑變數。官方仍列內建 `claude-code-guide`，受控 CLI 回報查無代理；另一次派遣因缺憑證未啟動任何代理。PreToolUse／PostToolUse 的實際工具事件與 matcher 仍需任務 11 的登入環境驗收。插件文件以 2.1.139 為 exec form 功能門檻，CI 採已核對、支援 `validate --strict --json` 的版本。 [Hook 文件](https://code.claude.com/docs/en/hooks) · [插件 manifest](https://code.claude.com/docs/en/plugins/manifest-reference) · [版本紀錄](https://code.claude.com/docs/en/changelog)

## 檔案分工與交付順序

| 位置 | 責任 | 任務 |
| --- | --- | --- |
| `skills/coding-style/lib/`、`references/`、`test/` | Markdown、規則、外部工具、產生器、檢查與測試 | 1–5 |
| `skills/coding-style/bin/`、`SKILL.md` | CLI、唯讀盤點及導入工作流 | 6、9 |
| `plugins/coding-style-hooks/`、`scripts/vendor-core.mjs` | 獨立插件、兩支 hooks、核心副本與測試 | 7–8 |
| 共用指令、安裝測試、marketplace、發布流程 | 開發流程與發布交付 | 9–10 |
| 暫存驗收環境與同一份候選 | 真實工具驗收、審查、提交前確認 | 11 |

任務 1、2 可並行。任務 3 接續 1、2。任務 4、5 接續 3 並可並行。任務 6 接續 4、5。任務 7 接續 4、5，任務 8 接續 7。任務 9 接續 6–8，任務 10 接續 7–8。兩支 hook 共用的 vendoring 最後由任務 8 更新，任務 10 核對成品。

## 審查重點

- YAML 的 CRLF、引號內逗號與冒號、正規化後的重複鍵、危險物件鍵都能得到可定位結果（任務 1、3）。
- 既有 EditorConfig 含 BOM、CRLF、巢層覆寫或破損標記時，完整保留標記外內容並回報衝突（任務 4）。
- 輕量檢查排除註解、字串、範本常值與無法確定的變數型別（任務 5）。
- 掛載共用 node_modules 的 worktree、含空白的套件路徑與外部工具故障可正確處理（任務 7、8）。
- 部分暫存、僅在磁碟上新增規範、索引設定與實際檔案不同、空 HEAD 及路徑換行均有獨立測試（任務 2、8）。

---

### 任務 1 — Markdown frontmatter 與規則驗證

**檔案**　新增 `skills/coding-style/lib/yaml-subset.mjs`、`lib/schema.mjs`、`references/default-coding-style.md`、`test/markdown.test.mjs`、`test/fixtures/layers/{user,project}.md`，上述簡寫均相對於 `skills/coding-style/`。

**介面**　`parseFrontmatter(text: string, file: string): { data, locations }`；`validateLayer(parsed, file: string): LayerSettings`。LayerSettings 含上層 `extends` 及兩語言的 `naming`、`exclude`、`exclude_reset`。C# symbols 使用 `kinds`、`accessibilities`、`modifiers` 的列舉清單，style 對應 EditorConfig capitalization。TS 使用 selector、modifiers、types、format、prefix、suffix，允許 format 多選與 prefix／suffix 候選清單。

- [ ] 新增斷言，涵蓋純量、行內／區塊清單、規格允許的命名物件及 symbols 的純量清單、BOM／CRLF、引號與註解。錨點、別名、多行字串、任意深層物件回報檔案、行號與「不支援的語法」。`style: badCase` 回報 `csharp.naming[0].style` 與允許值，重複欄位及 `__proto__` 亦回報定位錯誤。
- [ ] 執行 `node --test skills/coding-style/test/markdown.test.mjs`，確認因解析與驗證介面尚缺而失敗。
- [ ] 實作限定語法與欄位驗證，安全處理使用者鍵。預設 Markdown 附繁中理由、正反例、無法靜態檢查的規則與決策紀錄。預設測試涵蓋 C# PascalCase、I 前綴、_camelCase、Async 後綴與參數／區域變數 camelCase，以及 TS PascalCase、camelCase、頂層 UPPER_CASE 和 is／has／can／should 前綴。
- [ ] 重跑同一指令。完成條件為預設文件可解析、所有失敗可定位、Markdown 正文獨立保留。

### 任務 2 — 程序執行、Git 來源與模式

**檔案**　新增 `skills/coding-style/lib/runner.mjs`、`lib/git.mjs`、`lib/mode.mjs`、`test/git-mode.test.mjs`、`test/fixtures/git/{mixed,non-git}/`。

**介面**　`runTool(executable: string, args: string[], options): ToolResult`，回傳 exitCode、stdout、stderr、outcome（exited／missing／timeout／failed），支援 Buffer 輸入與輸出。`gitRoot(cwd, run): string | null`、`changedPaths(root, run): string[]`、`readStaged(root, run): { entries, paths, read(path): Buffer | null }`。`detectMode(root, hasProjectFile): "project" | "general"`。

- [ ] 測試缺 Git、非 repo、主 checkout 與 linked worktree、空 HEAD、空格／換行、刪除、搬移、未忽略新檔、intent-to-add、部分暫存的 staged bytes 與磁碟 bytes 相反。驗證工具參數獨立傳遞，逾時與找不到執行檔回傳各自狀態。
- [ ] 執行 `node --test skills/coding-style/test/git-mode.test.mjs`，確認介面尚缺。
- [ ] 實作 PATH 與 cwd 傳遞、逾時、輸出大小限制與拋錯整理。`readStaged` 用 `rev-parse --git-path index` 找目前索引，在暫存以副本供 `ls-files --stage -z` 與 `diff --cached --raw -z --no-renames --no-abbrev --ita-invisible-in-index` 共用，處理空 HEAD 或索引尚未建立的情況。以同一份索引的 OID／mode 讀 blob，依位元組長度切割，留存常規檔案識別；未解衝突回報無法取得完整候選。CLI 的路徑聯集保留待檢查的現存檔。
- [ ] 重跑同一指令。完成條件為 mode、路徑與原始內容均能獨立重現，Git 測試 fixture 在暫存建立。

### 任務 3 — 三層載入、來源與路徑排除

**檔案**　新增 `skills/coding-style/lib/config-loader.mjs`、`lib/glob.mjs`、`test/config-loader.test.mjs`、`test/fixtures/layers/{reset,standalone}.md`。

**介面**　`loadConfig({ root, defaultFile, userFile, readProject }): EffectiveConfig`，回傳 mode、layers、每語言的 rules 與 excludes；rules 附來源層、檔案、行號及穩定鍵。`matchesGlob(path: string, pattern: string): boolean`；`isExcluded(path, language, config): boolean`。

- [ ] 測試三層覆寫、不同規則聯集、修飾詞與 types 換序仍同鍵、來源追溯、缺個人檔、`extends: false` 與單一語言的 `exclude_reset: true`。測試 Windows 分隔符、`**` 零層與多層、`*`／`?` 路徑邊界、`{a,b}`。
- [ ] 執行 `node --test skills/coding-style/test/config-loader.test.mjs`，確認介面尚缺。
- [ ] 實作集合排序正規化，高層完整取代同鍵。拒絕單層正規化後重複的鍵。跨鍵同時命中以工具的選擇器具體度處理。以專案根為專案 glob 基準，非 Git 情境使用本次 cwd。內建排除依賴、建置目錄及產物，文件說明全域路徑慣例。
- [ ] 重跑同一指令。完成條件為 worktree、通用模式與提交快照都能插入適用的讀取來源。

### 任務 4 — EditorConfig 與 ESLint 產物及同步

**檔案**　新增 `skills/coding-style/lib/editorconfig-writer.mjs`、`lib/eslint-config-writer.mjs`、`lib/sync-config.mjs`、`test/writers.test.mjs`、`test/fixtures/projects/{csharp,frontend,mixed}/` 的設定樣本。

**介面**　`renderEditorConfig(previous: Buffer | null, config): Buffer`、`renderEslintNaming(config, moduleType): string`、`planSync({ root, config, files }): SyncEntry[]`，每筆含 path、current、expected、狀態與 ESLint 匯入範例。files 為 CLI 或索引提供的列檔與讀取介面。

- [ ] 測試新檔含 `root = true`；既有 LF／CRLF／BOM 及無結尾換行的標記外內容逐位元組保留；重複、孤立或反向標記回報錯誤。測試兩個 ESLint 設定根（CommonJS／ESM）、生成來源註解、exclude、模組匯入成功、第二次生成逐位元組相同。
- [ ] 執行 `node --test skills/coding-style/test/writers.test.mjs`，確認介面尚缺。
- [ ] 實作精確標記 `# >>> coding-style:naming`／`# <<< coding-style:naming`，區塊含來源與「由 docs/coding-style.md 產生，請勿手改」。Roslyn 較具體的介面、非同步方法規則優先；以同一標記區塊限制排除路徑上的生成規則，保留原有巢層設定的正常覆寫機制。每個偵測到的現有 flat ESLint 設定根輸出命名設定，匯出 `codingStyleNaming({ typed = false } = {})`。typed 選項控制需型別情報的規則，前綴先剝除再驗證 PascalCase。產物僅含命名規則，排除範圍作用於此生成設定。
- [ ] 重跑同一指令。完成條件為讀取介面可在磁碟或索引產生相同預期，`planSync` 可獨立指出 missing／changed／unchanged。

### 任務 5 — 輕量檢查與外部 lint／排版工具

**檔案**　新增 `skills/coding-style/lib/light-checker.mjs`、`lib/formatter.mjs`、`lib/lint-tools.mjs`、`lib/reporter.mjs`、`test/checkers.test.mjs`、`test/fixtures/{csharp,typescript}/` 的正反例。

**介面**　`inspectDeclarations({ path, text }): Declaration[]` 供輕量檢查與盤點共用，Declaration 含 name、line、column、kind 與可確定的 flags。 `checkNaming({ path, text, config, lines? }): Diagnostic[]`；`formatFile({ file, root, run }): ToolResult | null`；`lintEslint({ files, root, run, cacheLocation? }): CheckResult`；`lintDotnet({ files, root, run }): CheckResult`；`summarize(result, limit): string`。Diagnostic 含 path、line、column、rule、severity（warning／error）、message、source。CheckResult 含 diagnostics、notices 與經檢查的檔案。

- [ ] 加入 C# 的 async／非 async、私有欄位、介面、區域宣告，及 TS 頂層常數、明確布林、函式、型別的正反例。註解、字串、無法判定的宣告不誤報；限制行集合時，既存未改宣告不回報。驗證過濾 exclude、Windows 空格路徑、Prettier 與 ESLint 30 秒、dotnet 120 秒、壞 JSON／報告、缺工具、ESLint warning 與 error。
- [ ] 執行 `node --test skills/coding-style/test/checkers.test.mjs`，確認介面尚缺。
- [ ] 依可識別宣告選最具體規則，移除前後綴後才檢查大小寫。工具入口由檔案向上找相應套件、ESLint flat config 或 .sln／.csproj，限制在當前適用根目錄。移植 auto-format 的副檔名範圍與 `dotnet format whitespace <目錄> --folder --include <檔名>`。用 Node 執行 JS bin。解析 ESLint JSON 與 `dotnet format style --verify-no-changes --include … --report …` 的暫存報告；只將可識別的診斷納入結果。報告無法確認嚴重度的項目以 warning 回報。完整模式標註 IDE1006 與無法判讀的工具結果。摘要每檔一行加前 N 條明細。
- [ ] 重跑同一指令。有真實工具時另外驗證 ESLint 與 .NET fixture，缺工具以清楚原因 skip。完成條件為輸入、嚴重度、工具結果與降級行為均可用注入 runner 重現。

### 任務 6 — CLI 與唯讀盤點

**檔案**　新增 `skills/coding-style/bin/coding-style.mjs`、`lib/project-scan.mjs`、`test/cli.test.mjs`，補充專案 fixture 的 package.json、Angular lint 設定、Directory.Build.props 及忽略樣本。

**介面**　`scanProject({ root, files }): ScanResult`，回傳專案設定、lint script 能力、命名分布與排除候選。CLI 提供 `init`、`status`、`check [檔案…] [--full] [--json]`、`sync [--check|--dry-run]`、`project-init-scan`。可檢查的情況使用 exit 0 表示成功／僅警告，exit 1 表示已證實的違規或同步漂移，exit 2 表示用法、設定或 CLI 操作錯誤。

- [ ] 以子程序測 `init` 地點、預設範本、取消不寫、更新保留未變更的個人內容；`status` 顯示層級與同步；`check` 驗證 diff 聯集、明確檔案、通用模式、不在 Git 時的提示與 JSON；`sync` 驗證未命中 project 時提示、dry-run 不寫、check 漂移／同步的 1／0。掃描 fixture 前後比對雜湊，斷言數量、範例、排除建議與已知缺少的 lint 依賴。
- [ ] 執行 `node --test skills/coding-style/test/cli.test.mjs`，確認 CLI 尚缺。
- [ ] 實作版本檢查、互動 init、CLI 錯誤格式與退出碼。CLI 兩種模式皆使用輕量檢查，專案模式另執行 ESLint 並合併同位置同規則的診斷。C# 僅在加 `--full` 時補跑 dotnet。非 Git 的 check 接受指定檔案，缺檔案時提示用法。sync 比較後以同目錄暫存檔及 rename 更新有變動的產物，寫入前先完成所有渲染與標記驗證。盤點透過 inspectDeclarations 計算可識別命名樣式的分布與範例，靜態辨識已知 lint script 缺工具與未配置目標，未知 script 標示待驗，避免執行任意專案命令或修改程式碼。
- [ ] 重跑同一指令。完成條件為所有使用者入口可在隔離環境呼叫，且只讀命令及預覽可證明不寫檔。

### 任務 7 — 插件封裝、vendoring 與 post-edit

**檔案**　新增 `plugins/coding-style-hooks/.claude-plugin/plugin.json`、`hooks/hooks.json`、`hooks/post-edit.mjs`、`vendor/core/`、`vendor/references/default-coding-style.md`、`test/post-edit.test.mjs`、`test/fixtures/frontend/`；新增 `scripts/vendor-core.mjs`、`tests/vendor-core.test.mjs`。插件內簡寫均相對於 `plugins/coding-style-hooks/`。

**介面**　`runPostEdit(input, { run, defaultFile, userFile }): HookResult`，HookResult 含可選 stdout JSON 與繁中 stderr 訊息。`node scripts/vendor-core.mjs [--check]` 同步核心和唯一來源的預設規範。

- [ ] 直接執行 `.mjs` 並送 stdin，驗證壞 JSON／無事件／排除路徑退出 0，成功格式化後的診斷用 additionalContext 回前 20 條。注入 runner 驗證先排版後 lint、工作檔更新後讀取、缺工具與逾時放行、共用 junction 時快取仍在 worktree 根、通用模式的 lint 只用輕量檢查。驗證 vendoring 的任一缺檔、內容不同或多餘檔案使 check 失敗。
- [ ] 執行 `node --test plugins/coding-style-hooks/test/post-edit.test.mjs tests/vendor-core.test.mjs`，確認 hook 和同步腳本尚缺。
- [ ] 登記 PostToolUse `Edit|Write|MultiEdit`，採 Node exec form。入口先判斷事件、路徑、建置目錄與產物，再延遲載入核心，用 config exclude 完成過濾後才排版。專案 TS／HTML 跑 `--cache --cache-location <git 根>/.eslintcache --format json`。C# 以格式化後行號定位 Git 新增或改動行；需要時使用工具回傳的 edit 範圍與 Write 新檔內容處理非 Git 情境。無可靠行範圍時回報該項未驗。通用模式檢查可辨識命名。所有 hook 以 stderr 回報工具故障並放行。
- [ ] 執行 `node scripts/vendor-core.mjs` 後重跑測試及 `node scripts/vendor-core.mjs --check`。完成條件為插件從自己的目錄獨立執行，核心與規範雜湊一致，事件回饋可解析。

### 任務 8 — Commit gate 與索引快照

**檔案**　新增 `plugins/coding-style-hooks/hooks/commit-gate.mjs`、`skills/coding-style/lib/commit-command.mjs`、`lib/staged-workspace.mjs`、`plugins/coding-style-hooks/test/commit-gate.test.mjs`、`test/fixtures/{index,worktree}/` 的檔案樣本；修改插件 `hooks/hooks.json` 與 vendor 副本。Git／工作目錄快照由測試動態建立。

**介面**　`parseCommit(command: string): { cwdParts, skip, kind } | null`，kind 為 staged 或 unsupported。`withStagedWorkspace({ staged, root, neededTools }, callback)`。 `runCommitGate(input, { run, defaultFile, userFile }): HookResult`。

- [ ] 直接執行入口並送 JSON，測 deny 結構、退出 0、明確 SKIP 前綴與訊息中同字串、`git -C` 引號、環境前綴、Windows git.exe、commit-tree／commit-graph、一般 Bash、複合命令與 unsupported 的通知。fixture 交叉測「staged 違規／工作區已修好」與反向、「staged 產物漂移／工作區同步」與反向。只在磁碟新增專案規範時仍按索引的通用模式放行。
- [ ] 注入 runner 測主對話的 C#、`agent_id` 略過全部 C#、單有 `agent_type` 仍檢查。以一份 typed fixture 把相依型別在索引定義成 boolean、磁碟改成 string，測實際快照內容與 ESLint 診斷。有 SDK 時以最小專案測可格式化診斷進入 report。再驗缺 Git／工具、故障、逾時、刪除及換行路徑、越出暫存根的路徑、暫存清理、索引內容及正式快取不受影響。
- [ ] 執行 `node --test plugins/coding-style-hooks/test/commit-gate.test.mjs`，確認提交入口尚缺。
- [ ] 加入 Bash matcher 與 `if: Bash(*git*commit*)`，以 Node 解析器判定實際 git commit 指令位置與字面 `-C`。解析含引號的 token，避免將引號內文字當命令；`SKIP_LINT_GATE=1` 僅接受該 git 指令的環境前綴，文件要求使用者明確授權。PreToolUse 檢查的是當下捕捉的索引，遇複合指令會先更動索引時採 unsupported 行為。
- [ ] 用凍結的索引 map 載入專案設定、計算產物一致性，並對主對話 staged C# blobs 做輕量命名檢查。需要外部工具時才在暫存建專案樹，以 OID 物化常規檔案及可安全解析的目錄，拒絕越出暫存根的路徑，依實際工具需求回報無法重建的 symlink 或子模組；只在快照內連結已裝的 node_modules。標準具型別 lint 從快照根執行，配置或相依來源無法安全投影時明列未驗。dotnet 可在快照內還原並產生報告，沿用 120 秒上限，缺 SDK／資產或無法還原時回報補查未驗。快照結束後以 finally 回收，用戶的 index、原始檔及 ESLint 快取無須為此改寫。
- [ ] 對已證實的 error 或 sync 漂移回傳 deny 和精簡清單，warning 以摘要提醒。缺工具或已知外部失敗僅略過該項；截獲 hook 自身例外時以 stderr 放行。重新 vendoring，重跑任務 7–8 測試和 `node scripts/vendor-core.mjs --check`。完成條件為索引與磁碟相反時決策符合索引，且通用模式、子代理與略過前綴都符合契約。

### 任務 9 — 技能、安裝與開發流程

**檔案**　新增 `skills/coding-style/SKILL.md` 與 `references/project-init.md`。修改 `AGENTS.md`、`skills/development-workflow/SKILL.md`、`docs/claude-hooks.md`、`docs/migration.md`、`README.md`、`tests/install.test.mjs`。安裝器沿用現成的技能目錄自動發現。

- [ ] 擴充安裝測試，先確認兩個 agent 的 copy 與 link 驗收因新技能尚缺而失敗。斷言重跑 Unchanged、衝突保留，並從新技能安裝目錄啟動 status／check。核對安裝前後同一個人規範雜湊。
- [ ] 撰寫 model-invocable SKILL.md，說明 init、check、status、sync 與 project-init。導入步驟依序確認 Git 基準與分支、唯讀盤點與命名分布、擬定 Markdown 與決策紀錄並停請使用者確認、同步和測空白排版、另取 ESLint 匯入修改的同意、建立遷移基準線、在 AGENTS.md（不存在則取 CLAUDE.md）加一行指向 docs/coding-style.md，另向使用者建議更新專案現有的其他 AI 指令檔。無 ESLint 的套件與工作量、EnforceCodeStyleInBuild、專案 CI 只列建議。
- [ ] 在保留相對路徑及 EditorConfig 階層的一次性專案副本，選一個既有 C# 檔於生成前後從相同原始內容各跑 `dotnet format whitespace` 供導入核對，比對輸出或檔案 bytes。以 ESLint 規則分組列既有違規檔與各組數量、導入日期，按精確檔案路徑設定 warn，明列修正後移除及新檔／搬移檔走 error。檢查 `.eslintcache` 是否納入 `.gitignore`。
- [ ] 更新共用 AGENTS 和開發工作流，在 coding 實作前載入適用規範、以及正式審查前先執行 check 並處置錯誤。文件補兩插件分工、安裝順序、三層優先順序圖、如何修改規範與 sync、YAML 限制、Codex 與 Claude 的使用範圍、hook 對照及放行條件。`post-edit` 取代 `auto-format.js`，既有審查與 push hooks 按各自用途保留。
- [ ] 執行 `node --test tests/install.test.mjs skills/coding-style/test/cli.test.mjs`，人工按 project-init 流程逐項核對文件門檻。完成條件為新技能可用兩種方式安裝，快取與本機遷移說明完整。

### 任務 10 — 兩套 marketplace、CI 與發布

**檔案**　修改 `.claude-plugin/marketplace.json`、`scripts/release.mjs`、`.github/workflows/release.yml`、`tests/release.test.mjs`；新增 `tests/plugin-layout.test.mjs`。Codex marketplace 既有技能插件繼續讀 `skills/`。

- [ ] 加入結構斷言，Claude 有 agent-workflows 及 `./plugins/coding-style-hooks`，兩個 source 皆有對應 manifest，Codex 仍只註冊 agent-workflows。發布 fixture 斷言新 manifest 缺少或版本不同會失敗，兩種封裝包含同版的插件檔與 vendor，SHA-256 清單仍正確。
- [ ] 執行 `node --test tests/plugin-layout.test.mjs tests/release.test.mjs`，確認新插件登錄與第四份版本核對尚缺。
- [ ] Claude marketplace 新增獨立插件，版本與其他三份 manifest 使用同一批准的 release 版本。`release.mjs` 讀 tag commit 的四份 manifest 核對版號，沿用 Git archive 與校驗流程。CI 保留三平台 Node 24 完整測試，新增三平台 Node 20 的新功能測試，使用下一段列出的明確檔案路徑。CI 執行 vendor check 和兩次 Claude 驗證，確保任一插件失敗即阻止發布。
- [ ] 重跑上述測試，執行 `node scripts/vendor-core.mjs --check`、`claude plugin validate --strict --json .`、`claude plugin validate --strict --json plugins/coding-style-hooks`。另外使用隔離 Claude 設定註冊並安裝兩個來源，驗證 marketplace 可解析實際相對路徑。完成條件為本機及 CI 候選均能區分根 marketplace 與獨立插件的驗證結果。

Node 20 矩陣命令。

```sh
node --test skills/coding-style/test/markdown.test.mjs skills/coding-style/test/git-mode.test.mjs skills/coding-style/test/config-loader.test.mjs skills/coding-style/test/writers.test.mjs skills/coding-style/test/checkers.test.mjs skills/coding-style/test/cli.test.mjs plugins/coding-style-hooks/test/post-edit.test.mjs plugins/coding-style-hooks/test/commit-gate.test.mjs tests/vendor-core.test.mjs tests/plugin-layout.test.mjs
```

### 任務 11 — 交付驗收、效能與首次提交

**檔案**　驗收在暫存使用任務 6–10 的 fixture、測試及短期工作 repo。以聊天回報完整證據。處理審查發現時只改對應任務檔案。

- [ ] 固定候選，記錄實際 merge base、已提交與 staged／unstaged 差異、未追蹤檔、Node 和工具版本。執行 repo 根 `node --test`（Node 24）、任務 10 的 Node 20 核心測試、vendor check、兩個 Claude validate。記錄新鮮結果與有條件 skip 的原因。
- [ ] 在隔離根分別安裝兩邊技能且不載 hook，讓真實 Claude 與 Codex 分別跑 status 及 check。留存 CLI 執行輸出和 agent 環境證據，依可用性逐項回報未驗。
- [ ] 在暫存 repo 載入 hook 插件，驗通用模式提醒及 commit 放行。依 project-init 取得確認後導入刻意與使用者層同鍵衝突的規則，核對 status 來源、改檔回饋、普通 staged commit 被擋及修正後放行、子代理不檢查 C#。在 linked worktree 重做並驗證共用 node_modules 時 `.eslintcache` 位於 worktree 根。測試實際 Bash matcher 對含 `-C`、環境前綴、`git.exe` 的事件及非提交命令。若 Claude 登入仍受限，分別標記真實事件與直接 stdin 測試結果。
- [ ] 記錄效能。對不符合條件的 hook 以相同 Node／Claude 版本與同主機測量外部程序總耗時，報中位數、P95、最大值及與 100ms 目標差距。另用相同 .ts fixture、工具版本與可重現的冷／暖快取狀態，量測舊 auto-format 與新 hook 的排版＋lint 耗時，附樣本數與工具。
- [ ] 在確定 check 通過後，對同一候選並行啟動 `code-review`、`security-review`、`iso27001-secure-code-review`。用候選 diff、機密掃描及逐項控制對照補證據。逐項處置並重驗受影響的審查。缺少必做審查或等效能力時依 AGENTS 列待審狀態。
- [ ] 參考 repo commit 歷史，第一次 commit 前請使用者確認訊息格式及提交授權。確認且審查完成後，以 1～2 個有意義的 commit 整理交付並停下，回報候選、測試、效能和未驗項目。推送前提醒切換有 repo 讀取權的 zokmi gh 帳號。推送、PR、tag、發布各等使用者指示。
- [ ] 核對交付。完成條件為同一候選的實測、效能、審查結果可追溯；未驗項具體列原因；經使用者確認的 1～2 個 commit 與候選內容一致。

## 正式環境切換清單

1. 核對正式環境重疊項。已知 PostToolUse 的 `auto-format.js` 與插件 `post-edit` 重疊；`commit-review-gate.js`、`push-review-guard.js` 為審查要求。安裝前列出當時的重覆項供使用者確認。
2. 取得使用者同意後，先備份 settings.json 為 settings.json.bak-coding-style，再移除舊 auto-format 的 PostToolUse 設定，保留腳本。
3. 正式發布後依 README 預覽 Claude 與 Codex 技能副本升級，完成替換並核對 Unchanged，再由 Claude 選裝 coding-style-hooks。
4. 合併後依使用者指示將主 checkout fast-forward 到核准版本，讓全域 CLAUDE.md 的 AGENTS 匯入讀到新版。
