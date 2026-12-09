# Worktree

- Claude Code 使用 `EnterWorktree`／`ExitWorktree`，通常落在 `.claude/worktrees/`。本機 `worktree.baseRef` 為 `head`。依現行專案設定核對實際基準及 ignore 規則。
- Codex 使用該環境的 worktree 與工作區登記方式。其他 agent 先依專案偏好，在授權位置使用原生隔離或 Git worktree。
- 移除之前核對未提交及忽略檔案，保存 `.bdd/`、`.superpowers/` 的工作證據。使用內容比對確認主 checkout 中的檔案可用。
