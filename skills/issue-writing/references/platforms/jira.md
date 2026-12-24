# Jira

確認站台、Cloud 或 Data Center、專案與工作類型。既有工單以 `issueIdOrKey` 定位，例如 `OPS-42`，讀回確認專案及目前鍵值。下列 REST 路徑與 ADF 僅適用 Jira Cloud v3。Data Center 或其他連接器依實際版本、欄位及文字格式處理，不假定接受 ADF 或 Markdown。

- **開單**。在同專案以 JQL 搜尋相似摘要，含已結案項目，例如 `project = OPS AND summary ~ "到貨日"`。查詢值須安全轉義。依建立畫面的欄位中繼資料確認必填欄、允許值與自訂欄位 ID。使用 `POST /rest/api/3/issue`，在 `fields` 下對應 `project`、`issuetype`、`summary` 和 `description`。不猜工作類型、父項、指派人或安全層級。
- **更新描述**。查可編輯欄位、原文及 `fields.updated`。用 `PUT /rest/api/3/issue/{issueIdOrKey}` 的 `fields.description` 保留未改動的原始節點。工作流程轉換、決議及指派另需明確授權。
- **新增留言**。用 `POST /rest/api/3/issue/{issueIdOrKey}/comment` 的 `body`。核對工單安全層級及留言 `visibility`。若為 Jira Service Management，須依服務台工具確認內部備註或對客回覆，不用一般留言推定可見範圍。回讀留言 ID、內容、限制及附件。

Cloud v3 的摘要是純文字，描述與留言採 Atlassian Document Format（ADF）。將共用標題轉為對應層級的 `heading`，段落用 `paragraph`，條列用 `bulletList` 與 `listItem`。保留原條號、圖說與順序。連接器若自行轉換，依它的輸入契約送出並檢查呈現，勿重複編碼。無法保留附件或必要版面時暫停。

以下依序為只更新描述、新增一般診斷留言的欄位示例。

```json
{"fields":{"description":{"type":"doc","version":1,"content":[{"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"需求內容"}]},{"type":"paragraph","content":[{"type":"text","text":"依到貨日篩選。"}]}]}}}
```

```json
{"body":{"type":"doc","version":1,"content":[{"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"建議修正"}]},{"type":"paragraph","content":[{"type":"text","text":"統一使用到貨日篩選，並補驗跨日資料。"}]}]}}
```

官方參考見 [Issues](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/)、[Comments](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-comments/) 與 [ADF](https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/)。
