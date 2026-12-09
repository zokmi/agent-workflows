# 排程同步

先在固定位置的 checkout 完成連結安裝，並手動執行一次 `node scripts/sync.mjs --branch main`。排程以同一位使用者執行，需要能非互動讀取 origin 的 Git 憑證。以下以每天 07:15 為例。

使用 `node -p "process.execPath"` 找出 Node.js 的絕對路徑。在 checkout 根目錄執行 `node -p "require('node:path').resolve('scripts/sync.mjs')"` 取得同步腳本路徑。排程直接啟動這個腳本，腳本會依其所在位置找 checkout。

## Windows 工作排程器

若已有 **Agent Workflows Sync**，在「內容 → 動作」編輯原有動作，保留既有觸發程序與執行身分。將「程式或指令碼」設為上面查到的 `node.exe`，將「新增引數」設為 `"C:\work\agent-workflows\scripts\sync.mjs" --branch main`，替換成實際絕對路徑。設定「如果工作已在執行」時選擇「不要啟動新的執行個體」。

新裝置亦可在 **命令提示字元（cmd.exe）** 使用以下範例。先替換 Node 與 checkout 路徑；工作名稱已存在時請編輯原工作。

```bat
schtasks /Create /TN "Agent Workflows Sync" /SC DAILY /ST 07:15 /IT /TR "\"C:\Program Files\nodejs\node.exe\" \"C:\work\agent-workflows\scripts\sync.mjs\" --branch main"
schtasks /Query /TN "Agent Workflows Sync" /XML
```

在工作排程器手動執行一次，查看「上次執行結果」。若 Git 僅安裝於自訂路徑，須讓執行帳號的 PATH 包含 Git。

## macOS 與 Linux 使用者 cron

用 `crontab -e` 新增或更新該 checkout 的同步工作。將 PATH 指向實際 Git 所在目錄，並替換 Node.js 與腳本的絕對路徑。日誌放在 checkout 以外，避免同步的工作樹檢查將日誌視為本機變更。

```cron
PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
15 7 * * * "/absolute/path/to/node" "/absolute/path/to/agent-workflows/scripts/sync.mjs" --branch main >> "$HOME/agent-workflows-sync.log" 2>&1
```

用 `crontab -l` 核對工作，再查首次執行的日誌。使用既有 macOS LaunchAgent 或 Linux systemd 使用者 timer 時，將執行程式換成相同的 Node.js 絕對路徑，依序傳入腳本路徑、`--branch`、`main`。同一 checkout 使用一種排程，避免與手動更新重疊。SSH origin 需將實際可信 URL 傳給 `--expected-origin`。
