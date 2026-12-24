# GitHub Issues

用主機及 `owner/repo#編號` 定位。查詢結果若帶 `pull_request`，停止 Issue 流程並確認 PR 需求。跨儲存庫引用須核對可見範圍，避免在公開工單揭露私人專案內容。

- **開單**。先讀儲存庫貢獻規範與適用的 Issue Template 或 Issue Form。以 `repo:owner/repo is:issue` 加功能名稱或錯誤碼查重，核對已關閉與進行中的候選。將共用章節映射至表單題目，保留必填順序。REST 建單使用 `POST /repos/{owner}/{repo}/issues` 的 `title`、`body`。若專案要求指定表單，不能以一般 API 建單避開。
- **更新描述**。讀取原文與 `updated_at`，以 `PATCH /repos/{owner}/{repo}/issues/{issue_number}` 更新核准欄位。只改標題時只送 `title`。標籤、里程碑、指派與狀態須另核對權限及實際結果。
- **新增留言**。使用 `POST /repos/{owner}/{repo}/issues/{issue_number}/comments`，正文為 GitHub Flavored Markdown。與更新描述同名的 `body` 由操作區分。編輯既有留言另核對留言 ID、作者及授權。核對圖片連結與提及對象，回讀新增留言的 ID、網址及呈現。

以下依序為只更新描述、新增診斷留言的欄位示例。

```json
{"body":"## 需求內容\n依到貨日篩選。\n\n## 驗收標準\n- 清單只顯示指定日期的資料。"}
```

```json
{"body":"## 建議修正\n統一使用到貨日篩選，並補驗跨日資料。"}
```

官方參考見 [Issues](https://docs.github.com/en/rest/issues/issues) 與 [Issue comments](https://docs.github.com/en/rest/issues/comments)。
