# BDD／瀏覽器

先以 BDD 技能產生本輪範圍及環境證據。worktree 若用 `127.0.0.N`，採獨立 Chromium profile／CDP 埠，使用 `--host-resolver-rules=MAP localhost 127.0.0.N`。啟動及登入前核對 listener、應用版本及資料庫；共用瀏覽器的 `localhost` 可能屬於另一個 repo。需互動登入時把對應瀏覽器交給使用者，長輪次留意 token 到期。

工作檔保存在 worktree 的忽略目錄，如 `.bdd/<單號>-<主題>/r<輪次>-work/`。優先使用實際安裝的 BDD 工具；缺命令時留存本輪局部腳本。Token 留在核准的憑證機制；TLS 驗證維持啟用。

實測前依 [環境核對](environment-preflight.md) 確認目標、授權及工具回顯風險。
