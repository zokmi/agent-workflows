# Windows 開發與驗收

兩端先確認目前 Shell、工作樹與工具版本。Claude Code 可能在 Git Bash 執行，Codex 也可能在 PowerShell 執行。以實際環境選擇語法，先讀[環境與機密保護](environment-preflight.md)。

已有失敗症狀時直接查[Windows 疑難排解](windows-troubleshooting.md)，逐項核對參數、標準輸入、路徑、連結、服務及 SDK 的實際結果。

## 路徑與文字

- PowerShell 用 `Get-Location`、`git rev-parse --show-toplevel`、`git branch --show-current` 核對目標。用 `Get-Command node,git` 查執行檔。用 `-LiteralPath` 保留方括號，傳給原生 CLI 的路徑各用一個參數。含空白的執行檔路徑用呼叫運算子 `&`，避免拼接字串後執行。
- Git Bash 用 `pwd -W` 核對 Windows 目錄，`cygpath -w "$PWD"` 可轉成原生路徑。先以無敏感內容的 `node -p "process.argv.slice(1)" -- /app/test` 觀察原生程式收到的值。若容器內的絕對路徑被 MSYS 改寫，只對該次命令指定 `MSYS2_ARG_CONV_EXCL=/app/`，再確認掛載來源與容器目的路徑。不要全域停用轉換。
- 以 UTF-8 讀寫中文，確認 BOM 和換行是否為檔案契約。Windows PowerShell 的管線與重導編碼可能不同，匯入交接前用非機密中文測試 stdin 的實際位元組。避免用整檔重寫處理單行變更。遇到 Git 的 Filename too long 先縮短暫存路徑，再按需使用單次 `git -c core.longpaths=true`，不改全域設定。

## 工作樹與服務

1. `git worktree list --porcelain` 對照實際目錄與分支。短路徑和 junction 可能指向同一位置。確認父目錄與目標，不跟隨不明連結讀寫。用 `Get-Item -LiteralPath .\node_modules -Force | Select-Object LinkType,Target` 查既有連結，依 [worktree.md](worktree.md) 核對依賴及移除順序。禁止遞迴刪除共用目標。
2. 使用該工作樹分配的 loopback slot。以 `Get-NetTCPConnection -State Listen -LocalPort 端口號` 取得 OwningProcess，再以 `Get-Process -Id 程序編號` 核對服務來源。替換示例中的中文參數。確認測試版本、瀏覽器 base href、API 與資料庫別名，不能只憑埠號沿用服務。
3. 測試失敗先區分權限、路徑轉換、編碼與功能問題，保留原始斷言。交付時列出實測 Shell、平台和未驗項目。
