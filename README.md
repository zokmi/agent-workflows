# Agent Workflows

[AGENTS.md](AGENTS.md) 是跨專案規範來源。`skills/` 保存技能與可攜參考文件。原始指南的去向與本機差異見 [遷移對照](docs/migration.md) 和 [Claude hooks](docs/claude-hooks.md)。

## 安裝指定版本

需要 Git 與 PowerShell 7，支援 Windows、macOS、Linux。Windows 也可用 Windows PowerShell 5.1 執行安裝腳本。GitHub repo 為私人時，先配置有讀取權的帳號。

```powershell
git clone https://github.com/zokmi/agent-workflows.git
Set-Location agent-workflows
git fetch --tags
git switch --detach v0.1.1
pwsh -NoProfile -File ./Install-Skills.ps1 -Preview
pwsh -NoProfile -File ./Install-Skills.ps1
```

`v0.1.1` 為首個發布版本。也可把標籤換成完整 commit SHA，或從 [GitHub Releases](https://github.com/zokmi/agent-workflows/releases) 下載對應 ZIP／tar.gz，核對 `SHA256SUMS.txt` 後解壓並執行安裝。Windows PowerShell 5.1 使用 `powershell.exe -NoProfile -File`。

- `-Agent Codex` 寫入 `~/.agents/skills/`，`-Agent ClaudeCode` 寫入 `~/.claude/skills/`，省略時兩邊都處理。
- `-InstallRoot <路徑>` 指定代替家目錄的根。預覽回報 WouldInstall、Unchanged 或 Conflict，完全相同的安裝重跑為 Unchanged。
- 切換版本後先預覽。不同內容或同名非預期連結回報 Conflict，逐項核對並備份既有技能到技能搜尋目錄之外，再重跑。日常自動更新可採下節的連結安裝。

## 專案規範與新工作階段

將同一版本的 [AGENTS.md](AGENTS.md) 納入受測專案。已有 `AGENTS.md` 時逐段合併規範並保留專案指令。Claude Code 在同層 `CLAUDE.md` 加一行 `@AGENTS.md`，已有 CLAUDE.md 時保留既有內容並檢查相對路徑與重覆規則。規範更新時依 Git 差異更新專案合併版本並一同審查。

1. 在目標專案開全新會話。請 agent 說明首次提交前新功能分支的適用審查，及非空舊表無法推導歸屬時如何處理。Claude Code 可用 `/memory` 查匯入的指令檔。
2. Codex 用 `$development-workflow` 選取技能。Claude Code 直接安裝時用 `/development-workflow`，插件方式用 `/agent-workflows:development-workflow`。
3. 以無寫入的小情境請技能說明如何核對 BDD 受測服務位址，確認可讀同包的參考文件。再確認 Redmine、business-graph、Superpowers、BDD、一般審查、資安與 ISO 審查在該 agent 的實際能力。

## 自動同步

為每台裝置準備固定位置的獨立 checkout，切到受信任的發布分支，例如 `main`。安裝時加 `-Link`。Windows 建立目錄 junction，macOS／Linux 建立符號連結。持續使用同一路徑，更新會反映到兩邊的技能目錄。已安裝副本或既有同名連結依衝突方式處理。更新後開新會話確認 agent 是否重讀技能，插件快取依宿主更新方式刷新。

```powershell
pwsh -NoProfile -File ./Install-Skills.ps1 -Link -Preview
pwsh -NoProfile -File ./Install-Skills.ps1 -Link
pwsh -NoProfile -File ./Sync-Workflows.ps1 -Branch main
```

同步驗證 origin、當前分支與工作樹，fetch 後只允許 fast-forward。遇到未提交內容、分支分岔或遠端無法取得時，以非零退出。若改用 SSH clone，可明確指定 `-ExpectedOrigin` 為該可信 URL。需要固定版本的裝置使用前節的指定 Git 版本。

依 [排程範例](docs/scheduling.md) 設定 Windows、macOS 或 Linux 定期更新。若 agent 的沙箱限制連結指向的 checkout，將該 checkout 納入允許讀取的範圍，或使用副本／插件安裝。同步會更新 checkout 中的 AGENTS.md，已合併進各專案的版本依前節維護。

## 插件安裝

兩套 marketplace 讀同一個 `skills/`。同一 agent 選一種安裝方式，避免重複出現同名技能。

- **Codex** 在此 repo 根目錄執行 `codex plugin marketplace add .`，在 Codex 的 `/plugins` 或桌面插件目錄選 Zokmi Workflows 並安裝 Agent Workflows。若從 Git 掛載 marketplace，可用 `codex plugin marketplace add zokmi/agent-workflows --ref v0.1.1`。用 `codex plugin marketplace upgrade zokmi-workflows` 更新設定的來源，新會話再確認技能。 [OpenAI 插件封裝與 marketplace](https://developers.openai.com/plugins/build/plugins)
- **Claude Code** 在此 repo 根目錄執行 `claude plugin marketplace add .`、`claude plugin install agent-workflows@zokmi-workflows`。Git 遠端可用 `claude plugin marketplace add zokmi/agent-workflows`，固定版本可先 checkout 標籤再選本機目錄。更新本機 checkout 後，用 `claude plugin marketplace update zokmi-workflows`、`claude plugin update agent-workflows@zokmi-workflows` 並開新會話。 [Claude Code marketplace](https://code.claude.com/docs/en/plugins/create-marketplace)

插件只載入技能。專案指令仍由專案的 AGENTS.md／CLAUDE.md 載入。原機 hooks、其他插件與憑證各依既有來源設定。新增安裝目標時，在安裝腳本加入目標名稱與技能目錄，再跑暫存安裝驗證。

## 驗證與發布

```powershell
pwsh -NoProfile -File ./tests/Test-InstallSkills.ps1
pwsh -NoProfile -File ./tests/Test-SyncWorkflows.ps1
claude plugin validate .
```

[GitHub Actions](.github/workflows/release.yml) 在 Windows、macOS 和 Linux 跑安裝與同步測試。發布前同步更新三份插件 manifest 的版本，在已審查的 commit 建立同版本 `v*` tag 並推送。三平台測試通過後才建立 GitHub Release，附 ZIP、tar.gz 及 SHA-256 清單。可在 [Actions](https://github.com/zokmi/agent-workflows/actions) 查看測試與發布紀錄。
