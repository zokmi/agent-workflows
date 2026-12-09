# Agent Workflows

[AGENTS.md](AGENTS.md) 是跨專案規範來源。Codex 和 Claude Code 共用兩個技能。[development-workflow](skills/development-workflow/SKILL.md) 引導開發、審查與驗收。[propose-workflow-rule](skills/propose-workflow-rule/SKILL.md) 在開發中辨識可重用的做法，經你確認後向共用 repo 發送 PR。原始指南的去向與本機差異見 [遷移對照](docs/migration.md) 和 [Claude hooks](docs/claude-hooks.md)。

## 安裝指定版本

直接安裝需要 Node.js 24 或更新版本，同步 checkout 另需 Git。三平台共用同一組 Node.js 指令，使用內建模組即可執行。私人 repo 需先配置有讀取權的帳號。

```sh
git clone https://github.com/zokmi/agent-workflows.git
cd agent-workflows
git fetch --tags
git switch --detach v0.2.0
node scripts/install.mjs --preview
node scripts/install.mjs
```

也可把標籤換成完整 commit SHA，或從 [GitHub Releases](https://github.com/zokmi/agent-workflows/releases) 下載對應 ZIP／tar.gz，核對 `SHA256SUMS.txt` 後解壓並執行安裝。

- `--agent codex` 寫入 `~/.agents/skills/`，`--agent claude` 寫入 `~/.claude/skills/`，省略時兩邊都處理。
- `--install-root <路徑>` 指定代替家目錄的根。預覽逐項回報 `WouldInstall`、`Unchanged` 或 `Conflict`。完全相同的安裝重跑為 `Unchanged`。遇到內容不同的同名技能或非預期連結時，安裝器保留該項目並以非零狀態結束。

### 升級已有的技能副本

1. 取得目標版本，執行 `node scripts/install.mjs --preview`。從 0.1.x 升級時，已有的 `development-workflow` 副本可能因新增規範提案步驟而回報 `Conflict`，新技能會顯示 `WouldInstall`。
2. 逐一比對舊版 Release 內的技能目錄與發生衝突的安裝目錄，包括額外檔案。例如執行 `git diff --no-index -- "<舊版技能目錄>" "<本機技能目錄>"` 查看差異。有本機修改或無法確認來源時，保留原件，由維護者決定需要保留或合併的內容。
3. 確認為未修改的舊版副本後，將整個舊技能目錄移到兩個 agent 技能搜尋目錄以外的獨立備份位置。再次預覽應顯示 `WouldInstall`，執行安裝後重跑預覽，核對兩個技能均為 `Unchanged`。連結安裝在原 checkout 以 `--link --preview` 核對。

## 專案規範與新工作階段

將同一版本的 [AGENTS.md](AGENTS.md) 納入受測專案。已有 `AGENTS.md` 時逐段合併規範並保留專案指令。Claude Code 在同層 `CLAUDE.md` 加一行 `@AGENTS.md`，已有 CLAUDE.md 時保留既有內容並檢查相對路徑與重覆規則。規範更新時依 Git 差異更新專案合併版本並一同審查。

1. 在目標專案開全新會話。請 agent 說明首次提交前新功能分支的適用審查，及非空舊表無法推導歸屬時如何處理。Claude Code 可用 `/memory` 查匯入的指令檔。
2. Codex 在技能選單輸入 `$`，依名稱選取 `development-workflow` 或 `propose-workflow-rule`。採插件安裝時，選來源為 Agent Workflows 的技能。Claude Code 直接安裝時用 `/development-workflow` 或 `/propose-workflow-rule`，插件安裝時用 `/agent-workflows:development-workflow` 或 `/agent-workflows:propose-workflow-rule`。
3. 以無寫入的小情境請開發技能說明如何核對 BDD 受測服務位址，確認可讀同包的參考文件。再確認 Redmine、business-graph、Superpowers、BDD、一般審查、資安與 ISO 審查在該 agent 的實際能力。
4. 測試提案技能時，給一個模擬情境，例如「多次遇到發布包漏附校驗檔，考慮把『驗收時從發布頁下載並核對清單』寫入共用規範」。請它列出候選條文、適用範圍與 PR 目的地。回答「這次不採用」，確認提案就此結束，繼續原開發工作。

## 開發中的規範提案

開發、除錯或審查時，若發現有證據支持、值得跨專案採用的規則，`development-workflow` 會引導 agent 叫用 `propose-workflow-rule`。你也可以直接叫用它。Agent 先查既有規範與提案，再提供建議條文、適用範圍、目標檔案，以及預定開 PR 的 repo，請你決定是否採用。

你明確同意條文與發送 PR 後，agent 才在共用 repo 的獨立分支修改規範、執行適用審查並開 PR，回報連結供維護者審核。若你要求改寫，agent 會再確認新版條文。若你拒絕或尚未回覆，原開發工作可繼續，規範提案不寫入、不送出。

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

兩套 marketplace 讀同一個 `skills/`。同一 agent 選一種安裝方式，避免重複出現同名技能。

- **Codex** 在此 repo 根目錄執行 `codex plugin marketplace add .`，在 Codex 的 `/plugins` 或桌面插件目錄選 Zokmi Workflows 並安裝 Agent Workflows。若從 Git 掛載 marketplace，可用 `codex plugin marketplace add zokmi/agent-workflows --ref v0.2.0`。用 `codex plugin marketplace upgrade zokmi-workflows` 更新設定的來源，新會話再確認技能。 [OpenAI 插件封裝與 marketplace](https://developers.openai.com/plugins/build/plugins)
- **Claude Code** 在此 repo 根目錄執行 `claude plugin marketplace add .`、`claude plugin install agent-workflows@zokmi-workflows`。Git 遠端可用 `claude plugin marketplace add zokmi/agent-workflows`，固定版本可先 checkout 標籤再選本機目錄。更新本機 checkout 後，用 `claude plugin marketplace update zokmi-workflows`、`claude plugin update agent-workflows@zokmi-workflows` 並開新會話。 [Claude Code marketplace](https://code.claude.com/docs/en/plugins/create-marketplace)

插件只載入技能。專案指令仍由專案的 AGENTS.md／CLAUDE.md 載入。原機 hooks、其他插件與憑證各依既有來源設定。新增安裝目標時，在安裝腳本加入目標名稱與技能目錄，再跑暫存安裝驗證。

## 驗證與發布

```sh
node --test
claude plugin validate .
```

[GitHub Actions](.github/workflows/release.yml) 在 Windows、macOS 和 Linux 跑安裝、同步及發布封裝測試。發布前同步更新三份插件 manifest 的版本，在已審查的 commit 建立同版本 `v*` tag 並推送。三平台測試通過後才建立 GitHub Release，附 ZIP、tar.gz 及 SHA-256 清單。可在 [Actions](https://github.com/zokmi/agent-workflows/actions) 查看測試與發布紀錄。
