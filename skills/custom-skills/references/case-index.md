# 私人技能案例索引健檢

先以 memory-update 取得最新清單，對新記憶人工補上 topic。兩端皆可唯讀核對每個私人技能的本機索引。前版使用上次整理索引時的清單。

```sh
agent-workflows custom-skills case-check <現行清單.json> --baseline <前版.json> --topic bdd --catalog <references/catalog.md>
```

每行使用 `- 專案代碼　檔名.md`。精確專案優先，舊索引使用別名時只匹配該主題唯一同名檔案。以 identity 比對前後版本，更新時清空的主題可由前版承接。unindexed、changed、archivedChanged、unverified、unclassified 是現行清單序號，依序核對漏列、異動、封存後異動、缺摘要及待分類項目。staleLines、duplicateLines、ambiguousLines 是索引行號，分別代表未匹配或缺檔、重複及無法唯一判定。僅讀三份輸入，不依索引開檔，不修改或自動同步私人技能。

## 案例索引修正預覽

兩端都可執行下列唯讀指令。保留前後清單的 identity，先確認來源摘要及適用主題。

```sh
agent-workflows custom-skills case-preview current.json --baseline previous.json --topic branch --catalog references/catalog.md
```

edits 中的 record 是新版清單序號，line 是索引行號，均從 1 起算。add 表示漏列，rename 依舊專案與檔名及穩定身分定位改名項，review 表示核對內容變動，review-stale 和 review-duplicate 提示失效與重複行，resolve 提示同名歧義。改名同時異動時另查 changed。先人工確認歧義及封存狀態，再依授權編輯私人來源、執行 case-check 並依同步流程更新兩端。預覽不寫檔、不傳輸，也不接受 --apply。
