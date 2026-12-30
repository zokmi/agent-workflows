# 支援格式

只接受 UTF-8 的 SKILL.md 和選用的 references/*.md、scripts/*.mjs（各限單層）。總計最多 64 檔、2 MiB，每檔最多 512 KiB。不接受其他腳本格式、連結檔、硬連結或額外控制欄位。名稱為小寫英數與單一連字號，最多 64 字元。依序填寫 name 及單行 description，正文須有內容。管理器只以文字保存腳本，不會匯入或執行，也不驗證語法。腳本會隨技能一起備份、還原及同步到已啟用端，執行前須另行審閱來源、相依項目與副作用。舊版管理器無法讀取含腳本的技能，跨裝置同步前請先更新。可用技能內檔案連結與 HTTPS 連結。範例：

```markdown
---
name: my-notes
description: 核對本機專案文件的注意事項。
---

# 文件核對

讀取目前專案的規範，列出需要確認的差異。
```

## 生命週期建議

兩端使用 `agent-workflows custom-skills lifecycle` 檢查所有來源、歷史及啟用副本。可加 `--policy <本機 JSON>`。用 list 取得清單序號（自 1 起）及核准的 digest，逐筆核對名稱、範圍和版本，依維護者決定的 UTC 到期日填寫。摘要僅示意。

```json
[{"index":1,"digest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","expires":"2027-12-31","archived":false}]
```

- 缺政策、版本不符或 doctor 有問題時建議 review。有效期剩 30 天內提醒複查，到期當天視為過期。未指定日期不依檔案時間推測。
- 到期且仍啟用建議 disable。已停用則建議 archive，先備份並驗證歷史後才標記 archived。已封存仍啟用也應先停用。已封存、停用且有效期超過 30 天時，restore 代表可評估恢復使用，先確認需要、來源與版本，再依授權 enable 或從備份還原。其餘情況維持或複核。
- 僅提供建議，不寫入政策、不接受 --apply。政策留在私人目錄，兩端共用。過期不會自動移除技能。
