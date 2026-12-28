# Agent Workflows CLI v1.0 設計

在任意專案目錄執行 `agent-workflows coding-style status`，即可檢查該專案的規範。使用者可從本機 npm 套件安裝，也可直接用 Node.js 執行入口。CLI 版本為 1.0.0，現有插件維持 0.2.35。本次不發佈到登錄站。

## 指令範圍

| 子指令 | 對應工具 |
| --- | --- |
| `coding-style`、`workflow-config`、`agent-roster`、`custom-skills` | 各技能同名入口 |
| `delivery-review` | delivery-review 的 candidate.mjs |
| `session-handoff` | session-handoff 的 handoff.mjs |
| `worktree`、`ci-watch`、`release-check`、`cleanup-check` | development-workflow 的四個工具 |
| `collect-packages` | 以 Python 3 隔離模式執行 collect_packages.py，只收集套件證據 |

只列入技能文件公開的可執行工具。純文字指引、內部模組、倉庫維護腳本及 Hook 維持原用法。

## 執行與驗收

- 無參數或 `--help` 列出用途與子指令，`--version` 顯示 CLI 版本。未知名稱或路徑回傳結束碼 2 並提示用法。
- 由固定清單解析套件內入口，直接啟動子程序。沿用呼叫者的工作目錄、標準輸入輸出及原工具結束碼，完整轉交子指令後的參數。寫入仍須遵守原工具的預覽與確認機制。
- 測試包含跨目錄呼叫、中文與空白路徑、JSON 輸出、失敗結束碼、無效指令與缺少 Python。將 npm 封裝檔安裝到隔離目錄，確認實際命令可執行且相依檔案齊全。
