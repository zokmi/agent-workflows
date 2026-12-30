# 查明精確驗證為何失敗

在目標倉庫以原有目標及完整風險旗標執行。若有既定指紋，一併指定 `--expect`。

```sh
agent-workflows delivery-review origin/develop --verify --explain
```

`--explain` 只能搭配 `--verify`，輸出限 status、verified、commitReady、pushReady、reasons、next。舊紀錄沒有就緒資訊時顯示 null。已核實但 HEAD 尚未包含交付樹時，提交可能就緒而推送仍未就緒。部分暫存不通過。退出碼 0 表示精確驗證成功，1 表示拒絕，2 表示參數或執行錯誤。所有非零結果均停止交付。參數無效時可能只有固定的錯誤訊息。

| 原因 | 處理 |
|---|---|
| evidence-missing、invalid-evidence | 補審或核實原始證據。損壞的紀錄不得當成沒有紀錄 |
| evidence-expired | 重新核對本輪資格、授權、原始報告和有效期，不能證明即重審 |
| review-scope-changed | 重查目標名稱、分支、工作樹、旗標及所有必審項目 |
| fingerprint-mismatch | 重查預期指紋與目前候選，不直接改寫紀錄 |
| target-changed、merge-base-changed | 停止。僅符合原有 [3A 條件](target-advance.md)的目標前進可另行預覽，祖先改變須重審 |
| delivery-tree-mismatch、raw-content-mismatch、parent-mismatch | 交付內容、位元組或提交歷程不一致，重審 |
| index-tree-mismatch | 核對暫存範圍，勿將無關變更加入提交 |
| git-unavailable、verification-timeout、verification-failed | 查明環境、執行時間或證據問題，排除後重新驗證 |

只回報能確定的原因。next 是處理建議，不授權寫入。驗證不寫證據、不自動沿用，也不以診斷差異判定等價。必要時依[沿用指引](reuse.md)分開執行預覽、明確核准和重新驗證。提交與推送仍須各自取得授權，核實實際目的地和範圍。

從子目錄執行時，候選仍涵蓋整個工作樹，會話與能力清單的相對路徑以工作樹根目錄為準。一次操作只共用 Git 目錄資訊，驗證時重新核對分支、HEAD、目標和共同祖先。同範圍的新版證據以交付樹再驗內容，舊版若有未提交的變更仍重算指紋。寫入與沿用前會在鎖內重新取得候選，跨操作不沿用快照。
