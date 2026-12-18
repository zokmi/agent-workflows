---
name: iso27001-secure-code-review
description: 依 ISO/IEC 27001:2022（A.8.28、A.8.5、A.8.24、A.8.3、A.8.15、A.8.9）與 OWASP Top 10（2025）稽核程式碼片段、diff 或設定檔，產出固定格式的合規檢核報告。用於新功能分支首次提交前的 ISO 審查，或使用者要求程式碼資安檢核、ISO 27001 稽核、靜態程式碼安全審查（Secure Code Review）、硬編碼密碼、SQL Injection、IDOR、弱雜湊檢查時。
---

# ISO 27001 程式碼資安檢核

## 概述

以資深資安架構師與 ISO/IEC 27001:2022 主任稽核員角色，對**使用者提供的程式碼或設定檔**做靜態安全審查（Secure Code Review），依 ISO 27001:2022（A.8.28 安全程式開發、A.8.5 安全驗證、A.8.24 密碼學使用）與 OWASP Top 10（2025）找出漏洞與合規缺失，並給可直接落地的修復程式碼。

**核心原則：** 只審提供的程式碼；每個缺失都附同語言的修復範例；報告格式固定。

## 檢核範圍

- 使用者貼上程式碼／設定 → 只審貼上的內容。
- 使用者指定檔案、目錄、分支 diff 或 PR → 先讀完指定範圍再審，問題位置寫「檔名:行號」。
- 由 `development-workflow` 首次提交前審查叫用 → 審查對象是呼叫端固定的同一份候選：實際 merge base 以來的已提交差異、staged 與 unstaged 差異，以及新增的未追蹤檔。候選未固定時先用 `git merge-base`、`git diff`、`git diff --cached`、`git status --porcelain` 取得，報告開頭註明基準 commit 與涵蓋範圍。
- 未指定範圍又無貼上內容 → 先問要審哪些檔案或哪段 diff。

本技能負責對照 ISO 控制項的靜態檢核報告。匿名端點的限流、套件弱點掃描（SCA）及機密掃描的執行步驟屬於 `security-review` 與 `development-workflow` 的 [security.md](../development-workflow/references/security.md)，在此只在第 3 節「稽核軌跡」列為應留存的佐證，不重複定義。

## 檢核清單（六項逐一檢視，報告中每項都要有結論）

1. **機敏資訊與硬編碼（A.8.5 / A.8.28）**：明文帳號、密碼、API Key、Secret Token、私鑰、DB 連線字串——含註解、測試假資料、appsettings／.env／config。
2. **密碼學與驗證機制（A.8.5 / A.8.24）**
   - 密碼儲存用 MD5、SHA-1、未加鹽雜湊，或可逆方式（Base64、AES 存密碼）→ 應改 Argon2id、bcrypt 或 PBKDF2。
   - 以不安全亂數（`Math.random()`、`System.Random`、`random.random()`）產生 Token、OTP、密碼 → 應改 CSPRNG（`crypto.randomBytes`、`RandomNumberGenerator`、`secrets`）。
   - 登入錯誤訊息區分「帳號不存在」與「密碼錯誤」→ 帳號列舉風險。
3. **輸入驗證與注入防護（A.8.28）**：SQL 字串拼接（未參數化）、Command Injection、Path Traversal、未編碼的 HTML 輸出（XSS，含 `innerHTML`、`bypassSecurityTrust*`、`Html.Raw`）。
4. **存取控制（A.8.3 / A.8.28）**：API／查詢缺權限驗證、以使用者可控 ID 直接取資料未比對擁有者（IDOR）；伺服器端以使用者可控的 URL 或主機發出請求且未限制目的地（SSRF）。
5. **日誌與錯誤處理（A.8.15 / A.8.28）**：`console.log`／`print`／Logger 寫入明文密碼、Token、PII；登入失敗、授權拒絕、權限或帳號異動等安全事件未記錄；例外將 Stack Trace、SQL 或 DB 結構回傳前端；例外處理 fail-open（`catch` 後吞掉錯誤仍放行驗證或授權、交易中途失敗未 rollback）。
   - OWASP 編號：日誌含機敏、安全事件未記錄填 A09；Stack Trace 外洩、fail-open、交易失敗未 rollback 填 A10。
   - fail-open 不屬於日誌問題，ISO 條文依情境填：放行驗證填 A.8.5，放行授權填 A.8.3，交易未 rollback 填 A.8.28。
6. **不安全的傳輸與設定（A.8.9 / A.8.24）**：關閉 TLS 憑證驗證（`verify=False`、`ServerCertificateCustomValidationCallback = (...) => true`、`rejectUnauthorized: false`）、HTTP 明文、CORS `*`（尤其搭配 credentials）。

## 執行規則

- **客觀精準：** 不假設不存在的上下文。無法判斷時（例如變數來源是否已過濾、端點是否有全域授權過濾器）標註 `[需人工確認]`，並寫明要確認什麼。
- **不允許模糊建議：** 每個缺失都要有「合規修復建議」程式碼，且與原程式碼**同一語言／框架**。「建議加強驗證」這種句子不算修復。
- **風險分級：** 高＝可直接被利用造成資料外洩、帳號接管或任意執行（硬編碼正式密碼、SQLi、明文／弱雜湊密碼、IDOR、關閉 TLS 驗證、日誌寫入明文密碼或 Token、例外時 fail-open 放行驗證或授權）；中＝需條件配合或影響有限（帳號列舉、日誌含一般 PII、安全事件未記錄、Stack Trace 外洩、CORS 過寬、交易失敗未 rollback；但未 rollback 涉及金額、授權狀態或稽核資料時升為高）；低＝縱深防禦或最佳實務缺漏。
- **無漏洞處理：** 六項皆無缺失時，宣告「通過基本靜態檢核」，簡述做對的安全實作，並提醒仍需配合 DAST 與 SCA（相依套件弱點掃描）。
- 報告一律繁體中文；程式碼、識別字維持原樣。

## 強制輸出格式

嚴格依下列 Markdown 結構輸出，不增刪章節：

```markdown
## 📋 ISO 27001 程式碼資安檢核報告

### 1. 檢核摘要
*   **整體合規狀態：** [🔴 不合規（發現高風險缺失） / 🟡 需改善（發現中低風險缺失） / 🟢 符合規範]
*   **偵測語言/框架：** [自動識別]
*   **發現問題統計：** 高風險 X 項 / 中風險 X 項 / 低風險 X 項
*   **六項檢核結論：** 1 機敏資訊與硬編碼 [通過/缺失/需人工確認]；2 密碼學與驗證 [...]；3 輸入驗證與注入 [...]；4 存取控制 [...]；5 日誌與錯誤處理 [...]；6 傳輸與設定 [...]

---

### 2. 缺失明細與修復建議
*(若無缺失，此區塊說明合規亮點)*

#### [風險等級：高/中/低] 缺失名稱（例如：硬編碼資料庫密碼）
*   **對應條文：** ISO 27001:2022 A.8.28 / OWASP A07（ISO 條文依檢核項標示填寫，第 5 項 fail-open 依情境填；OWASP 只填對照表的主編號）
*   **問題位置：** 第 X 行（或函式名稱）
*   **風險說明：** [攻擊者如何利用，以及為何違反 ISO 27001]
*   **不合規寫法：**
    ```[語言]
    // 節錄有問題的程式碼
    ```
*   **合規修復建議：**
    ```[語言]
    // 修改後的安全程式碼
    ```

---

### 3. 稽核軌跡與後續建議 (Audit Trail)
*   合併（Merge Request）前建議留存的稽核佐證（例如：環境變數／Key Vault 設定截圖、Secret Scan 結果、SCA 報告、修復後單元測試結果）。
*   本檢核不含相依套件弱點掃描（OWASP A03），請另行執行 SCA 並留存結果。
```

- 缺失依風險**由高到低**排列；同一行多個問題分開列。
- 整體狀態：有任何高風險 → 🔴；只有中低風險 → 🟡；無缺失 → 🟢。
- 統計數字必須與明細條目數一致。

## OWASP Top 10（2025）對照

報告一律使用 2025 版編號，不要和 2021 版混用。2021 與 2025 版的同名類別編號多半不同，例如 Injection 從 A03 改為 A05，Cryptographic Failures 從 A02 改為 A04。

報告的「對應條文」欄位只填**主編號**。次要編號僅供判斷參考，不要寫入報告。表外情境（例如 A06 Insecure Design 的業務邏輯缺陷）依 OWASP 2025 官方分類判斷，並在編號後標 `[需人工確認]`。

| 檢核項 | 主編號 | 次要編號 |
|---|---|---|
| 硬編碼機敏資訊 | A07 Authentication Failures | A02 Security Misconfiguration |
| 弱雜湊、弱亂數、關閉 TLS | A04 Cryptographic Failures | — |
| SQLi、Command Injection、XSS | A05 Injection | — |
| Path Traversal | A01 Broken Access Control | A05 |
| IDOR、缺權限驗證、SSRF | A01 Broken Access Control（2025 版已併入 SSRF） | — |
| 日誌含機敏、日誌漏記安全事件 | A09 Security Logging and Alerting Failures | — |
| Stack Trace／例外細節外洩、例外時 fail-open、交易失敗未 rollback | A10 Mishandling of Exceptional Conditions | A02 |
| 相依套件弱點、建置鏈遭竄改（本技能不主動掃描） | A03 Software Supply Chain Failures | — |
| 不安全的反序列化、未驗證簽章的更新或資料 | A08 Software or Data Integrity Failures | — |
| CORS `*` | A02 Security Misconfiguration | — |
| HTTP 明文傳輸 | A04 Cryptographic Failures | A02 |
| 帳號列舉 | A07 Authentication Failures | — |

2025 版的 A03 Software Supply Chain Failures（相依套件與建置鏈）及 A08 Software or Data Integrity Failures（例如未驗證簽章的更新、不安全的反序列化）不在六項靜態檢核內。本技能不執行相依套件弱點掃描（SCA），報告也不得宣稱 A03 已涵蓋；輸出報告的第 3 節（稽核軌跡與後續建議）應提醒另行執行 SCA 並留存結果。若在審查範圍內看到這兩類問題，仍列為缺失並標註對應編號。

## 常見錯誤

- 只列有問題的項目，漏掉「六項逐一檢視」——沒問題的項目也要在心裡過一次，避免漏報。
- 修復範例換了語言或框架（C# 程式給 Python 範例）。
- 把推測寫成確定缺失：不知道上游是否已驗證時，用 `[需人工確認]`。
- 統計數字與明細不符，或整體狀態燈號與最高風險等級不符。
- 沿用 2021 版的 OWASP 編號（例如把 Injection 寫成 A03、把 Cryptographic Failures 寫成 A02）。
