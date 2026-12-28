# Agent Workflows CLI v1.0 實作計畫

> 由 superpowers:executing-plans 依序執行，依專案規範保留提交與審查界線。

**目標**　在任意專案使用單一命令呼叫 11 個工具。

**架構**　以 Node.js 內建模組、固定指令表與獨立子程序轉送參數。npm 套件與插件獨立版控。

**環境**　Node.js 20 以上、npm、Python 3（限套件盤點）。

## 指令與封裝

- [x] 在 tests/cli.test.mjs 驗證說明、版本、未知命令、11 個路由、參數與程序錯誤。
- [x] 執行 `node --test tests/cli.test.mjs`，確認缺少入口導致失敗。
- [x] 新增 package.json 和 bin/agent-workflows.mjs，更新 README.md 的安裝及使用範例。
- [x] 重跑測試，比對實際工具輸出和結束碼。
- [x] 用 `npm pack` 在暫存目錄離線安裝並驗證命令，執行風格檢查並固定審查候選。
