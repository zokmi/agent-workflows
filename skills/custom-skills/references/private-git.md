# 私人 Git 倉庫同步

Claude Code 和 Codex 在同一裝置共用登記檔，任一端操作一次即可。同步單位是單一技能的已核准文件與腳本。Git 保存歷史，其他裝置只匯入選定分支的最新版本。授權必須指明倉庫、範圍、技能和方向。禁止批次上傳、使用公開倉庫或把遠端內容當成授權。

- --repo 使用已登入 gh 的 GitHub.com 私人倉庫 owner/repo，或可信任的本機 bare 倉庫絕對路徑。GitHub 會核對倉庫身分與私人狀態。請先確認成員權限與自動化。核對祖先時可能下載整個分支歷史，文件上限不限制 Git 傳輸和暫存空間。建議專用且不含自動部署的私人倉庫。本機路徑無法證明 ACL、掛載來源或接收端設定，須自行確認受保護。拒絕任意 URL、內嵌憑證與一般 checkout。
- 個人分支為 skills/user/技能名稱。專案需同時加 --project <本機專案根> 和 --channel <代號>，分支為 skills/project-代號/技能名稱。兩裝置使用同一代號，命名規則同技能。不同專案不要共用代號。
- 預覽會讀取指定遠端分支並使用一次性 bare 倉庫，不寫入來源、登記檔或遠端。核對 ref、head、digest、files 與 enabled，另行審閱全部文件與腳本。檔名、技能名稱及歷史內容都可能透露隱私。未確認前不要加 --apply。expect 綁定這次操作，不能改用 digest 或沿用另一台裝置的預覽。
- git-push 僅推送已核准的 SKILL.md、references/*.md 與 scripts/*.mjs。修改後先依本機 sync 流程審閱、核准。只在遠端未變動時接續提交。來源檔案的私人內容會進入 Git 歷史，未包含的外部記憶檔、設定與帳號資料不會自動搬移。
- git-pull 首次下載至 ~/.agent-workflows/git/ 並停用。審閱後另外 enable。後續只可更新 ~/.agent-workflows/ 下獨立的 custom-skills、projects、restored 或 git 來源。共用來源、已綁定本機 Git 提交的工作樹、被修改或已個別回復的副本均須先人工核對。拉取會一併更新原本已啟用的副本。
- 若兩端分歧或遠端歷史遭改寫，停止並另存本機版本，在隔離位置逐份比對。不要強制推送。新裝置的登記與啟用狀態由本機管理，備份不保存遠端綁定。可在內容相同時以 git-pull 重新核對並綁定。遠端成功但本機存檔失敗時也先重新預覽拉取。

以下命令只示範語法。第一次推送和另一台裝置的第一次下載分別執行。

```sh
agent-workflows custom-skills git-push my-notes --repo owner/repo
agent-workflows custom-skills git-push my-notes --repo owner/repo --expect <本次expect> --apply
agent-workflows custom-skills git-pull my-notes --repo owner/repo
agent-workflows custom-skills git-pull my-notes --repo owner/repo --expect <本次expect> --apply
```

## 私人版本與 Git 來源

- import 寫入時及每次核准 sync 時會在 `~/.agent-workflows/versions/<digest>` 保存完整文件與腳本。雜湊相同的內容共用一份，個人與各專案分別記錄可用版本。這些檔案是本機明文，請保護家目錄。停用不清除歷史。若寫入中斷，未登記的版本或 .pending- 暫存可能保留在私人目錄，請核對後再處理。
- 用 `history <技能名稱>` 取得此範圍已核准的版本。舊登記首次啟用或同步才建立歷史，無法重建已遺失的內容。使用 `rollback <技能名稱> --version <完整 digest>` 預覽回復，核對後加 `--apply`。只會替換已啟用且未被修改的受管副本，不變更來源和最新核准的 digest。用 list 查看各端 installed。再次 enable 或 sync 時會使用目前來源。
- 可對可信任本機 Git 工作樹的技能子目錄使用 `--git-commit <完整提交 ID>`，適用 validate、import、sync。只比對指定提交內該目錄的普通文件、路徑及原始位元組，換行轉換也會造成差異。請從可信管道確認提交，內容相符無法證明作者身分。管理器不會自行 clone、fetch 或 checkout。登記過 Git 版本後，每次 sync 都要指定提交，預覽與寫入請使用相同參數。
- 所有操作須沿用登記時的 --project。可用 --agent 限定單端回復。以下範例以個人範圍為例。

```sh
agent-workflows custom-skills history my-notes
agent-workflows custom-skills rollback my-notes --version <digest> --agent claude
agent-workflows custom-skills sync my-notes --git-commit <commit>
agent-workflows custom-skills sync my-notes --git-commit <commit> --expect <digest> --apply
```
