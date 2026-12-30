---
name: development-workflow
description: 開發新需求、修正臭蟲、資安問題或管理工作樹、檢查發布進度或排查 Windows 開發環境異常時使用，從工單與業務規則追溯到實作、測試、首次提交前審查、BDD 驗收與交付。
---

# 開發工作流

管理工作樹、發布、插件切版或排查 CI 容量時，從可信任的安裝目錄依[生命週期指引](references/lifecycle.md)核對倉庫、分支及授權。切版逐端執行 `agent-workflows cleanup-check`，確認參照與功能前保留舊版。隔離前核實本輪程序快照、無使用中標記及核准的預覽摘要。

發現有證據且可重用的規範缺口時，依 [propose-workflow-rule](../propose-workflow-rule/SKILL.md) 提案。等待具體條文及 PR 範圍確認期間，繼續已授權的工作。

## 先判定風險

取最高適用等級。無法判定採較高一級，影響擴大就升級補齊步驟。所有等級都走共用流程，必審項目依專案、分支及變更內容決定。

| 等級 | 觸發條件 | 必要步驟 | 可省略步驟 |
| --- | --- | --- | --- |
| 高風險 | 資安修正、身分驗證、機密處理、權限、金流、個資、SQL、跨 API 契約 | 一般流程加風險分析、安全邊界、相容性、失敗與復原驗證及適用專項審查 | 無關的專項指引、重複規劃 |
| 一般 | 業務邏輯修正、功能新增、資料處理 | 追查規則與影響、簡要設計、測試先行、回歸與驗收 | 獨立設計文件、額外規劃技能與派工 |
| 小型 | 純文案、樣式、範圍明確且不涉及業務規則的單點修正 | 核對需求、定位影響、最小修改及針對性驗證 | 完整計畫、無關回歸、純展示且無邏輯時的單元測試 |

**測試先行**。有邏輯的變更一律先寫最小測試，執行並確認因缺功能或原問題失敗，再實作最小修正，重跑該測試與相關回歸。保留失敗與通過證據，重構後再驗。首次即通過須查明覆蓋缺口，環境、編譯或資料準備錯誤不算預期失敗。無法執行時先排除阻塞，未見預期失敗不得實作。後端業務邏輯及 Angular 邏輯須補分支、失敗與邊界單元測試。純重構僅限不改邏輯與行為，前後均須通過相同測試。進階策略才讀 `superpowers:test-driven-development`。

## 共用流程

1. **查需求**。接手前次工作時先用 [session-handoff](../session-handoff/SKILL.md) 的 resume 核對現況。先讀專案指令及 README。指定 Redmine 單號時，以 Redmine MCP 讀完整概述、驗收條件、相關單及有關附件／筆記。MCP 連線故障用 `redmine:redmine-doctor`；缺整合時用已授權的唯讀網頁、API 或使用者提供的匯出；保留版本與缺件。業務規則先查 business-graph，再以專案 BDD、規格與實際程式交叉核對。缺圖譜時使用可讀規格與測試，遇衝突標明依據並釐清。
2. **查程式**。建立工作樹及整合前依 [分支來源與整合檢查](references/git-integration.md) 選定起點，隔離其他任務。有索引時依 [CodeGraph 與 Graphify](references/codegraph.md) 追符號與呼叫路徑。缺工具時以 `rg`、語言伺服器、Git 與實際檔案追入口、合約和影響範圍。要隔離工作時依 [worktree.md](references/worktree.md) 與 `superpowers:using-git-worktrees` 的適用部分。
3. **設計或定位**。定出驗收與測試，需求不明或方案需取捨時用 `superpowers:brainstorming`，多階段依賴用 `superpowers:writing-plans`。臭蟲先重現、定位根因與同類影響，複雜時用 `superpowers:systematic-debugging`。資安修正讀 [security.md](references/security.md)，以防禦性斷言驗證安全邊界。涉及權限或物件歸屬時併讀 [access-control.md](references/access-control.md)。
4. **實作與測試**。執行前先核對 [環境與機密保護](references/environment-preflight.md)。Windows 另依 [Windows 開發與驗收](references/windows.md) 核對 Shell、路徑、編碼與工作樹服務。實作前依同包 [coding-style](../coding-style/SKILL.md) 核對專案規範及有效來源。依上方測試先行。僅在獲授權、可獨立拆分且環境支援時使用 `superpowers:subagent-driven-development`。按需讀 [testing.md](references/testing.md)、[design-patterns.md](references/design-patterns.md)、[dto-conversion.md](references/dto-conversion.md)、[azure-webjob.md](references/azure-webjob.md)。新增或修改頁面、API 端點、查詢條件、DTO 欄位或角色權限時讀 [access-control.md](references/access-control.md)。修改 BDD 時先用 `bdd-skills:bdd-local-test` 整理規格與斷言。
5. **首次提交前審查**。依 [delivery-review](../delivery-review/SKILL.md) 執行風格檢查、固定候選、安排同輪唯讀審查與等效能力，缺項維持待審，暫緩首次提交及完成宣告。涉及部署、migration、repair SQL 或其產生器時，實作起即依 [sql-migration-review](../sql-migration-review/SKILL.md) 準備隔離測試。
6. **驗收**。依 `bdd-skills:bdd-local-test` 固定候選、環境及本輪範圍。臭蟲／資安修正驗受影響情境，依風險擴大。瀏覽器先讀 [bdd-browser-testing.md](references/bdd-browser-testing.md)。資安修正執行適用的套件與機密掃描。缺整合時可用專案既有 Playwright CLI、授權的 API／測試 DB 或人工核對，按情境記錄預期、實際、候選與證據。列出未驗項，依 BDD 技能的閘門處理阻塞。
7. **收尾**。提交與推送依 [Git 推送檢查](references/git-push.md) 逐項核對。交接及清理依前述指引。以本輪執行結果核對每項交付聲明，必要時讀 `superpowers:verification-before-completion`。分支整合時依 `superpowers:finishing-a-development-branch` 與使用者授權執行。交付前確認最終候選的審查仍有效。撰寫 Redmine 工單或註記前先讀 [redmine-waf.md](references/redmine-waf.md) 及已安裝的 `redmine:redmine-issue-writing` 與同包範本；只依授權發布註記及附圖。有驗收回寫時，按驗收項逐項交付已驗、未驗及附件，依 `bdd-skills:bdd-issue-reply-audit` 核對已刊登的結果。缺寫入工具時提供可貼上的內容。

跨平台整理 Issue 開單、診斷、評估或驗收回覆草稿時，使用同包 [issue-writing](../issue-writing/SKILL.md)。核對平台目標、欄位、可見範圍及適用範本。各平台沿用既有寫入與獨立審核流程，缺必要能力只交草稿。

有派工授權時，依[子代理派工](references/delegation.md)核對實作、審核與截圖驗證的範圍及資格。專案要求的平行審查照常執行。

## Windows 環境異常

依 [Windows 疑難排解](references/windows-troubleshooting.md)選擇對應症狀。以無敏感資料的測試區分環境和功能問題，修正後重跑原失敗案例。只要求診斷時不變更設定。
