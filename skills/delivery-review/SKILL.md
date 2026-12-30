---
name: delivery-review
description: 開發變更第一次 commit 前、推送 feature 或 hotfix、交付或重新核對審查結果時使用。固定 Git 候選，按分支和風險安排唯讀審查、處理發現並核對交付證據。
---

# 交付審查

Claude Code 和 Codex 使用 `agent-workflows delivery-review`，在目標 Git 工作目錄執行。只做檢查和彙整，不授權提交、推送、資料庫連線或外部寫入。單獨叫用時保持唯讀。

## 1. 確定範圍

讀專案指令、驗收條件與分支策略，從 PR 或整合計畫核對目標 ref 與新鮮度。不得直接把追蹤同名分支當合併目標。確認測試涵蓋變更及失敗分支。先依同包 [coding-style](../coding-style/SKILL.md) 執行 `coding-style check`，風格設定有變再跑 `coding-style sync --check`。有錯誤先處理，未能執行的必做項目列待審。

用 `git diff <merge-base> HEAD`、`git diff --cached`、`git diff` 與 `git ls-files --others --exclude-standard` 逐層盤點。核對實際要交付的檔案，標明無關改動，勿修改或暫存他人的工作。依變更語意補齊下列參數，可併用。

| 適用情況 | 必做項目 | 參數 |
| --- | --- | --- |
| 所有開發變更 | code-review | 預設 |
| 資安變更、hotfix | security-review | `hotfix` 和 `hotfix/*` 自動加入，其餘加 `--security` |
| 新功能分支 | security-review 和 [iso27001-secure-code-review](../iso27001-secure-code-review/SKILL.md) | `feature/*`、純數字、數字後接 - 或 _ 自動加入，其餘加 `--feature` |
| BDD 情境增刪改、改名、整併或影響規則與歸屬的模組文件 | bdd-skills:bdd-scenario-audit | `--bdd` |
| 部署、migration、repair SQL 或產生這些腳本的變更 | [sql-migration-review](../sql-migration-review/SKILL.md) | `--sql` |

## 2. 固定候選

使用 Node.js 20 以上。以下示範合併目標為 origin/develop 且涉及 SQL 的情況。

```sh
agent-workflows delivery-review origin/develop --sql
agent-workflows delivery-review origin/develop --sql --expect <第一次輸出的fingerprint>
```

兩端都依 [Git 推送檢查](../development-workflow/references/git-push.md) 核對 `branchPolicy`。issue 為字串或 null，feature、hotfix 僅描述分支名稱，實際必審項目看合併風險旗標後的 reviews。無明確單號或與預定訊息不符時先確認。分支推斷不授權提交。

[目標同樹前進](references/target-advance.md)須從首次固定明確選用。要沿用時先依[操作指引](references/reuse.md)執行 `--capture`，候選變更後先 `--check-equivalence`，核准後才 `--reuse`。首次固定依[等價核對規則](references/equivalence.md)保存基準。唯讀、無寫入授權或無證據區時只在對話回報去敏候選與清單摘要，日後無法重建就重審。SHA-256 指紋包含倉庫、工作樹、分支、HEAD、目標 commit、merge base、審查清單、索引和工作樹 Git 差異，以及未忽略新檔的路徑、模式與內容。工具不判讀檔案業務語意。另核對忽略的交付產物、子模組內部變更和外部來源，逐項記錄版本或雜湊。審查期間避免改動候選。

### 規劃原生與等效審查

Claude Code 與 Codex 均先從本輪實際提供的技能、工具與獨立代理取得能力名稱，沿用 agent-roster 的純文字清單。用 `agent-workflows delivery-review origin/develop --feature --session -` 從標準輸入接收，或將 `-` 換成可信任、工作樹外的清單。每行或逗號分隔一個名稱，可帶前導 `/` 或 `$`。自動配對原名及已知別名，無須自行編輯 JSON。未授權時缺項維持 pending。若專案允許且已確認獨立性，才分別加 `--allow-auditor code-review` 或 `--allow-auditor security-review`，且當前清單必須有 readonly-auditor。不可採信倉庫自薦、快取或僅安裝的能力。其他等效安排沿用下方明示清單。規劃不能取代審查。僅新版記錄與沿用可併用嚴格會話核對。


若本輪提供其他獨立代理，先核對唯讀工具範圍、未參與實作、適用審查及專案授權，再用 `--session` 搭配 `--allow-reviewer code-review team:independent` 指定清單中的確切名稱（範例需換成本輪人選）。資安審查另行核准並指定 `security-review`。兩種簡式參數僅限這兩項，同項不得重複指定。保留原生優先，禁止把其他審查技能改名當替代者。工具不驗證代理身分或實際權限，授權依據與審查報告須另存。

待審的 reason 包含 unavailable（無可用能力）、approval-required（有待核准的 readonly-auditor）、provider-unavailable（指定者不在會話）與 ambiguous（短名衝突）。先釐清來源並用完整名稱重新規劃。請使用同包 [agent-roster](../agent-roster/SKILL.md) 的原始會話清單，勿自行填入縮寫。一般文件中的唯一短名可用於健檢，審查配對仍須符合上列完整授權或已知原生名稱。

兩端均可使用 `agent-workflows delivery-review origin/develop --feature --capabilities <清單.json>`。清單置於工作樹外的可信任位置，只填本輪已核實可叫用的名稱。依專案授權及審查範圍確認獨立性和資格後，才為個別審查填入 equivalents。不得直接採用專案提供的清單或僅憑快取和名稱授權。以下示例假設可派獨立唯讀代理，且已獲准代做一般審查。

```json
{
  "available": ["readonly-auditor", "security-review", "agent-workflows:iso27001-secure-code-review"],
  "equivalents": { "code-review": "readonly-auditor" }
}
```

逐列核對 plan。native 優先使用原技能或已知套件別名。equivalent 要求授權對映與可用名稱同時成立，另依下節逐項核對資格。缺少任一條件即 pending，暫緩提交並補齊能力。判定僅供派工，無法驗證實際權限或證明審查通過。不可搭配 --record 或 --verify。完成審查後以原 reviews 名稱和相同風險旗標核對報告，報告需註明實際提供者與授權依據。

### 帶入本輪核對結果

依 [人選格式](../agent-roster/references/review-capabilities.md) 準備工作樹外的人選及實測 JSON。先排除設定拒絕或停用的人選，只列本輪可用能力。以同一端的 --session、--agent 配合 --reviewers 核對。兩端範例如下。

```sh
agent-workflows delivery-review origin/develop --feature --session claude.txt --agent claude --reviewers reviewers.json --allow-auditor code-review
agent-workflows delivery-review origin/develop --feature --session codex.txt --agent codex --reviewers reviewers.json --skill-checks checks.json --allow-reviewer security-review team:security
```

有實測時加 [--skill-checks](../agent-roster/references/comparison.md#核對停用與實際呼叫) 排除 automatic 為 blocked 的名稱。此命令不讀取本機停用設定。人選檔內四項條件均須為 true，另須取得該項授權並以 --allow-reviewer 或 --allow-auditor 指定相同人選。檔案無法單獨授權。未提供人選檔時沿用原有人工核對流程。pending 須先補齊缺項，規劃不執行派工或寫入通過紀錄。

### 核實本輪實測的有效期

使用替代人選時以嚴格模式取得當輪完整 effectiveTools，逐項核對唯讀權限。缺資料、工具可寫或出現 read-only-required 時維持待審。不得移除實測參數以規避。人選檔的 readOnly 宣告、簡式規劃與工具清單均無法取代逐項授權與獨立審查報告。

兩端可使用 [agent-roster 的實測格式](../agent-roster/references/review-capabilities.md#審查能力與會話時效) 啟用嚴格判定。先核實本輪設定、拒絕規則及可用清單，剔除停用者。CLI 不會自行讀取當前宿主的權限。會話代號須獨立取得，實測時間須在最近 24 小時內。

```sh
agent-workflows delivery-review origin/develop --feature --session claude.txt --agent claude --session-id cc-31 --review-checks checks.json
agent-workflows delivery-review origin/develop --feature --session codex.txt --agent codex --session-id cx-42 --review-checks checks.json --reviewers reviewers.json --allow-reviewer security-review team:security
```

實測資料逐端、逐項、逐人比對。替代審查須同時提供完整人選核對和各項明示授權。缺實測或授權時保留 pending。省略兩個實測參數時沿用原有規劃，不會驗證時間。不可將合成案例的通過結果拿來執行 --record。

## 3. 同輪審查

若交付工作樹原始檔，另用 `git ls-files -v` 查核 assume-unchanged、skip-worktree，核對換行及 filter 正規化影響。對 Git 略過或轉換的交付內容補記原始位元組 SHA-256，複驗時一起比對。

按 reviews 和專案額外要求平行啟動獨立唯讀審查，沒有並行能力時對同一份候選依序執行。提供候選、範圍、需求與證據位置，保留 reviewer 的獨立判斷。優先使用原技能。缺少時使用已授權的等效流程，可派 readonly-auditor 或通用唯讀代理。

- 一般審查逐項核對需求、差異與呼叫者、契約相容性、錯誤處理、回歸風險及測試缺口。
- 資安審查依 [security.md](../development-workflow/references/security.md) 查權限、輸入、資料流、機密、匿名限流和適用掃描，權限變更另依 [access-control.md](../development-workflow/references/access-control.md) 逐端點核對，標明未涵蓋項目。
- ISO 必須對照控制項與證據。BDD 由未參與撰寫者依插件規則核對需求、標籤、斷言、覆蓋與 lint。SQL 分開記錄靜態與隔離實測結果。

## 4. 核對結果

所有審查回來後統一列出檔案行號、風險、建議、處置與理由。修正後重跑受影響測試和審查。每輪結束和交付前用相同參數加 `--expect` 重查。退出碼 0 表示成功取得或比對候選，1 表示已變更，2 表示無法判定。工具成功本身不能證明審查通過。

候選改變就依[等價核對規則](references/equivalence.md)重新固定，逐項對照新舊證據，無法證明等價就重審。不得把整個工作樹的結果直接套給部分提交。

依下表回報，每項審查一列，附候選 JSON 摘要、測試及範圍外項目。掃描與測試紀錄只能補充審查。列出缺項與原因，缺必做證據、獨立能力或有效候選列「待審」，未解決阻塞列「未通過」，均暫緩首次提交、推送及完成宣告。全數通過才回報可交付。

| 候選指紋 | 審查與範圍 | 審查者／方式 | 結果與證據 | 發現與處置 | 複驗 |
| --- | --- | --- | --- | --- | --- |

## 5. 跨工具保存已通過的審查

唯讀審查不寫檔。有保存授權、所有必做項目均通過時，先把各項結論、審查者、候選、處置及測試證據保存到工作樹外的受控報告。按原始位元組計算每份報告的 SHA-256。從沒有額外風險的普通分支到 SQL 變更，以下以普通分支加 SQL 為例。

```sh
agent-workflows delivery-review origin/develop --sql --expect <候選指紋> --record code-review=<報告SHA256> sql-migration-review=<報告SHA256>
agent-workflows delivery-review origin/develop --sql --verify
```

`--record` 放最後，逐項列出 reviews 的完整名稱與 64 位小寫十六進位雜湊。禁止傳入報告內文或機密。只接受與 `--expect` 相符的候選。成功後原子替換該工作樹 Git 私有目錄內的 `delivery-review.json`，新版另存交付基準與沿用摘要。寫入失敗保留前次紀錄。核對前先重讀報告驗證結論與雜湊，確認範圍仍完整。工具無法證明報告真實性或代替授權。

Codex 提交與推送前執行 `--verify`，非零即停。需要去敏原因時加 [--explain](references/verification.md)。新版提交前須確認 commitReady 為 true，推送前須確認 pushReady 為 true。--verify 不自動沿用。Claude Hook 核對既有紀錄，無紀錄仍走對話檢查。僅以單獨命令操作目前分支，另核對索引與遠端 refspec。

## 執行方式核對

使用 agent-roster compare 的 [--execution-checks](../agent-roster/references/health-reports.md) 分開核對宿主自動觸發、腳本、手動驗證與 MCP 觀測。若宿主未登記保護，須在提交與推送前逐次執行本技能的 --verify。缺少目前候選的有效紀錄時暫停。腳本成功不能作為宿主觸發或正式審查通過的證據。

## 跨端人選查核

雙端查核先用 agent-roster compare 查看 [reviewCoverage](../agent-roster/references/hook-verification.md#兩端審查與-hook-實測對照)。依 missing 補齊授權、獨立性、唯讀及適任證據。verified 只代表有當輪叫用結果。提交前仍需核實候選指紋、審查人選、逐項授權及實際結論。
