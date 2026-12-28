# Agent Workflows

Claude Code 和 Codex 共用的開發、審查與交付技能。需要 Git、Node.js 20 以上，以及要使用的 Agent CLI。

## 插件安裝

只執行目標 Agent 的指令。已加入 `zokmi-workflows` 就略過第一行。若已有同名技能副本或連結，先[核對來源與備份](docs/migration.md)，避免重複載入。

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

## Hook 啟用

- **Claude Code** 可在可信任的專案另裝 [審查、風格與工作樹 Hook](docs/claude-hooks.md)。只安裝主插件不會啟用這三組 Hook。
- **Codex** 使用包含 Hook 的版本時，先在 `/hooks` 核對來源、命令與信任狀態。v0.2.35 尚未包含本分支新增的四個事件。已登記不代表已觸發，請用隔離專案驗證放行與攔截。

## 更新插件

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
