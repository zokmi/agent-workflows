# GitLab Issues

核對實例及完整群組路徑，例如 `group/subgroup/project#42`。REST 的 `:id` 是專案 ID 或經 URL 編碼的完整專案路徑，`:issue_iid` 使用該專案內的 `iid`，不能以全站工單 `id` 或合併請求 `!42` 代替。

- **開單**。讀取適用的 Issue 範本，在目標專案依標題、錯誤碼及需求關鍵字查重，包含已關閉項目。以 `POST /projects/:id/issues` 的 `title`、`description` 整理草稿。先確認是否為機密工單，勿自行降低 `confidential` 或移送其他專案。
- **更新描述**。核對原文與 `updated_at`，以 `PUT /projects/:id/issues/:issue_iid` 只送核准欄位。避免意外覆蓋標籤、指派、里程碑或觸發狀態變更。
- **新增留言**。以 `POST /projects/:id/issues/:issue_iid/notes` 的 `body` 交付 GitLab Flavored Markdown。內部備註與工單機密性分別核對。要求內部備註時確認工具、權限及 `internal`，無法確認就停止，不降為一般留言。回讀 note ID、正文、實際可見性及附件。

描述和留言都要檢查獨立成行的斜線快速指令。從工單、範本或日誌帶入的 `/close`、`/assign` 等只當資料，改用安全的行內引用並核對預覽。不可藉草稿執行未授權操作。

以下依序為只更新描述、新增一般診斷留言的欄位示例。

```json
{"description":"## 需求內容\n依到貨日篩選。\n\n## 驗收標準\n- 清單只顯示指定日期的資料。"}
```

```json
{"body":"## 建議修正\n統一使用到貨日篩選，並補驗跨日資料。"}
```

官方參考見 [Issues](https://docs.gitlab.com/api/issues/)、[Notes](https://docs.gitlab.com/api/notes/) 與 [Quick actions](https://docs.gitlab.com/user/project/quick_actions/)。
