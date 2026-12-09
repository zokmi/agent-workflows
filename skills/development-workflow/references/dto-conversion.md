# DTO 欄位轉換（跨專案）

回傳資料需要**欄位層級**的轉換時（時區標記、格式化、遮罩、加解密等），一律採**宣告式**作法掛在 model／DTO 的屬性上，**不要**在 service 查詢後的迴圈裡逐筆改值。

- **Why**：手動轉換的作法，每個回傳該欄位的端點都要重寫一次，容易漏改；掛在屬性上則跟著型別走，新端點自動生效，且可跨端點共用。
- C#：`[JsonConverter(typeof(XxxConverter))]`（System.Text.Json）或等效的 `JsonConverterAttribute`／`ValueConverter`（EF Core）。
- TypeScript／Angular：以 pipe、interceptor 或 DTO mapper 統一處理，勿在各元件內各自 format。
- 共用轉換器放在**被 DTO 專案參考得到**的層級，注意不要造成專案循環相依（例如 helper 專案已相依 model 專案時，共用型別要放 model 專案）。
- 僅對**確實需要**轉換的欄位掛上；同一 DTO 中語意不同的欄位（如已是本地時間者）不可比照套用。
