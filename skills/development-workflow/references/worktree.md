# Worktree

- Claude Code 使用 `EnterWorktree`／`ExitWorktree`，通常落在 `.claude/worktrees/`。本機 `worktree.baseRef` 為 `head`。依現行專案設定核對實際基準及 ignore 規則。
- Codex 使用該環境的 worktree 與工作區登記方式。其他 agent 先依專案偏好，在授權位置使用原生隔離或 Git worktree。
- 移除之前核對未提交及忽略檔案，保存 `.bdd/`、`.superpowers/` 的工作證據。使用內容比對確認主 checkout 中的檔案可用。
- 前端相依可共用主 checkout 的 `node_modules`，條件是 lock 檔內容相同。Windows 以 junction 連結，其他平台以目錄符號連結。Claude 安裝 `worktree-env-hooks` 後會自動建立連結，repo 根目錄預設不連結。lock 不同時，在 worktree 自行執行 `npm ci`。
- 連結中的 `node_modules` 不可執行 `npm install`／`npm ci`，否則會改寫主 checkout 的套件。分支需要不同套件時，先拆除連結（Windows：`cmd /c rmdir <路徑>`，其他平台：`rm <路徑>`，皆只移除連結），再安裝。
- 移除 worktree 前先拆除其中的 `node_modules` 連結，避免移除時刪到主 checkout 的套件。Claude 的 `worktree-env-hooks` 會在 `ExitWorktree` 移除或 `git worktree remove` 前自動拆除。其他 agent 需手動處理。

移除前以 [session-handoff](../../session-handoff/SKILL.md) 的 `list` 和 `audit` 核對此工作樹 Git 私有目錄中的現行交接及 archive 封存。需保留時先另存於授權位置並比對內容。
