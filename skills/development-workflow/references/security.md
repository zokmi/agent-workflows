# 防禦性資安檢查

- 權限與資料隔離核對角色、組織／會員等擁有者條件。匿名端點必須依 IP 分區限流，並依風險設定額度。ASP.NET Core 可集中配置 `AddRateLimiter` 並在端點套用適用政策。核對受信任反向代理的來源 IP。逐端點檢查方法見 [access-control.md](access-control.md)。
- 權杖限定演算法、issuer、audience、效期與用途。伺服器驗證格式、長度、白名單與上傳大小，SQL 採參數化。
- 回應省略堆疊、內部路徑和帳號存在訊息。日誌及測試資料去除密碼、金鑰、連線資訊與金流機密；憑證及驗證碼用密碼學亂數。例外應留可追查且經清理的記錄。
- 資安修正先定位根因及同類實作，使用防禦性斷言驗證安全契約。逐項註明檢查證據或不適用原因。
- 推送前後端檢查直接及遞移套件（依 SDK 使用 `dotnet list package --vulnerable --include-transitive`），前端在各 portal 執行 `npm audit --omit=dev`。機密掃描覆蓋基準到交付候選、未提交與新檔，使用經授權的 scanner 或逐檔檢閱，紀錄覆蓋限制。評估相容性後更新，另列延後修正和原因。需交付第三方套件或授權清單時叫用 `generating-third-party-package-report`。

實測前依 [環境核對](environment-preflight.md) 確認目標、授權及工具回顯風險。
