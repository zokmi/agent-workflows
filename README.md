# Agent Workflows

Claude Code 和 Codex 共用的開發、審查與交付技能。需要 Git、Node.js 20 以上，以及要使用的 Agent CLI。

## v2.0.0

[下載 GitHub Release](https://github.com/zokmi/agent-workflows/releases/tag/v2.0.0) · [安裝插件](#插件安裝) · [更新插件](#更新插件)

**升級前請先確認自動化腳本。** 主插件的 11 個工具只接受 `agent-workflows` CLI 呼叫。直接執行舊腳本會結束並回傳 2，遷移範例見下方。獨立 Hook 和技能指引仍可照常使用。

本版讓 Node.js 工具在 CLI 程序內執行，將[交付審查](skills/delivery-review/SKILL.md)的參數解析與 Git 查詢分開，減少重複查詢並保留既有證據格式。測試套件會自動納入新增的測試檔，並核對[審查 Hook](docs/claude-hooks.md) 與共用程式碼是否一致。

## 安裝 CLI

請將舊腳本改成 `agent-workflows <子指令>`。例如，把 `node skills/delivery-review/bin/candidate.mjs HEAD` 改成 `agent-workflows delivery-review HEAD`。這項限制管理命令入口，不提供本機程式碼的存取隔離。

下載並解壓縮 v2.0.0 的 ZIP 或 tar.gz，在包含 package.json 的目錄用 Node.js 20 以上和 npm 建立本機套件。CLI 與插件各自管理版本，安裝 CLI 不會變更 Claude Code 或 Codex 的插件設定。

```sh
npm pack
npm install -g ./agent-workflows-2.0.0.tgz
agent-workflows --version
agent-workflows --help
```

也可以直接執行 `node bin/agent-workflows.mjs --help`。安裝後切到要檢查的專案目錄，例如執行以下命令。

```sh
agent-workflows coding-style check --json
agent-workflows workflow-config sync --dry-run
agent-workflows agent-roster compare
agent-workflows delivery-review origin/develop
agent-workflows collect-packages ./src/App.csproj > packages.json
```

子指令後的參數、標準輸入輸出與結束碼沿用原工具。未知指令或無法啟動時回傳 2。寫入前請依對應技能核對預覽及授權。

| 指令 | 使用指引 |
| --- | --- |
| `coding-style`、`workflow-config` | [命名規範](skills/coding-style/SKILL.md)、[共用規範](skills/workflow-config/SKILL.md) |
| `agent-roster`、`custom-skills` | [代理盤點](skills/agent-roster/SKILL.md)、[自訂技能](skills/custom-skills/SKILL.md) |
| `delivery-review`、`session-handoff` | [候選審查](skills/delivery-review/SKILL.md)、[跨會話交接](skills/session-handoff/SKILL.md) |
| `worktree`、`ci-watch`、`release-check`、`cleanup-check` | [工作樹與發布檢查](skills/development-workflow/references/lifecycle.md) |
| `collect-packages` | [套件盤點](skills/generating-third-party-package-report/SKILL.md)需 PATH 中的 Python 3，以隔離模式收集 JSON 證據。報告撰寫與審核仍依技能指引執行。 |

## 插件安裝

先安裝同版本 CLI，再執行目標 Agent 的指令。已加入 `zokmi-workflows` 就略過第一行。若已有同名技能副本或連結，先[核對來源與備份](docs/migration.md)，避免重複載入。

### Claude Code

```sh
claude plugin marketplace add zokmi/agent-workflows
claude plugin install agent-workflows@zokmi-workflows
claude plugin list
```

### Codex

```sh
codex plugin marketplace add zokmi/agent-workflows
codex plugin add agent-workflows@zokmi-workflows
codex plugin list --json
```

**驗證安裝**　確認 `agent-workflows@zokmi-workflows` 已啟用，在目標專案開新會話，執行下表第一列。請 Agent 回報技能來源、版本及缺少的能力，先不要修改設定。

## 常用指令

| 用途 | Claude Code | Codex |
|---|---|---|
| [健檢設定與技能](skills/agent-roster/SKILL.md) | `/agent-workflows:agent-roster compare` | `$agent-roster compare` |
| [開發或修正問題](skills/development-workflow/SKILL.md) | `/agent-workflows:development-workflow` | `$development-workflow` |
| [檢查變更風格](skills/coding-style/SKILL.md) | `/agent-workflows:coding-style check` | `$coding-style check` |
| [提交前審查](skills/delivery-review/SKILL.md) | `/agent-workflows:delivery-review` | `$delivery-review` |
| [SQL 升級審查](skills/sql-migration-review/SKILL.md) | `/agent-workflows:sql-migration-review` | `$sql-migration-review` |
| [比對共用規範](skills/workflow-config/SKILL.md) | `/agent-workflows:workflow-config compare` | `$workflow-config compare` |
| [接續前次工作](skills/session-handoff/SKILL.md) | `/agent-workflows:session-handoff resume` | `$session-handoff resume` |

[全部技能](skills/) · [專案規範](AGENTS.md) · [匯入私人技能](skills/custom-skills/SKILL.md)

要在純暫存或完整提交後[沿用審查證據](skills/delivery-review/references/reuse.md)，先以 `--capture` 固定基準。用 `--check-equivalence` 預覽，逐項核准後才用 `--reuse`。[同樹直線前進](skills/delivery-review/references/target-advance.md)須另行選用，`--verify` 只接受精確紀錄。

## Hook 啟用

- **Claude Code** 可在可信任的專案另裝 [審查、風格與工作樹 Hook](docs/claude-hooks.md)。只安裝主插件不會啟用這三組 Hook。
- **Codex** 請在 `/hooks` 核對 `PreToolUse`、`PostToolUse`、`SessionStart` 和 `UserPromptSubmit` 的來源、命令與信任狀態。已登記不代表已觸發，請用隔離專案驗證放行與攔截。

## 更新插件

### 同步第三方插件的子代理與提示詞引用

更新第三方插件後，在目標專案執行第一行，預覽家目錄與專案的子代理及 Markdown 提示詞。CLI 會從 Claude Code 的啟用設定與安裝紀錄、Codex 的 `codex plugin list --json` 偵測各端版本。核對 `scopes` 的插件與略過原因，以及 `changes` 的檔案與理由後，再執行第二行。

```sh
agent-workflows agent-roster update-refs
agent-workflows agent-roster update-refs --apply
```

預設會掃描兩端的自訂技能 `SKILL.md` 和 `references/**/*.md`，無須逐一加 `--file`。`invalidRefs` 會列出失效或過期引用的檔名、行號與原因，資料不足的項目另列在 `unverifiedRefs`。已由 `custom-skills` 管理的副本只列在 `managedChanges`，請修改來源後同步。`--apply` 只套用 `changes`，不會刪除失效引用。

例如兩端都啟用 BDD Skills，且 `prompts/review.md` 寫著「請審查 BDD 情境」，CLI 會建議補上 `bdd-skills:bdd-scenario-audit`，分端標記版本。可用 `--agent claude` 或 `--agent codex` 限定平台，或用 `--no-auto` 只更新既有引用。要指定單一版本仍可加 `--plugin bdd-skills --version 5.43.0`。詳見[掃描範圍與限制](skills/agent-roster/references/update-refs.md)。

### 更新 Agent Workflows

依使用的 Agent 選一組執行。更新後開新會話，再核對已載入的版本。若市場固定在標籤或 commit，先確認目標版本。

**Claude Code**

```sh
claude plugin marketplace update zokmi-workflows
claude plugin update agent-workflows@zokmi-workflows
```

**Codex**

```sh
codex plugin marketplace upgrade zokmi-workflows
codex plugin list --json
```

若 Codex 市場已更新但插件仍是舊版，到 `/plugins` 檢查 Agent Workflows 的可用更新。

## 在原始碼倉庫執行測試

修改 coding-style 核心或 delivery-review 的 branch、delivery-tree、equivalence、evidence、git-context、verification 模組後，執行 `npm run sync:vendor` 更新 Hook 副本，再用 `npm run check:vendor` 唯讀比對。審查 Hook 僅同步上述六個模組與 PowerShell 解析器，保留手寫檔案。

使用 Node.js 24 執行 `npm test` 自動探索全部測試，Windows 最多同時執行兩份測試檔，其他平台最多四份，以減少 Git 子程序爭用資源。`npm run verify` 另核對 vendor 副本。使用 Node.js 20 執行 `npm run test:core` 核對相容性，涵蓋統一 CLI、Git 候選與所有 Hook 測試。測試需要 Git，部分案例另需 Python、.NET SDK 或檔案連結權限。跳過的案例須分開回報。

快速檢查可用 `npm run test:cli`、`npm run test:review`、`npm run test:hooks`、`npm run test:release` 或 `npm run check:vendor`。[run-suite.mjs](scripts/run-suite.mjs) 會從各插件的 `test/` 目錄遞迴探索 Hook 測試，從 `tests/` 選取檔名以 `delivery-` 開頭的審查測試，皆支援 `.test.mjs`、`.test.cjs` 與 `.test.js`。完整測試不受群組清單限制。

執行 `node --test tests/delivery-context.test.mjs` 可在暫存倉庫量測候選、寫入與驗證的 Git 呼叫次數和耗時。測試以呼叫次數檢查回歸，耗時僅供比較。
