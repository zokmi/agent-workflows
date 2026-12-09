# Azure WebJob（跨專案）

- **影子複製**：Azure WebJob 預設會先把整個 job 目錄複製到 `C:\local\Temp\jobs\...` 再執行，`AppContext.BaseDirectory`／NLog 的 `${basedir}` 指的是暫存副本，執行完即清掉，所以部署目錄看不到 log 檔。
  - 要讓 log 留在 exe 根目錄：在 job 的 `settings.job` 加 `"is_in_place": true`（原地執行，不複製）。代價是發佈時若 Job 正在跑，exe 可能被鎖，要挑兩次排程之間或先停 Job。
  - 副作用是一併避開「部署包過大、影子複製到 `C:\local\Temp` 空間不足 → 0x80070002 找不到 System.Private.CoreLib.dll」的問題。
  - 另一個作法是 log 路徑改成 `${environment:HOME}/LogFiles/<JobName>/...`（App Service 上 `HOME` 即 `D:\home`，持久保存）。
- **看執行紀錄**：Kudu `https://<站台>.scm.azurewebsites.net/azurejobs/#/jobs/triggered/<JobName>`，或檔案 `D:\home\data\jobs\triggered\<JobName>\<執行ID>\output_log.txt`，內容是 console 輸出。
  - 因此 Job 的 `Program` 應把**逐筆失敗／略過原因**與執行版本（組件檔案時間）印到 console，不要只印總數；只印總數時「Skipped=N」無從判斷原因。
- **排程**：triggered job 的排程寫在 `settings.job` 的 `schedule`（六欄 CRON，含秒，例如 `0 */10 * * * *`）；csproj 要把 `settings.job`、`run.bat`、`NLog.config` 設成 `CopyToPublishDirectory`。
- **排程被略過時先懷疑存檔例外**：迴圈內 `catch` 把例外算成略過的寫法，會把 `DbUpdateException`（例如寫入字串超過欄位長度而被截斷）藏成「沒事可做」。寫入 `cCreator`／`cUpdator` 這類短欄位的系統代號，要用常數並以單元測試鎖住長度上限。
