# Windows 工作環境疑難排解

Claude Code 和 Codex 都先依[環境與機密保護](environment-preflight.md)核對授權、工作樹與受測服務。以下範例只使用測試字串。從可信任的專案目錄執行，對外回報前遮蔽使用者名稱、內部位置與機密。一次只改一個條件，保留原始失敗與複驗結果。

| 看到的症狀 | 先查 |
| --- | --- |
| 互動終端能跑，另一個 agent 找不到工具 | 1. Shell 與執行檔 |
| 容器路徑變成 Windows 磁碟路徑 | 2. 參數轉換 |
| 中文變問號、摘要無法匯入 | 3. 標準輸入 |
| 看得到檔案，Git 卻無法開啟 | 4. 長路徑 |
| 套件不見、連結建立失敗、工作樹移除受阻 | 5. 連結與權限 |
| 埠被占用、瀏覽器打到舊版本 | 6. 服務來源 |
| CI 無法產生預期的格式診斷 | 7. 工具退出碼 |

## 1. Shell 與執行檔

PowerShell 執行 `$PSVersionTable.PSVersion`、`Get-Command git,node,bash -All`。Git Bash 執行 `type -a git node bash` 和 `pwd -W`。Windows 的 bash.exe 可能是 WSL 啟動器，不能據此假定目前使用 Git Bash。對照兩端的 `git --version`、`node --version`、`git rev-parse --show-toplevel`、`git rev-parse HEAD` 和 `git branch --show-current`。

若工具來自不同安裝，先用可信任的完整路徑在該 Shell 重現。PowerShell 用 `&` 呼叫含空白的程式路徑，以 `-LiteralPath` 查含方括號的檔案。不要列印整份環境或修改全域 PATH。

**複驗**　在兩端執行 `node -p "process.argv.slice(1)" -- '測試 [a b]'`，預期只有一個完整參數。再確認使用預定工作樹和 SDK。

## 2. Git Bash 改寫容器路徑

僅在 Git Bash 依次執行下列兩行，觀察原生 Windows 程式收到的參數。

```bash
node -p "process.argv.slice(1)" -- /app/test
MSYS2_ARG_CONV_EXCL=/app/ node -p "process.argv.slice(1)" -- /app/test
```

第一行可能出現 `C:/Program Files/Git/app/test`。若已是原值，不必加例外。若有改寫，只對該次命令排除需要保留的參數前綴。主機目錄可用 `cygpath -w "$PWD"` 取得。掛載參數若包含來源與目的地，先驗證整個參數，不要直接沿用單一路徑的排除規則。

**複驗**　第二行應得到 `[ '/app/test' ]`。再核對兩端的掛載來源、容器目的地和應用程式實際使用的路徑，不全域關閉轉換。

## 3. UTF-8、BOM 與換行

只用下列固定字串測試，不能將真實記憶或密碼轉成十六進位回報。

```powershell
'中文' | node -p "require('node:fs').readFileSync(0).toString('hex')"
```

```bash
printf '中文' | node -p "require('node:fs').readFileSync(0).toString('hex')"
```

「中文」的 UTF-8 為 `e4b8ade69687`。尾端 `0d0a` 或 `0a` 是換行，開頭 `efbbbf` 是 BOM。若收到 `3f3f`，先回到未損毀的原文，核對 PowerShell 版本與 `$OutputEncoding.WebName`。選用已驗證的 UTF-8 管線，不靠改終端字型或重寫來源檔補救。

**複驗**　先確認測試字串的位元組，再依[交接規範](../../session-handoff/SKILL.md)用去識別化摘要和已核對分支執行 `import --branch <分支> --dry-run`。預覽仍須符合分支及不可覆蓋條件。

## 4. Filename too long

區分是 Git、Node、解壓縮工具還是 SDK 報錯。以 `git config --show-origin --get core.longpaths` 查設定，未設定時可能沒有輸出。先用較短的可信暫存根目錄重建隔離測試，保留原工作樹和交接。Git 自身失敗時，可在原本的唯讀命令中加入單次選項，例如 `git -c core.longpaths=true status --short`。這個選項不會修正其他工具，也不會自動傳給另一個 Shell 的 Git。

**複驗**　重跑原本失敗的檔案操作或測試，核對相同提交與產物。單獨跑 status 成功不能證明封裝完成。不要改全域設定或刪除原始資料來縮短路徑。

## 5. junction、EPERM 與工作樹

先執行 `git worktree list --porcelain`。在實際套件目錄執行下列 PowerShell 命令，缺少目錄時先核對位置，不要直接重裝。

```powershell
Get-Item -LiteralPath .\node_modules -Force | Select-Object LinkType,Target,Attributes
```

- 連結目標是主 checkout 時，核對兩份 lock 檔與實際路徑。禁止透過共享連結執行 npm install 或 npm ci。Claude Code 選裝 Hook 預設略過倉庫根目錄，Codex 需另查現況。
- 目標不明、連結斷裂或目錄是實體時，保留現況，先查權限、檔案占用及沙箱限制。EPERM 本身不足以判定原因。不要遞迴刪除、停用防護或直接以系統管理員重跑。
- 移除工作樹前依 [worktree.md](worktree.md) 檢查未提交、忽略檔、交接及封存證據。需要拆連結時，僅在確認類型、來源、目標和授權後操作連結本身。

**複驗**　確認主 checkout 的套件仍存在，工作樹使用預期依賴，再跑原測試。若因沙箱無法建立連結，記錄未驗範圍，申請限於該隔離測試的權限。

## 6. EADDRINUSE 或畫面版本不符

依[工作樹與服務](windows.md)找出該工作樹的 loopback slot。以下 4200 僅為示例，換成已分配的埠。

```powershell
$port = 4200
Get-NetTCPConnection -State Listen -LocalPort $port |
  Select-Object LocalAddress,LocalPort,OwningProcess
```

用查到的程序編號執行 `Get-Process -Id <程序編號>`。相同程序名稱不能證明是同一版本。查不到時先辨別權限不足、未監聽、IPv4／IPv6 或容器轉發差異。來源不明時不要終止程序或沿用服務。

**複驗**　比對前端版本、base href、API 目標、代理轉發及測試資料庫別名。確認請求落到受測版本才開始瀏覽器驗收。

## 7. dotnet format 未產生預期診斷

回到失敗時的工作目錄核對 `dotnet --version`、`dotnet --list-sdks`、global.json 與還原結果。針對提交閘門另核對索引快照內的專案檔、.editorconfig 與 NuGet 來源。不可直接輸出 NuGet 設定或憑證。先辨別工具無法完成與工具完成但缺少預期診斷，不憑單一退出碼推論根因。

只有已允許還原的隔離快照在 style 結束碼 4 時會保留第一次錯誤，於原 120 秒預算內執行一次 `dotnet restore --disable-parallel`，成功才以 `--no-restore` 和新報告目錄重驗。一般工作目錄不觸發此流程，還原失敗不得列為已驗。

**複驗**　保留第一次結果，在同一提交、相同 SDK 和受控還原條件重跑失敗案例。若預期 IDE0007，確認確實取得該診斷，並核對原始工作目錄未被測試寫入。只在重跑時通過就標明「重跑通過，原因未確認」，不得略過斷言。

## 交付紀錄

記錄工作樹與提交、Shell 和工具版本、症狀、已排除原因、單次調整、原測試複驗結果及未驗範圍。僅附必要且已遮蔽的片段。
