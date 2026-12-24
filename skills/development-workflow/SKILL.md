---
name: development-workflow
description: 開發新需求、修正臭蟲、資安問題或管理工作樹、檢查發布進度或排查 Windows 開發環境異常時使用，從工單與業務規則追溯到實作、測試、首次提交前審查、BDD 驗收與交付。
---

# 開發工作流

管理工作樹或發布時，兩端均從本技能安裝目錄執行 [工作樹與發布檢查](references/lifecycle.md)。先確認目標倉庫、分支和授權。CI 等待 macOS ARM64 執行器時，依同一指引查核容量證據。

在查需求、實作、測試或審查的過程中，若發現可跨專案重用且有證據的規範缺口，當下叫用 `propose-workflow-rule` 向使用者提案。可依技能名稱叫用，或讀取同一安裝來源的 [規範提案技能](../propose-workflow-rule/SKILL.md)。等使用者確認具體條文與送 PR 的範圍期間，繼續原本已授權的開發工作。

1. **查需求**。接手前次工作時先用 [session-handoff](../session-handoff/SKILL.md) 的 resume 核對現況。先讀專案指令及 README。指定 Redmine 單號時，以 Redmine MCP 讀完整概述、驗收條件、相關單及有關附件／筆記。MCP 連線故障用 `redmine:redmine-doctor`；缺整合時用已授權的唯讀網頁、API 或使用者提供的匯出；保留版本與缺件。業務規則先查 business-graph，再以專案 BDD、規格與實際程式交叉核對。缺圖譜時使用可讀規格與測試，遇衝突標明依據並釐清。
2. **查程式**。建立工作樹及整合前依 [分支來源與整合檢查](references/git-integration.md) 選定起點，隔離其他任務。有索引時依 [CodeGraph 與 Graphify](references/codegraph.md) 追符號與呼叫路徑。缺工具時以 `rg`、語言伺服器、Git 與實際檔案追入口、合約和影響範圍。要隔離工作時依 [worktree.md](references/worktree.md) 與 `superpowers:using-git-worktrees` 的適用部分。
3. **設計或定位**。新需求叫用 `superpowers:brainstorming`、`superpowers:writing-plans`，定出驗收、設計與測試。臭蟲叫用 `superpowers:systematic-debugging`，重現、定位根因與同類影響。資安修正另讀 [security.md](references/security.md)，涉及權限時併讀 [access-control.md](references/access-control.md)，依安全邊界以防禦性斷言驗證修補。
4. **實作與測試**。執行前先核對 [環境與機密保護](references/environment-preflight.md)。Windows 另依 [Windows 開發與驗收](references/windows.md) 核對 Shell、路徑、編碼與工作樹服務。實作前依同包 [coding-style](../coding-style/SKILL.md) 核對專案規範及有效來源。叫用 `superpowers:test-driven-development`，先驗證新增斷言會因缺功能或原問題失敗，再實作並重跑。可獨立拆分且環境支援時用 `superpowers:subagent-driven-development`，交代候選、範圍及寫入界線，將提交延至必做審查完成。缺 Superpowers 時依上述步驟執行。按需讀 [testing.md](references/testing.md)、[design-patterns.md](references/design-patterns.md)、[dto-conversion.md](references/dto-conversion.md)、[azure-webjob.md](references/azure-webjob.md)。新增或修改頁面、API 端點、查詢條件、DTO 欄位或角色權限時讀 [access-control.md](references/access-control.md)。修改 BDD 時先用 `bdd-skills:bdd-local-test` 整理規格與斷言。
5. **首次提交前審查**。依 [delivery-review](../delivery-review/SKILL.md) 執行風格檢查、固定候選、安排同輪唯讀審查與等效能力，缺項維持待審。涉及部署、migration、repair SQL 或其產生器時，實作起即依 [sql-migration-review](../sql-migration-review/SKILL.md) 準備隔離測試。
6. **驗收**。依 `bdd-skills:bdd-local-test` 固定候選、環境及本輪範圍。臭蟲／資安修正驗受影響情境，依風險擴大。瀏覽器先讀 [bdd-browser-testing.md](references/bdd-browser-testing.md)。資安修正執行適用的套件與機密掃描。缺整合時可用專案既有 Playwright CLI、授權的 API／測試 DB 或人工核對，按情境記錄預期、實際、候選與證據。列出未驗項，依 BDD 技能的閘門處理阻塞。
7. **收尾**。提交與推送依 [Git 推送檢查](references/git-push.md) 逐項核對。交接依 session-handoff，清理工作樹依上方工作樹與發布檢查。用 `superpowers:verification-before-completion` 確認新鮮證據，依 `superpowers:finishing-a-development-branch` 和使用者授權整合。交付前確認最終候選的審查仍有效。要寫 Redmine 時先讀 [redmine-waf.md](references/redmine-waf.md) 及已安裝的工單規範／`redmine:redmine-issue-writing`；只依授權發布註記及附圖。有驗收回寫時，按驗收項逐項交付已驗、未驗及附件，依 `bdd-skills:bdd-issue-reply-audit` 核對已刊登的結果。缺寫入工具時提供可貼上的內容。

跨平台整理 Issue 開單、診斷、評估或驗收回覆草稿時，使用同包 [issue-writing](../issue-writing/SKILL.md)。GitHub Issues、GitLab Issues、Jira 依該技能的平台指引核對目標、欄位及可見範圍。撰寫 Redmine 工單或註記前仍先讀原平台規範及對應骨架。各平台沿用既有寫入與獨立審核流程，缺必要能力只交草稿。

## Windows 環境異常

Claude Code 和 Codex 遇到 Shell、容器路徑、文字編碼、工作樹連結、服務埠或 SDK 診斷異常時，先按[Windows 疑難排解](references/windows-troubleshooting.md)選擇對應症狀。以無敏感資料的測試區分環境和功能問題，修正後重跑原失敗案例。只要求診斷時不變更設定。

## 子代理派工

環境已有 `agent-roster` 產生的同名子代理時，依下表派工。子代理不存在（例如 Codex）時，改派通用代理，臨時指示須交代相同的範圍、唯讀界線與回報格式。

| 步驟 | 子代理 | 交代內容 |
| --- | --- | --- |
| 4. SDD 實作 | `sdd-implementer` | 一個任務一個實作者；附任務全文、工作目錄、可寫入範圍與測試指令，提交延至必做審查完成 |
| 4. SDD 審查 | `sdd-reviewer` | 每個任務先跑 spec 模式，通過後跑 quality 模式；附任務原文與 base..head |
| 5～7. 獨立審核 | `readonly-auditor` | BDD 情境、實測報告與已刊登工單註記的獨立審核，以及缺審查技能時的等效審查；附審核依據、候選版本與範圍，不附作者結論 |
| 7. 上傳截圖前 | `screenshot-verifier` | 附圖片路徑與每張要證明的說明；全部 PASS 才上傳或附入報告 |

專案層級子代理（`<Git 根>/.claude/agents/`）依專案指令的觸發條件派出，與第 5 步的審查平行執行。

## 插件切版

升級 Claude Code 或 Codex 插件時，依 [版本切換與舊快取檢查](references/lifecycle.md) 逐端執行 `node bin/cleanup-check.mjs`，保留舊版直到所有參照及新版功能已確認。

若要將舊版移出快取，先依 [工作樹與發布檢查](references/lifecycle.md) 補上當輪程序快照，確認沒有使用中的標記，再以核准的預覽摘要執行可復原隔離。
