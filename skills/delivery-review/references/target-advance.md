# 目標分支同樹直線前進

依[沿用流程](reuse.md)保留所有審查、報告、資格和授權。只在能證明 CI、版本、建置、部署與審查政策不受提交歷程影響時選用。若以 SHA、提交數或標籤決定產物，或不確定實際整合方式，重審。不可略過機密保護、SQL 資料保留或隔離實測。

## 明確選用

在 `--capture`、首次 `--baseline` 搭配 `--record`、每次 `--check-equivalence` 與 `--reuse` 都加上以下兩個參數。放在 `--record` 之前。原有參數與完整旗標照舊。v1、v2 不得回填。

```text
--allow-target-advance --target-evidence <該目標的受控清單絕對路徑>
```

每個目標提交都要重新評估。清單與評估報告各自存為工作樹外的可信 JSON 物件，禁止含機密。兩者共用下列欄位。

| 欄位 | 要求 |
| --- | --- |
| target、ref | 完整 commit ID 與完整分支名，例如 refs/remotes/origin/develop |
| historyImpact | 僅接受 independent |
| policyDigest | 與 --proof-files 的政策摘要一致 |
| integrationStrategyDigest、buildInputsDigest、deploymentInputsDigest | 分別記錄整合策略、建置及部署輸入摘要 |

四個摘要均為 64 位小寫 SHA-256，前後必須相同。報告另填 assessor、assessedAt（ISO 時間）、basis，說明評估者、時間與排除歷程影響的依據。清單另填 assessmentReport（報告絕對路徑）與 assessmentReportDigest（報告原始位元組的 SHA-256）。同一目標保留原報告。工具核對綁定與一致性，仍須人工核實來源、內容、有效期限與遠端新鮮度。

## 接受條件

- 同一分支名及 ref，自原始目標累計至多 64 筆，須經過上次核准目標。每筆只有一個父提交且樹完全相同。中途改動再還原、合併、回退、缺物件或淺層倉庫均拒絕。
- 唯一 merge base 不變。使用支援 check-attr --source 與 merge-tree --write-tree --merge-base 的 Git，在隔離物件庫以固定 ort 策略整合目標與完整交付樹。Git 版本、策略及結果必須一致。核對三方所有路徑在隔離與實際環境的合併屬性。衝突、-merge、merge=binary、core.attributesFile、diff.renames、diff.renameLimit、pull.twohead、branch.*.mergeOptions、自訂驅動、子模組或不支援的環境都停止。
- 目標前進時來源 HEAD、索引及交付內容須維持上次核准狀態。暫存或完整提交要分開核對。每次先預覽，確認 eligible 及報告仍適用，取得授權才正式沿用。任何證據不明或變更即停止，重新審查。
- `--verify` 與 Hook 只核對已保存的精確候選，不加上述參數，也不自動沿用。
