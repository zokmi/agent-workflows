# 插件版本健檢

兩端均可在 compare 加 `--versions <可信任的 JSON 檔>`，並傳入 `--codex-plugins` 的 CLI 安裝快照。以完整插件 ID 為鍵。released 填已核實的正式版，claude、codex 只填各自本次會話實際載入的版本，無法確認就省略。不可把快取或設定當成會話證據。

```json
{"agent-workflows@zokmi-workflows":{"released":"v0.2.18","codex":"0.2.18"}}
```

逐端核對 health 的 installed、state、loaded 和 issues。version 表示安裝與發布不符，disabled 表示停用，cache 表示 Codex 安裝與快取不符，restart 表示會話與安裝或啟用狀態不符。unknown、unlisted、installation-unknown、version-unknown、session-unknown 均須補證據。多來源插件分開查，重新開啟會話後再核對。

## 插件升級健檢

在新版執行 `node "<技能絕對路徑>/bin/agent-roster.mjs" compare --codex-plugins <本機清單檔>`，使用最新的 `codex plugin list --json` 輸出。兩個欄位皆唯讀。

- `workflowConfig` 以執行副本內的規範檢查兩端全域指令。依 `action` 決定無需處理、預覽同步（preview-sync）或人工查明（inspect）。同步程序見 [workflow-config](../../workflow-config/SKILL.md)。
- `pluginReviews` 依啟用的同名插件列出來源、版本差異、單端技能與共用技能差異。先確認安裝證據（verify-installation）、多重來源（resolve-sources）或不同市場（verify-source）。只有版本不同時建議 align-version。只有文件改變時 review-docs。權限、腳本、測試或技能範圍不同時 review-and-test，在兩端分別重測。none 僅表示可見技能資源未發現差異，未驗證插件根目錄或實際執行行為。
- `report` 以 policyDrift、pluginReview 短碼列出待處理項目。舊格式缺少檢查欄位時需重建同範圍基準。
