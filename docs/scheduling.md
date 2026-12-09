# 排程同步

先在固定位置完成 README 的連結安裝，並手動執行一次同步。使用目前使用者的權限及已授權的 Git 憑證。以下範例每天檢查一次，請將路徑改成實際位置。安裝新版本後重新開啟 agent 會話。

## Windows 工作排程器

在同步 checkout 中執行下列 PowerShell。工作名稱已存在時先檢查其內容。

```powershell
$action = New-ScheduledTaskAction -Execute (Get-Command pwsh).Source `
  -Argument ('-NoProfile -NonInteractive -File "{0}" -Branch main' -f (Join-Path $PWD 'Sync-Workflows.ps1'))
$trigger = New-ScheduledTaskTrigger -Daily -At '07:15'
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Agent Workflows Sync' -Action $action -Trigger $trigger -Settings $settings
Get-ScheduledTaskInfo -TaskName 'Agent Workflows Sync'
```

透過工作排程器可手動執行、停用或移除該工作。

## macOS 與 Linux 使用者 cron

以 `crontab -e` 加入下列一行。設定包含 Git 與 PowerShell 的 PATH，並替換兩個絕對路徑及日誌位置。

```cron
PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
15 7 * * * /absolute/path/to/pwsh -NoProfile -NonInteractive -File "/absolute/path/to/Sync-Workflows.ps1" -Branch main >> "$HOME/agent-workflows-sync.log" 2>&1
```

用 `crontab -l` 核對安裝。macOS 也可使用 LaunchAgent 的 `ProgramArguments` 與 `StartCalendarInterval`，Linux 也可使用 systemd 使用者 timer。同一個 checkout 只設定一種排程，避免手動同步與排程同時執行。排程帳號須可讀取 checkout 與憑證，失敗時查看日誌及執行狀態。
