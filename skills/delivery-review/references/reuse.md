# 只沿用可證明等價的審查

在目標 Git 工作樹執行下列命令。以可信任安裝目錄的絕對路徑替換 `<技能目錄>`，每次使用同一目標 ref 和完整風險旗標。以下示例限只需一般審查的分支。適用的資安、ISO、BDD 和 SQL 審查仍需逐項完成。先讀[等價核對規則](equivalence.md)。

## 1. 審查前固定

```sh
node "<技能目錄>/bin/candidate.mjs" origin/develop --capture
```

保存輸出的 fingerprint、baseline 與候選 JSON。baseline 綁定當時的 Git 身分、完整交付樹、索引樹及工作樹原始內容摘要。工具以暫存索引與獨立可寫物件庫計算，不改動實際索引、工作檔或分支。審查完整工作樹，在固定與首次記錄之間不要暫存、改檔或提交。若有無關變更，先隔離；不支援部分範圍、跨工作樹或跨倉庫沿用。

## 2. 準備受控資料

由有權保存證據者核對原報告結論、發現處置、授權、獨立性及當輪工具，審查者保持唯讀。將下列 JSON 與各輸入檔放在受信任的工作樹外目錄，使用絕對路徑。範例佔位符須替換成真實值。

```json
{
  "policyDigest": "<審查政策與規則版本清單的 SHA-256>",
  "scopeDigest": "<交付範圍、環境與外部輸入清單的 SHA-256>",
  "reports": { "code-review": "<原始通過報告的絕對路徑>" }
}
```

兩項摘要均為 64 位小寫十六進位。每次依實際政策、版本、忽略產物、測試資料與部署條件重新計算，不能照抄舊值。工具核對摘要相符，無法自行確認輸入真實、風險分類或報告結論。無法證明外部條件相同就重審。SQL 資料保留與隔離實測、機密保護、既有測試及掃描要求不變。不得在清單放入機密。每個必審名稱都要對應一份非空原始報告，單檔上限 16 MiB。

下方 `<核對參數>` 代表以下參數組合。每次依本輪實際能力及[嚴格實測](../../agent-roster/references/review-capabilities.md)提供原始清單。原生人選也須提供實測。替代人選另加 `--reviewers <人選檔> --allow-reviewer code-review <確切名稱>`，資安審查獨立授權。不得採用倉庫自薦清單。

```text
--proof-files <上述JSON> --session <能力清單檔> --agent codex --session-id <本輪代號> --review-checks <審查實測檔>
```

## 3. 首次記錄

所有必審項目通過且有保存授權才執行。--record 放最後，逐項給出原始報告 SHA-256。只在新版基準模式下合併嚴格資格核對與證據操作。

```sh
node "<技能目錄>/bin/candidate.mjs" origin/develop --expect <原指紋> --baseline <baseline> <核對參數> --record code-review=<報告SHA256>
```

不帶 --baseline 的既有記錄仍只做精確驗證，禁止事後回填已審基準。新版記錄保留原始基準與報告摘要，每次沿用記錄前一指紋、紀錄摘要、時間和原因。每輪在受控區保存核對結果，以追溯完整歷程。實測超過 24 小時不接受自動沿用。

## 4. 暫存或完整提交後

```sh
node "<技能目錄>/bin/candidate.mjs" origin/develop --check-equivalence
node "<技能目錄>/bin/candidate.mjs" origin/develop --reuse <previousFingerprint> --expect <currentFingerprint> <核對參數>
node "<技能目錄>/bin/candidate.mjs" origin/develop --verify
```

第一行只預覽。只有 eligible 才進入第二行，逐次重新核對報告、資格與候選。incomplete 表示整體內容相符但索引不完整，不能用於提交，須先由有權操作者核對並備妥完整索引。候選未變且紀錄有效時直接 --verify。--verify 不寫入、不沿用。Hook 不會替使用者執行 --reuse。

新版 --verify 非零即停。提交前確認 commitReady 為 true，推送前確認 pushReady 為 true。部分暫存即使精確符合初次紀錄也會回傳 1，兩欄皆為 false。完整暫存但尚未提交時回傳 0，pushReady 仍為 false。舊版沒有這兩欄，須人工核對提交與推送範圍。

任一必要實測滿 24 小時，整份新版紀錄到期，--verify、--check-equivalence、--reuse 與 Hook 均拒絕。由有權者重新取得當輪資格實測、固定基準，逐項核對原報告與交付範圍，不能證明等價就重審。全部通過後依第 3 節重新記錄，禁止自行延長 expires。

- staging-only 要求同 HEAD、同交付內容，正式沿用時索引樹須等於交付樹。提交只用單獨的 git commit 或 git commit -m 搭配靜態訊息。
- full-commit 限原 HEAD 的單一直接子提交，且提交樹、索引與完整交付內容一致。禁止以此處理 amend、rebase、cherry-pick、合併、空提交或拆分提交。父節點與樹無法證明操作來源，歷程有疑義時停止。
- 只比對本機解析的目標。推送前另查遠端新鮮度。目標 ref 或共同祖先改變須重審。預設拒絕目標 commit 改變。若需核對[同樹直線前進](target-advance.md)，從首次固定就要選用 v3。
- 有衝突、特殊索引旗標、子模組、自訂 filter、LFS、無法讀取的路徑或非標準索引環境時，改走人工核對或重審。操作期間避免其他程序修改索引、檔案、報告及分支。
- core.fileMode=false 時，僅用 git update-index --chmod 改變索引執行位元，無法從工作樹重建該模式。此情境不支援自動沿用，須人工核對實際索引模式與已審範圍，不能證明時重審。

退出碼 0 表示操作成功，預覽還須查 status 與 commitReady。1 表示不符合條件或證據失效。--verify 或 --expect 失敗時，先核對目前 fingerprint 與就緒欄位，再用同一目標及風險旗標單獨執行 --check-equivalence 查 reasons。預覽不能代替精確驗證。2 表示參數、Git、權限或鎖定錯誤。不得刪除舊紀錄來繞過阻擋。
