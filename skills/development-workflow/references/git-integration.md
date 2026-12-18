# 分支來源與整合檢查

開始開發、建立 worktree 或準備合併時，先讀專案分支策略，確認工單、允許的起點、來源與實際整合目標。先用 `git status --short --branch` 和 `git worktree list --porcelain` 核對目錄、分支及其他工作。新需求依專案及使用者偏好建立獨立 worktree，建立後比對 HEAD 與選定起點 SHA。缺乏依據時不猜測 main、develop 或目前追蹤分支。

## 比對歷史及內容

1. 以已核對的 ref 解析固定 commit，確認遠端追蹤資訊是否最新，無法更新時標明時間與限制。下列 target、source 均代入完整 SHA。執行 `git merge-base --all <target> <source>`。無共同祖先、多重基準或歷史不完整時先釐清。
2. 用 `git log --left-right --oneline <target>...<source>` 分清雙方獨有提交，再用 `git diff --name-status <base> <source>` 和檔案差異核對實際影響。保留合併提交，檢查兩側改過的共同檔案。另列索引、未暫存和未追蹤項目。
3. 尤其從正式分支開出的 hotfix 要回併 develop 時，逐筆區分修正、前置相依、延後上版的 revert、其他功能及版號異動。追到被還原的提交並比對內容，不能只依提交訊息或無衝突判定安全。
4. 如需模擬整合，在可信任倉庫用支援的 `git merge-tree --write-tree <target> <source>`。此命令會寫 Git 物件，無寫入授權則僅做上述唯讀分析。成功後比對目標與結果 tree，查看是否移除目標仍需的功能。衝突、非預期刪除或無關提交要列明影響，先提出調整來源或挑選修正提交的選項，不擅自 merge、rebase 或 cherry-pick。

記錄來源、目標、基準、預期與額外變更、衝突、測試和未驗證處。整合後重新核對實際樹、執行受影響測試及審查。
