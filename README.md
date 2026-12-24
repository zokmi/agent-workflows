# Agent Workflows

[AGENTS.md](AGENTS.md) 是跨專案規範來源。Codex 和 Claude Code 共用十二個技能。[development-workflow](skills/development-workflow/SKILL.md) 引導開發、審查與驗收。[propose-workflow-rule](skills/propose-workflow-rule/SKILL.md) 在開發中辨識可重用的做法，經你確認後向共用 repo 發送 PR。[coding-style](skills/coding-style/SKILL.md) 載入命名規範、檢查變更及管理專案產物。[agent-roster](skills/agent-roster/SKILL.md) 自動偵測已安裝的插件、技能與子代理，健檢並修正工作流，再依專案結構產生 Claude Code 子代理。[iso27001-secure-code-review](skills/iso27001-secure-code-review/SKILL.md) 依 ISO/IEC 27001:2022 與 OWASP Top 10（2025）審查程式碼並產出合規檢核報告，是新功能分支首次提交前的必做審查。[generating-third-party-package-report](skills/generating-third-party-package-report/SKILL.md) 盤點 .NET API 與 Angular 的第三方套件及授權，產出 Markdown 清單並交獨立唯讀子代理檢核。原始指南的去向與本機差異見 [遷移對照](docs/migration.md) 和 [Claude hooks](docs/claude-hooks.md)。

## 自訂專案經驗

Claude Code 使用 `/agent-workflows:custom-skills`，Codex 使用 `$custom-skills`。正式插件只提供[管理工具](skills/custom-skills/SKILL.md)。[範本與範例](custom-skills/README.md)放在搜尋目錄外，私人來源另存於本機，未經啟用不會載入。

先以 `validate` 檢查並人工審閱，再用 `import` 登記。以 `enable`、`sync`、`disable` 管理副本。寫入需要 `--apply`。以 `--project` 指定專案根目錄，或省略以使用個人範圍。可用 `--agent claude` 或 `--agent codex` 限定單端。

可用 `--git-commit` 核對本機 Git 來源，以 `history` 查看私人版本，並用 `rollback --version <digest>` 回復已啟用的副本。回復不改動原始文件。

使用 `doctor` 健檢來源、歷史與兩端副本。`suggest` 依本機記憶清單提供轉換建議。`backup`、`restore` 依範圍搬移私人技能與版本，寫入須核對預覽雜湊。詳見[管理指引](skills/custom-skills/SKILL.md)。

`git-push` 和 `git-pull` 可透過私人 GitHub 或本機 bare 倉庫同步單一技能。`memory-check` 可按 UTC 日期間隔建立本機報告，搭配 `--apply --watch` 在前景持續健檢。兩端共用登記與到期紀錄，操作前請依[自訂技能管理指引](skills/custom-skills/SKILL.md)預覽並確認範圍。

### 雙端審查與排程核對

- [agent-roster compare](skills/agent-roster/SKILL.md) 與 [delivery-review](skills/delivery-review/SKILL.md) 支援 `--review-checks`。以當輪會話代號及實測時間辨識過期、停用與未核實的審查能力。等效人選仍須逐項授權。
- 兩端的 [agent-roster compare](skills/agent-roster/SKILL.md) 可區分技能停用、權限限制與來源差異，標示第三方技能行為線索，分類記憶引用與 Hook 入口，並唯讀預覽重複段落。
- `agent-roster compare --hook-checks` 可匯入放行、詢問、拒絕和阻擋案例，並列安裝、登記與實際觸發結果。
- [custom-skills memory-baseline](skills/custom-skills/SKILL.md#核准排程改用新版清單) 可在預覽和核准後讓原排程採用新版記憶清單，保留舊清單與舊報告。

## 兩端共用規範

v0.2.15 新增 [workflow-config](skills/workflow-config/SKILL.md)，Codex 用 `$workflow-config`，Claude Code 插件用 `/agent-workflows:workflow-config`，直接安裝用 `/workflow-config`。以下命令從原始碼根目錄執行。

```sh
node skills/workflow-config/bin/workflow-config.mjs status
node skills/workflow-config/bin/workflow-config.mjs compare
node skills/workflow-config/bin/workflow-config.mjs sync --dry-run
```

自 v0.2.18 起，兩端都能用 `workflow-config compare` 查看受管理章節的增刪修改與 SQL 例外衝突。用 Codex 的 `$agent-roster` 或 Claude Code 的 `/agent-workflows:agent-roster` 執行 [compare](skills/agent-roster/SKILL.md)，核對完全重複與疑似等效的 Hook。明確指定 `--memory <Markdown>` 或 `--memory-index` 搭配 `--memory-root` 才檢查該記憶的工具引用與插件版本路徑。

先檢查個人指令、既有匯入和專案規範的重疊與例外。確認目標後才執行 `sync`，需要回復時先用 `rollback --backup <備份識別碼> --dry-run`。維護者更新根目錄 AGENTS.md 時須同步 skills/workflow-config/references/AGENTS.md，安裝測試會比對兩者。

## 交付審查與跨會話交接

| 技能 | Codex | Claude Code 插件 |
| --- | --- | --- |
| [交付審查](skills/delivery-review/SKILL.md) | `$delivery-review` | `/agent-workflows:delivery-review` |
| [Issue 工單與驗收回覆草稿](skills/issue-writing/SKILL.md) | `$issue-writing` | `/agent-workflows:issue-writing` |
| [SQL 升級審查](skills/sql-migration-review/SKILL.md) | `$sql-migration-review` | `/agent-workflows:sql-migration-review` |
| [跨會話交接](skills/session-handoff/SKILL.md) | `$session-handoff` | `/agent-workflows:session-handoff` |

使用同一個 worktree 時，可以請 Claude Code 保存進度，再用 Codex 接手。直接安裝的 Claude Code 使用 `/session-handoff`。工具用 `save` 保存去識別化摘要，`resume` 比對分支、HEAD 和變更內容，`close` 封存。移除 worktree 前另存需保留的紀錄。

開發流程包含 [分支來源與 hotfix 回併檢查](skills/development-workflow/references/git-integration.md)、[推送帳號與目的地檢查](skills/development-workflow/references/git-push.md) 及 [服務、資料庫與機密檢查](skills/development-workflow/references/environment-preflight.md)。這些步驟由 agent 依任務執行。

審查通過後可依 [交付審查](skills/delivery-review/SKILL.md) 用 `--record` 記下各報告雜湊，兩端以 `--verify` 重查。Claude Code 的選裝 [review-gate-hooks](docs/claude-hooks.md) 會核對現有紀錄。Codex 使用同一套 CLI。紀錄和交接皆在工作樹的 Git 私有目錄，不會隨 push 傳送。

可要求「整理臭蟲回報，保留原始錯誤訊息」、「根據已查證的根因整理診斷」、「整理功能調整前後差異」或「依本批實測紀錄整理驗收回覆，保留未驗項目」。調整影響評估與新需求資料評估各有獨立範本。

`issue-writing` 支援 [GitHub Issues](skills/issue-writing/references/platforms/github.md)、[GitLab Issues](skills/issue-writing/references/platforms/gitlab.md)、[Jira](skills/issue-writing/references/platforms/jira.md) 和 Redmine。可要求「為 GitLab 的 group/project#42 擬一則調整評估內部備註」或「把驗收回覆整理為 Jira Cloud v3 留言草稿」。技能只整理草稿及欄位，未連線也能使用。發布交由已授權的平台工具，保留 BDD 送出前與刊登後獨立審核。

Claude Code 直接安裝時用 `/delivery-review` 或 `/sql-migration-review`。更新插件或安裝技能後開新會話。交付審查需要 Git 和 Node.js 20 以上，請提供合併目標與驗收範圍。可先要求「以 origin/develop 為目標審查目前變更，列出候選指紋和待審項目，不提交」。SQL 審查可單獨要求「唯讀審查來源和交付 SQL，列出缺少的升級測試證據」。隔離實測須有相應授權。

### 共用的分支規則與記憶整理

v0.2.16 的 `delivery-review` 與 Claude 選裝 Hook 共用[分支解析](skills/development-workflow/references/git-push.md)。`6587-grid` 和 `feature/6587_grid` 會識別為工單 #6587。Codex 和 Claude Code 均可從候選 JSON 的 `branchPolicy` 核對單號、功能分支與熱修分支。

在同一工作樹使用 [session-handoff](skills/session-handoff/SKILL.md) 的 `list`、`audit` 盤點交接，以 `import --branch <分支> --dry-run` 預覽人工整理的摘要，結案前用 `archive --dry-run` 核對封存。原始私人記憶由使用者保留。程式查詢與 Windows 驗收請參考 [CodeGraph 與 Graphify](skills/development-workflow/references/codegraph.md) 和 [Windows 操作指引](skills/development-workflow/references/windows.md)。

### Windows 工作環境疑難排解

v0.2.17 可用 Codex 的 `$development-workflow` 或 Claude Code 的 `/agent-workflows:development-workflow`，直接安裝的 Claude Code 用 `/development-workflow`。例如「Git Bash 把容器路徑改成 Windows 路徑，請先唯讀排查」。[疑難排解指引](skills/development-workflow/references/windows-troubleshooting.md)列出七種症狀的檢查、處理及複驗方式。

## 安裝指定版本

直接安裝需要 Node.js 24 或更新版本，同步 checkout 另需 Git。三平台共用同一組 Node.js 指令，使用內建模組即可執行。私人 repo 需先配置有讀取權的帳號。

```sh
git clone https://github.com/zokmi/agent-workflows.git
cd agent-workflows
git fetch --tags
git switch --detach v0.2.29
node scripts/install.mjs --preview
node scripts/install.mjs
```

`v0.2.29` 是指定版本的示例，包含全部十一個技能。這一版可分析跨端技能差異與執行條件、辨識記憶引用語境、定位重複規則來源、預覽私人案例索引修正，並核對歷次健檢的比較範圍。Claude Code 和 Codex 共用同一套指令。也可把標籤換成完整 commit SHA，或從 [GitHub Releases](https://github.com/zokmi/agent-workflows/releases) 下載對應 ZIP／tar.gz，核對 `SHA256SUMS.txt` 後解壓並執行安裝。

- `--agent codex` 寫入 `~/.agents/skills/`，`--agent claude` 寫入 `~/.claude/skills/`，省略時兩邊都處理。
- `--install-root <路徑>` 指定代替家目錄的根。預覽逐項回報 `WouldInstall`、`Unchanged` 或 `Conflict`。完全相同的安裝重跑為 `Unchanged`。遇到內容不同的同名技能或非預期連結時，安裝器保留該項目並以非零狀態結束。

### 升級已有的技能副本

1. 取得目標版本，執行 `node scripts/install.mjs --preview`。從 0.1.x 升級時，已有的 `development-workflow` 副本可能因新增規範提案步驟而回報 `Conflict`，新技能會顯示 `WouldInstall`。
   從 0.2.10 或更早版本升級時，若已另外安裝 `third-party-package-report@third-party-package-plugins` 插件或在技能目錄放了 `generating-third-party-package-report`，安裝後會出現同名技能。確認舊插件沒有本機修改後執行 `claude plugin uninstall third-party-package-report@third-party-package-plugins --scope user`（Codex 用 `codex plugin remove third-party-package-report@third-party-package-plugins`），只保留本插件版本；技能目錄的舊副本依下一步處理。
   從 0.2.8 或更早版本升級時，若使用者技能目錄已有自行放置的 `iso27001-secure-code-review`，內容不同會回報 `Conflict`；採插件安裝時則會與插件技能同名並存。依下一步確認後移出舊副本，只保留本插件版本。
2. 逐一比對舊版 Release 內的技能目錄與發生衝突的安裝目錄，包括額外檔案。例如執行 `git diff --no-index -- "<舊版技能目錄>" "<本機技能目錄>"` 查看差異。有本機修改或無法確認來源時，保留原件，由維護者決定需要保留或合併的內容。
3. 確認為未修改的舊版副本後，將整個舊技能目錄移到兩個 agent 技能搜尋目錄以外的獨立備份位置。再次預覽應顯示 `WouldInstall`，執行安裝後重跑預覽，核對所有技能均為 `Unchanged`。連結安裝在原 checkout 以 `--link --preview` 核對。

## 專案規範與新工作階段

將同一版本的 [AGENTS.md](AGENTS.md) 納入受測專案。已有 `AGENTS.md` 時逐段合併規範並保留專案指令。Claude Code 在同層 `CLAUDE.md` 加一行 `@AGENTS.md`，已有 CLAUDE.md 時保留既有內容並檢查相對路徑與重覆規則。規範更新時依 Git 差異更新專案合併版本並一同審查。

1. 在目標專案開全新會話。請 agent 說明首次提交前新功能分支的適用審查，及非空舊表無法推導歸屬時如何處理。Claude Code 可用 `/memory` 查匯入的指令檔。
2. Codex 在技能選單輸入 `$`，依名稱選取 `development-workflow` 或 `propose-workflow-rule`。採插件安裝時，選來源為 Agent Workflows 的技能。Claude Code 直接安裝時用 `/development-workflow` 或 `/propose-workflow-rule`，插件安裝時用 `/agent-workflows:development-workflow` 或 `/agent-workflows:propose-workflow-rule`。
3. 以無寫入的小情境請開發技能說明如何核對 BDD 受測服務位址，確認可讀同包的參考文件。再確認 Redmine、business-graph、Superpowers、BDD、一般審查、資安與 ISO 審查在該 agent 的實際能力。
4. 測試提案技能時，給一個模擬情境，例如「多次遇到發布包漏附校驗檔，考慮把『驗收時從發布頁下載並核對清單』寫入共用規範」。請它列出候選條文、適用範圍與 PR 目的地。回答「這次不採用」，確認提案就此結束，繼續原開發工作。

## 程式碼風格

CLI 和 Claude Code 的選裝 hooks 需要 Node.js 20 以上。共用安裝、同步、發布及完整測試使用 Node.js 24 或更新版本。Codex 用 `$coding-style` 叫用技能。Claude Code 直接安裝時用 `/coding-style`，插件安裝時用 `/agent-workflows:coding-style`。開啟新會話後用 `$coding-style` 或對應 slash 指令確認技能已載入。兩個 agent 也可從專案工作目錄直接執行 `node "<已安裝技能目錄>/coding-style/bin/coding-style.mjs" status`，或改用 `init`、`check`、`sync`。

```text
內建預設 → 個人規範 → 專案規範
           ~/.config/agent-workflows/coding-style.md
                      <Git 根>/docs/coding-style.md
```

同鍵由右側覆寫，異鍵合併。`CODING_STYLE_USER_FILE` 可覆寫個人檔位置。團隊導入時預設在專案檔使用 `extends: false`，固定完整規則及排除清單。用 `init` 建立個人規範，或依技能的 [project-init 流程](skills/coding-style/references/project-init.md) 導入 Git 專案。Markdown frontmatter 使用受限的 YAML，包含兩格空白縮排、指定欄位與結構，避免錨點、別名及多行純量。正文可記錄理由和例外。 [內建規範格式](skills/coding-style/references/default-coding-style.md)

前端預設使用 Prettier 排版。依 `project-init` 在前端套件或共用工作區安裝精確版本、保留適用的設定並提交 lockfile。Claude hooks 使用這份本機套件，Codex 可直接執行同一版 CLI。 [Prettier 導入步驟](skills/coding-style/references/project-init.md#前端預設使用-prettier)

修改專案規範後先用 `sync --dry-run` 預覽，再用 `sync` 更新 `.editorconfig` 管理區塊與 `eslint.naming.generated.js`，一起審查及提交。首次啟用 ESLint 時依輸出的相容範例更新既有 flat config。型別感知的命名選項只用在既有 ESLint 提供型別資訊的設定。正式審查前執行 `check` 與 `sync --check`。若驗收前有提交候選，先用 `git diff --cached` 核對索引內容。

## 開發中的規範提案

開發、除錯或審查時，若發現有證據支持、值得跨專案採用的規則，`development-workflow` 會引導 agent 叫用 `propose-workflow-rule`。你也可以直接叫用它。Agent 先查既有規範與提案，再提供建議條文、適用範圍、目標檔案，以及預定開 PR 的 repo，請你決定是否採用。

你明確同意條文與發送 PR 後，agent 才在共用 repo 的獨立分支修改規範、執行適用審查並開 PR，回報連結供維護者審核。若你要求改寫，agent 會再確認新版條文。若你拒絕或尚未回覆，原開發工作可繼續，規範提案不寫入、不送出。

## 第三方套件清單

`generating-third-party-package-report` 用於列出 .NET API（csproj、sln、Directory.Packages.props）或 Angular 前端（package.json、angular.json）使用中的第三方套件與授權，例如資安、法遵或客戶要求的套件清單，或找出可移除的套件。需要 Python 3；Angular 專案須先 `npm install`，.NET 授權讀自本機 NuGet 快取。技能以 `python -I` 執行同包的 `scripts/collect_packages.py` 收集證據，依 `assets/report-template.md` 產出 `docs/<範圍>-第三方套件清單.md`，只列使用中的套件。未使用、待確認、授權風險等分析放在對話回報。報告須經獨立唯讀子代理逐項檢核全部 PASS 才交付。Claude Code 直接安裝時用 `/generating-third-party-package-report`，插件安裝時用 `/agent-workflows:generating-third-party-package-report`。

## 健檢工作流與產生子代理

在目標專案執行 `node "<技能目錄>/agent-roster/bin/agent-roster.mjs" compare` 比較 Claude Code 與 Codex 的插件設定、版本、重複技能、工作流缺項及 Hook 事件。可用 `--available <檔案>` 補充目前 Codex 會話列出的技能。快取版本僅作線索，啟用與載入狀態須分開核對。

`agent-roster` 用 `detect` 與 `audit` 盤點已安裝項目，並核對工作流文件引用。Claude Code 模式讀取插件、技能、子代理與指令。Codex 模式在兩個命令都加 `--agent codex`，檢查使用者及專案的 `AGENTS.md` 和 `.agents/skills`。已啟用插件的技能說明只用來判定項目是否已接上工作流，不回報其中的失效引用。健檢列出找不到、已停用、未被引用及重複定義的項目。Agent 確認結果後提出修正。共用規範走 `propose-workflow-rule`，私人與專案指令在你同意後修改，插件啟停由你決定。 [健檢結果判讀](skills/agent-roster/references/workflow-audit.md)

接著依偵測結果，從 [範本清單](skills/agent-roster/references/catalog.md) 挑出適用的子代理。通用範本寫入 `~/.claude/agents/`，包括獨立唯讀審核者、截圖核對者，以及 SDD 的實作者與審查者。專案層級範本先依 [探測步驟](skills/agent-roster/references/project-probe.md) 取得附路徑佐證的事實，再產生後端風險檢查、前端一致性檢查與 SQL 腳本審查，寫入 `<Git 根>/.claude/agents/`。

寫入前，agent 會列出每個檔案的狀態（WouldInstall、Unchanged、WouldUpdate、Newer 或 Conflict），取得你的同意後才以 `install` 寫入。安裝器拒絕含連結的目的地路徑，取代既有檔案前會再次核對內容。健檢允許跟隨本機使用者技能的安裝連結，也可用 `--file` 指定額外的本機文件。專案與插件內指向範圍外或遠端共享的連結會略過。審查型子代理的工具白名單排除 Edit 和 Write，保留 Bash 讀取差異與執行測試，改檔限制由子代理本文約束。可用 `node "<已安裝技能目錄>/agent-roster/bin/agent-roster.mjs" inspect <檔案>` 查看管理標記與手動修改狀態。Codex 會在對話中提供產生的子代理內容。Claude Code 直接安裝時用 `/agent-roster`，插件安裝時用 `/agent-workflows:agent-roster`。

## 手動同步 checkout

為每台裝置準備固定位置的獨立 checkout，切到受信任的發布分支，例如 `git switch main`。需要隨 checkout 更新技能時，安裝時加 `--link`。Windows 建立目錄 junction，macOS／Linux 建立符號連結。保持同一路徑，兩個 agent 的技能目錄即能讀到手動同步後的內容。

```sh
node scripts/install.mjs --link --preview
node scripts/install.mjs --link
node scripts/sync.mjs --branch main
```

同步驗證 origin、當前分支與工作樹，fetch 後只允許 fast-forward。遇到未提交內容、分支分岔或遠端無法取得時，以非零退出。若改用 SSH clone，可明確指定 `--expected-origin` 為該可信 URL。需要固定版本的裝置使用前節的指定 Git 版本。

若 agent 的沙箱限制連結指向的 checkout，將該 checkout 納入允許讀取的範圍，或使用副本／插件安裝。同步後開新會話確認技能已更新。副本依前節升級，插件依下節刷新快取。同步也會更新 checkout 中的 AGENTS.md，已合併進各專案的版本須逐案審查更新。

## 插件安裝

同一個 repo 的兩套 marketplace 提供 `agent-workflows` 技能插件。Claude Code 的同一個 marketplace 另提供三個選裝的 hook 插件：`coding-style-hooks` 啟用改檔後的排版／檢查及提交前的索引檢查；`worktree-env-hooks` 讓 worktree 共用主 checkout 的 `node_modules`、修剪 Angular 測試快取，並在移除 worktree 前保護連結與工作檔；`review-gate-hooks` 在 `git commit` 前核對單號與新功能分支的必做審查，在 `git push` 前確認最後一次改檔後已跑 `code-review`。各插件可各自安裝。每個 agent 選擇直接安裝、連結或技能插件其中一種方式。

- **Codex** 在此 repo 根目錄執行 `codex plugin marketplace add .`，在 Codex 的 `/plugins` 或桌面插件目錄選 Zokmi Workflows 並安裝 Agent Workflows。若從 Git 掛載 marketplace，可用 `codex plugin marketplace add zokmi/agent-workflows --ref <ref>`，將 `<ref>` 換成已發布且包含 coding-style 的標籤或完整 commit SHA。用 `codex plugin marketplace upgrade zokmi-workflows` 更新設定的來源，新會話再確認技能。 [OpenAI 插件封裝與 marketplace](https://developers.openai.com/plugins/build/plugins)
- **Claude Code** 在此 repo 根目錄執行 `claude plugin marketplace add .`、`claude plugin install agent-workflows@zokmi-workflows`。Git 遠端可用 `claude plugin marketplace add zokmi/agent-workflows`，固定版本可先 checkout 標籤再選本機目錄。更新本機 checkout 後，用 `claude plugin marketplace update zokmi-workflows`、`claude plugin update agent-workflows@zokmi-workflows` 並開新會話。 [Claude Code marketplace](https://code.claude.com/docs/en/plugins/create-marketplace)

使用包含 coding-style 的版本時，先安裝技能並在新會話確認 `coding-style status` 與 `check`。若要啟用 Claude hooks，先依 [本機切換步驟](docs/migration.md#claude-hooks-正式環境切換) 核對舊 hook，再到每個確認可信任、要啟用 hooks 的工作區執行 `claude plugin install coding-style-hooks@zokmi-workflows --scope local`，並從該工作區開新會話。更新同一個 marketplace 後，在已啟用的工作區執行 `claude plugin update coding-style-hooks@zokmi-workflows --scope local`。Hook 插件的 Node exec form 需要 Claude Code 2.1.139 或更新版本。專案指令由各專案的 AGENTS.md／CLAUDE.md 載入。安裝器自動發現 `skills/*/SKILL.md`。 [Hook 觸發與放行條件](docs/claude-hooks.md)

`worktree-env-hooks` 只做本機環境維護，不讀專案設定，以使用者範圍安裝，對所有專案生效。先依 [切換步驟](docs/migration.md#worktree-env-hooks-正式環境切換) 核對並備份設定，執行 `claude plugin install worktree-env-hooks@zokmi-workflows --scope user`，再移除全域同名舊 hook 並開新會話。更新時執行 `claude plugin update worktree-env-hooks@zokmi-workflows --scope user`。

`review-gate-hooks` 把 [首次提交與交付審查](AGENTS.md#首次提交與交付審查) 落實成 Claude Code 的 PreToolUse 閘門，以使用者範圍安裝，對所有專案生效。先依 [切換步驟](docs/migration.md#review-gate-hooks-正式環境切換) 核對並備份設定，執行 `claude plugin install review-gate-hooks@zokmi-workflows --scope user`，再移除全域同名舊 hook 並開新會話。更新時執行 `claude plugin update review-gate-hooks@zokmi-workflows --scope user`。 [觸發與放行條件](docs/claude-hooks.md#review-gate-hooks-行為)

## 兩端共用的維護工具

| 用途 | 技能及入口 |
| --- | --- |
| 分類分支記憶、預覽及備份封存 | [session-handoff](skills/session-handoff/SKILL.md) 的 classify、migrate |
| 自動配對會話可用審查與已授權替代者 | [delivery-review](skills/delivery-review/SKILL.md) 的 --session、--allow-reviewer |
| 核對工作樹起點與清理條件、檢查兩段 PR 及發布流程 | [development-workflow](skills/development-workflow/references/lifecycle.md) 的 worktree.mjs、release-check.mjs |
| 比對發布、安裝、啟用與會話版本 | [agent-roster](skills/agent-roster/SKILL.md) 的 compare --versions |
| 手動執行 macOS ARM64 驗證及追蹤容量取消 | [development-workflow](skills/development-workflow/references/lifecycle.md) 的 ci-watch.mjs，預設唯讀 |
| 分開核對技能停用、會話列名、自動及手動呼叫結果 | [agent-roster](skills/agent-roster/SKILL.md) 的 compare --skill-checks |
| 逐端逐項核對審查人選、授權、獨立性及唯讀條件 | [agent-roster](skills/agent-roster/SKILL.md) 和 [delivery-review](skills/delivery-review/SKILL.md) 的 --reviewers |
| 預覽記憶增量、另存新版並追蹤改名後的同一筆記憶 | [custom-skills](skills/custom-skills/SKILL.md) 的 memory-update 和 [agent-roster](skills/agent-roster/SKILL.md) 的 compare --memory-index |
| 跨市集同名插件、完整技能目錄差異、記憶誤判過濾與重複規則來源 | [agent-roster](skills/agent-roster/SKILL.md) 的 compare |
| 核對兩端 Hook 把關用途及多輪復發趨勢 | [agent-roster](skills/agent-roster/SKILL.md) 的 compare --hook-checks 與 trend |
| 檢查私人技能到期、停用、封存與還原條件 | [custom-skills](skills/custom-skills/SKILL.md) 的 lifecycle |
| 核對私人案例索引漏列、過期及封存後異動 | [custom-skills](skills/custom-skills/SKILL.md) 的 case-check |
| 比對兩端審查能力、唯一短名與歧義 | [agent-roster](skills/agent-roster/SKILL.md) 的 compare --claude-available 和 --available |
| 比較兩次健檢並輸出 JSON 或 Markdown | [agent-roster](skills/agent-roster/SKILL.md) 的 report --before |

## 雙端會話驗證

在可信任的原始碼根目錄執行 `node scripts/runtime-smoke.mjs --offline claude` 或將最後一項改成 `codex`。離線模式只檢查隔離副本和合成資料。需要實際會話時，先確認已登入並同意使用模型服務及額度，再分別執行下列命令。

```sh
node scripts/runtime-smoke.mjs --live claude
node scripts/runtime-smoke.mjs --live codex
```

Claude Code 透過臨時插件載入，Codex 透過專案 .agents/skills 載入。兩端只在測試副本加入一次性指令，驗證工具實際執行 agent-roster report 且輸出符合預期。測試不安裝插件，也不涵蓋正式 marketplace 安裝狀態或所有技能。會話可能傳送技能說明及合成資料至模型服務。請勿在副本中放入私人資料。未取得工具證據時回傳非零，請檢查登入、CLI 版本和沙箱支援。

## 驗證與發布

```sh
node --test
claude plugin validate .
claude plugin validate ./plugins/coding-style-hooks
claude plugin validate ./plugins/worktree-env-hooks
claude plugin validate ./plugins/review-gate-hooks
```

[GitHub Actions](.github/workflows/release.yml) 在 Windows 和 Linux 自動執行安裝、同步及發布封裝測試。發布前同步更新插件 manifest 的版本，在已審查的 commit 建立同版本 `v*` tag 並推送。手動執行可加跑 macOS ARM64，不影響發布。推送版本標籤後，五項自動驗證通過才建立 GitHub Release，附 ZIP、tar.gz 及 SHA-256 清單。可在 [Actions](https://github.com/zokmi/agent-workflows/actions) 查看測試與發布紀錄。

## 插件升級後驗證

兩端均可執行 [agent-roster](skills/agent-roster/SKILL.md) 的 `compare`，檢查共用規範漂移與同名插件差異。移除舊快取前，逐端依 [版本切換與舊快取檢查](skills/development-workflow/references/lifecycle.md) 核對排程、設定及 Hook。

跨端審查能力與八項 Hook 的正反案例見 [agent-roster](skills/agent-roster/SKILL.md)。[清理操作](skills/development-workflow/references/lifecycle.md) 支援使用中標記、程序快照，以及依預覽摘要將舊版移出快取。
