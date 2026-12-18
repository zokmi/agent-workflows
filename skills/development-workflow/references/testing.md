# 測試規則細節（跨專案）

## 後端（邏輯驗證：規則判定、資格檢查、狀態轉換、資料一致性驗證、計價／額度計算等）

- 必須補上單元測試，不接受只做手動驗證或只靠端對端／整合測試帶過。
- 單元測試是該後端工作項的**完成條件**，不是獨立的可選任務；沒有測試不算做完。
- 測試對象放在業務邏輯層（如 ASP.NET Core 專案的 `App.BLL`／Service 層），控制器維持 thin 不需另測。
- 驗證邏輯優先抽成可獨立測試的純函式（static helper 或注入的驗證器），不與 `DbContext`／外部相依綁死。
- 測試須涵蓋分支與邊界情境，而非只測 happy path。

## 前端 Angular（有邏輯的程式碼：元件狀態流轉、表單／輸入驗證、Service 商業邏輯、pipe／guard／interceptor、資料轉換與計算）

- 必須補上單元測試（Karma + Jasmine，`*.spec.ts`），不接受只用瀏覽器手動點過帶過。
- 單元測試是該前端工作項的**完成條件**，不是獨立的可選任務；沒有測試不算做完。
- 測試對象以 Service 與元件的邏輯方法為主；純樣式、純模板綁定、只做 API 轉呼叫的薄包裝可不強制。
- HTTP 相依以 `HttpClientTestingModule`／`HttpTestingController` 或 mock service 隔離，不打真實 API。
- 自動產生的 API client（如 `src/services/api/`）不需另外撰寫測試。
- 測試須涵蓋分支與邊界情境（錯誤回應、空值、權限關閉等），而非只測 happy path。
- 執行方式：於各前端專案目錄下 `npm test`；單一檔案用 `npm test -- --include='**/my.component.spec.ts'`。

實測前依 [環境核對](environment-preflight.md) 確認目標、授權及工具回顯風險。
