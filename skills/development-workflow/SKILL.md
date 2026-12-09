---
name: development-workflow
description: 開發新需求、修正臭蟲或資安問題時使用，從工單與業務規則追溯到實作、測試、首次提交前審查、BDD 驗收與交付。
---

# 開發工作流

在查需求、實作、測試或審查的過程中，若發現可跨專案重用且有證據的規範缺口，當下叫用 `propose-workflow-rule` 向使用者提案。可依技能名稱叫用，或讀取同一安裝來源的 [規範提案技能](../propose-workflow-rule/SKILL.md)。等使用者確認具體條文與送 PR 的範圍期間，繼續原本已授權的開發工作。

1. **查需求**。先讀專案指令及 README。指定 Redmine 單號時，以 Redmine MCP 讀完整概述、驗收條件、相關單及有關附件／筆記。MCP 連線故障用 `redmine:redmine-doctor`；缺整合時用已授權的唯讀網頁、API 或使用者提供的匯出；保留版本與缺件。業務規則先查 business-graph，再以專案 BDD、規格與實際程式交叉核對。缺圖譜時使用可讀規格與測試，遇衝突標明依據並釐清。
2. **查程式**。有索引時依 [codegraph.md](references/codegraph.md) 追符號與呼叫路徑。缺工具時以 `rg`、語言伺服器、Git 與實際檔案追入口、合約和影響範圍。要隔離工作時依 [worktree.md](references/worktree.md) 與 `superpowers:using-git-worktrees` 的適用部分。
3. **設計或定位**。新需求叫用 `superpowers:brainstorming`、`superpowers:writing-plans`，定出驗收、設計與測試。臭蟲叫用 `superpowers:systematic-debugging`，重現、定位根因與同類影響。資安修正另讀 [security.md](references/security.md)，依安全邊界以防禦性斷言驗證修補。
4. **實作與測試**。實作前叫用 `coding-style` 並載入適用規範，核對專案 `docs/coding-style.md` 和有效來源。可就近讀取同一安裝來源的 [程式碼風格技能](../coding-style/SKILL.md)。叫用 `superpowers:test-driven-development`，先驗證新增斷言會因缺功能或原問題失敗，再實作並重跑。可獨立拆分且環境支援時用 `superpowers:subagent-driven-development`，交代候選、範圍及寫入界線，將提交延至必做審查完成。缺 Superpowers 時依上述步驟執行。按需讀 [testing.md](references/testing.md)、[design-patterns.md](references/design-patterns.md)、[dto-conversion.md](references/dto-conversion.md)、[azure-webjob.md](references/azure-webjob.md)。修改 BDD 時先用 `bdd-skills:bdd-local-test` 整理規格與斷言。
5. **首次提交前審查**。實作與測試完畢後先執行 `coding-style check` 並處理錯誤。涉及專案風格設定時，以 `coding-style sync --check` 核對產物。取得實際 merge base、已提交差異、staged／unstaged 差異及新增未追蹤檔，固定候選並平行啟動適用審查。一般開發跑 `code-review`；資安、hotfix 或新功能分支加 `security-review`；新功能分支再加 `iso27001-secure-code-review`；BDD 標準適用時另跑 `bdd-skills:bdd-scenario-audit`（獨立唯讀）。純數字或數字後接連字號／底線的分支也按新功能分支處理。缺並行能力時同一候選依序審。處理所有發現後，重跑受影響審查。依下方替代方式回報缺項。
6. **驗收**。依 `bdd-skills:bdd-local-test` 固定候選、環境及本輪範圍。臭蟲／資安修正驗受影響情境，依風險擴大。瀏覽器先讀 [bdd-browser-testing.md](references/bdd-browser-testing.md)。資安修正執行適用的套件與機密掃描。缺整合時可用專案既有 Playwright CLI、授權的 API／測試 DB 或人工核對，按情境記錄預期、實際、候選與證據。列出未驗項，依 BDD 技能的閘門處理阻塞。
7. **收尾**。用 `superpowers:verification-before-completion` 確認新鮮證據，依 `superpowers:finishing-a-development-branch` 和使用者授權整合。交付前確認最終候選的審查仍有效。要寫 Redmine 時先讀 [redmine-waf.md](references/redmine-waf.md) 及已安裝的工單規範／`redmine:redmine-issue-writing`；只依授權發布註記及附圖。有驗收回寫時，按驗收項逐項交付已驗、未驗及附件，依 `bdd-skills:bdd-issue-reply-audit` 核對已刊登的結果。缺寫入工具時提供可貼上的內容。

## 審查能力的替代

使用原技能或已授權的等效唯讀流程。一般程式審查可用獨立 reviewer 核對差異、呼叫者、契約、風險與測試，附檔案行號和發現處置。資安審查覆蓋 [security.md](references/security.md) 的適用項目；ISO 27001 審查須具控制項對照與逐項證據；BDD 審核須由未參與撰寫的 reviewer 依插件規則核對需求、標籤、斷言、覆蓋與 lint。掃描、測試及工具呼叫紀錄各自提供部分證據。缺乏等效能力或獨立審核者時，列出每個缺項、原因與候選，保留待審狀態。
