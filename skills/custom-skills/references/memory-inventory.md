# 增量更新記憶清單

Claude Code 和 Codex 均可使用。先備份清單，在取得讀取授權後以 suggest 的清單和本機絕對根目錄預覽。與 memory-check 不同，此操作會讀取已列專案的 memory 目錄內所有直接子層 Markdown，包含新增檔案。不要指定不在授權範圍內的專案。

```sh
agent-workflows custom-skills memory-update <清單.json> --memory-root <projects絕對路徑>
agent-workflows custom-skills memory-update <清單.json> --memory-root <projects絕對路徑> --apply --expect <預覽的digest>
```

- 預覽只回傳數量、識別碼、摘要及相對輸出位置。核對 added、changed、missing、renamed、reopened 後，獲准才執行第二行。reopened 包含先前缺檔後復現、或已作決策後又變更內容的記憶，可與 changed 重疊。預覽與寫入之間輸入或結果改變須重新確認。
- identity 沿用既有 64 位小寫十六進位識別碼，缺少時以 NFC 正規化再轉小寫的 `project/memory/file` 計算 SHA-256。同專案舊檔消失且新舊內容摘要各自唯一吻合才承接舊身份。內容重複或改名同時改寫時分列缺少和新增。缺檔保留 missing 標記，suggest 略過。缺少舊 sha256 視同內容待核對。
- 只在家目錄的 `.agent-workflows/inventories/` 新建私人清單，output 相對家目錄。保留未變紀錄，異動或復現的紀錄重設為待確認、清空舊技能配對與封存判斷。新版只含前版內容摘要 previous 和 records，原清單保留分支查核等歷史資料，不修改記憶或自動封存。請將新版路徑交給 suggest、memory-check 或 [agent-roster compare](../../agent-roster/references/comparison.md) 的 --memory-index。舊排程不會自動換檔。

### 核准排程改用新版清單

在 Claude Code 或 Codex 都使用排程原先指定的家目錄、清單和記憶根目錄。先備份，依上節產生新版並人工核對。可以補分類，保留 previous、順序、身份、檔名、缺檔標記與檔案摘要。只有核准後才將第二次預覽的 digest 帶入寫入指令。

```sh
agent-workflows custom-skills memory-baseline <原排程清單> --memory-root <projects絕對路徑> --next <核對後的新版>
agent-workflows custom-skills memory-baseline <原排程清單> --memory-root <projects絕對路徑> --next <核對後的新版> --expect <本次digest> --apply
agent-workflows custom-skills memory-check <原排程清單> --memory-root <projects絕對路徑> --days 7
```

切換前會重讀原清單所列專案的記憶，範圍與 memory-update 相同。來源或結果已改變時重新產生並預覽。新基準以摘要保存於家目錄的 `.agent-workflows/baselines/`。保留原檔、歷史版本與舊報告。核准輸出的 output 相對家目錄，可用於 suggest、case-check 與 agent-roster compare。

相同家目錄、原清單路徑與根目錄的 memory-check 和 memory-update 會採用 active 所指的核准摘要，新基準首次檢查立即到期。下次增量仍指定原排程清單。其他根目錄與未提供根目錄的檢查不受影響。

核准資料損壞、快照仍在卻缺少 active.json，或原檔不符時會停止。先暫停該排程，核對並還原該範圍的備份。首次寫入中斷且確定從未成功核准時，保存該範圍目錄後移至備份位置，再重新預覽及核准。不可依檔案日期自動挑選快照。

不會修改作業系統排程。原排程必須執行支援此功能的 CLI，若固定舊插件路徑需另行更新。已執行的 --watch 程序也要使用支援此功能的版本，會在下次檢查重新讀取基準。

## 定期記憶健檢

使用 suggest 的本機 JSON 清單。預設唯讀，僅分析清單。提供 --memory-root 時，限定在明確授權的本機根目錄，逐筆核對 <專案代碼>/memory/<檔名> 的 SHA-256。每筆可增加 sha256 欄位。清單中沒有列出的專案不掃描，已列專案內的新增 Markdown 只計數。原始記憶、過期資料與私人技能都不會被修改或傳送。

```sh
agent-workflows custom-skills memory-check <清單.json>
agent-workflows custom-skills memory-check <清單.json> --memory-root <projects絕對路徑> --days 7
agent-workflows custom-skills memory-check <清單.json> --memory-root <projects絕對路徑> --days 7 --apply
agent-workflows custom-skills memory-check <清單.json> --memory-root <projects絕對路徑> --days 7 --apply --watch
```

- 預設每 7 個 UTC 日，可指定 1 至 365 天。首次立即到期。--apply 僅到期時在 ~/.agent-workflows/checkups/ 下建立去識別 JSON 報告。兩端以相同清單及根目錄路徑共用到期紀錄，report 為相對路徑，next 是下次到期時間。未到期時不重寫。上次報告損壞時會停止，核對並移出不完整的檔案後重新執行。
- --watch 需搭配 --apply，在前景持續等待，Ctrl+C 結束。也可將單次 --apply 命令交給已有排程器每日執行，使用可信任的 Node 與管理器絕對路徑。不要重複啟動監看。此工具不安裝系統服務。插件升級後重新核對命令路徑。
- drift 的 changed、missing、unverified 是清單序號，added 是新增檔案數。清單內若有 missing 標記，持續缺檔不重複計入，復現的序號列在 reopened。未提供根目錄時 drift 為 null。suggestions 沿用清單後設資料，請先處理異動並人工更新清單，再判斷是否轉為技能。健檢不自動封存、刪除或上傳。
