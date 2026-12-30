# 私人技能備份與還原

每次處理一個完整範圍，省略 --project 只涵蓋使用者技能。各專案須分別備份，還原專案時明確指定新裝置的專案根。不能用 --agent 分割。檔案為本機 JSON 絕對路徑，請選既有的私人備份目錄。內容為明文，含已核准的文件與腳本 和歷史版本，最多 32 MiB。請置於受保護的儲存位置，勿提交至 Git、上傳或貼進對話。

```sh
agent-workflows custom-skills backup <新檔絕對路徑.json>
agent-workflows custom-skills backup <新檔絕對路徑.json> --expect <預覽的digest> --apply
agent-workflows custom-skills restore <備份絕對路徑.json>
agent-workflows custom-skills restore <備份絕對路徑.json> --expect <備份時保存的digest> --apply
agent-workflows custom-skills doctor
```

1. 先用 doctor 核對來源、歷史與兩端。來源及受管副本須符合登記版本。保留各端原本的停用、啟用及回復狀態。備份不包含記憶原文庫、設定檔、外部連結目標或 Git 倉庫。來源內文可能自行提及私人資訊，請先審閱。
2. 獨立保存備份的 SHA-256。還原前核對來源可信度、雜湊、目標範圍及啟用清單。不可只靠陌生備份自己提供的雜湊。兩端可用清單參數同 enable。預覽及寫入使用相同參數。還原會建立原先已啟用的副本，開新會話前先檢查內容。
3. 還原至新範圍，來源重建於 ~/.agent-workflows/restored/ 下，實際位置由 list 查詢。只共用內容相符的歷史快照，遇同名登記、來源或目標即停止。Git 提交紀錄保留，後續 Git 同步仍需在可信本機工作樹核對提交。檔案內引用的外部記憶索引和裝置路徑須另行核對。
4. 寫入失敗會嘗試撤回本批副本。程序中斷時保留 .custom- 暫存及鎖檔，先核對設定與檔案，不要直接重跑或刪除。
