---
name: agent-roster
description: 自動偵測已安裝的插件、技能與子代理，比對工作流文件找出失效、停用或未接上的引用並提出修正，再依環境產生、建立或更新 Claude Code 子代理。在使用者要求健檢或修正工作流、安裝或移除插件後、要新增或更新 agent，或派工反覆以 general-purpose 搭配臨時指示時使用。
---

# 工作流與子代理配置

先自動偵測環境並健檢工作流，再依結果產生子代理，最後把修正與新子代理接回工作流。所有寫入都要先取得使用者同意。範本、觸發條件與佔位符見 [catalog.md](references/catalog.md)，健檢結果的判讀見 [workflow-audit.md](references/workflow-audit.md)，產生專案層級子代理前依 [project-probe.md](references/project-probe.md) 探測專案。下文以 `agent-roster` 代表 `node "<本技能目錄>/bin/agent-roster.mjs"`，需要 Node.js 20 以上。

使用者只要求健檢或修正工作流時，執行第 1、2、7 節；只要求產生子代理時，仍先執行第 1 節，再從第 3 節開始。

## 1. 偵測與健檢

全程唯讀。

1. 把執行環境目前列出的技能與子代理名稱（含內建項目，例如系統提示中的可用技能與 Agent 類型清單）寫到暫存檔，每行一個。這份清單用來辨識磁碟上找不到定義檔的內建項目。
2. 在目標專案的工作目錄執行 `agent-roster detect`。Claude Code 為預設環境，會列出插件、技能、子代理與指令。在 Codex 執行 `agent-roster detect --agent codex`，盤點使用者與專案 `.agents/skills` 的技能。不在 Git 專案內時，只檢查使用者層級。
3. 沿用同一執行環境，執行 `agent-roster audit --available <暫存檔>` 或 `agent-roster audit --agent codex --available <暫存檔>`。Claude Code 模式讀取 `CLAUDE.md`、專案 `AGENTS.md` 與 `.claude/skills` 的說明檔。Codex 模式讀取 `~/.codex/AGENTS.md`、專案 `AGENTS.md` 與 `.agents/skills` 的說明檔。兩種模式都會追蹤指令文件的 `@` 匯入。要額外納入的文件用 `--file <路徑>` 指定。
4. 回報 Codex 結果時，說明檔案盤點範圍是技能。Codex 模式不盤點插件，專案指令引用插件提供的技能時，只把執行環境目前實際列出的已啟用插件技能與子代理名稱寫進 `--available`，否則會誤報為 `missing`。這些名稱會被判為 `builtin`、不再核對是否存在，不可為了消除 `missing` 自行補上未列出的名稱。

## 2. 修正工作流

依 workflow-audit.md 逐項判讀 `audit` 結果，先排除誤判，再整理成下表：

| 類別 | 項目 | 位置（`檔案:行號`） | 判讀 | 建議修正 | 修正落點 |
| --- | --- | --- | --- | --- | --- |

依修正落點處理：

- **共用規範或共用技能**（例如團隊共用 repo 的 `AGENTS.md`、技能原始碼）：交給 `propose-workflow-rule` 提案。已安裝的技能副本只供讀取，不直接修改。
- **使用者私人指令**（例如 `~/.claude/CLAUDE.md`）與**專案指令**（例如 `<Git 根>/CLAUDE.md`）：提供修改差異，取得使用者同意後才寫入。
- **插件啟用狀態**：只說明要啟用或停用哪個插件及其影響，由使用者自行調整設定。

修正後重跑第 1 節的同一條 `agent-roster audit` 命令，沿用環境、掃描範圍與 `--available` 清單。確認已處理的項目消失，並列出刻意保留的項目及理由。

## 3. 選擇子代理

1. 確認寫入目標。Claude Code 的使用者層級為 `~/.claude/agents/`，專案層級為 `<Git 根>/.claude/agents/`。Codex 或無法確認子代理目錄格式的環境，只在對話中提供產生結果，不寫檔，並說明原因。
2. 從第 1 節的偵測結果確認可用能力：已啟用的插件、技能、MCP 工具名稱，以及插件自帶的子代理。插件已有同職責的子代理時，不重複產生。
3. 用 `agent-roster inspect <目的地目錄下所有 .md>` 讀取既有子代理的 `name` 與管理標記，分成本技能產生且未修改（`pristine`）、已修改（`modified`）及他人撰寫（`unmanaged`）三類。
4. 位於 Git 專案內時，依 project-probe.md 收集事實。不在 Git 專案內就略過專案層級範本。


依 catalog.md 判定每個範本是否適用，並寫出觸發依據，例如「已啟用 BDD 審核技能，且技能要求派獨立唯讀審核者」或「偵測到四個前端應用各自維護 services」。

- 觸發條件不成立的範本，列出略過理由。
- 範本需要的工具不存在時，從工具清單移除該工具。缺少核心能力時，略過該範本並說明。
- 已有同職責的子代理，或其他檔案已宣告相同 `name`（即使檔名不同），標為已有，不另建子代理，避免兩個檔案宣告同一個名稱。

## 4. 產生

依[產生與驗證](references/agent-generation.md)限定唯讀工具、排除機密與個資，依序執行 stamp、validate、status。驗證不過不得預覽。

## 5. 預覽與確認

在對話列出下表，附上每個 WouldInstall 檔案的完整內容，以及 WouldUpdate 與 Conflict 檔案的差異。

| 子代理 | 層級 | 目的地 | 狀態 | 觸發依據 | 採用的探測事實 |
| --- | --- | --- | --- | --- | --- |

| 狀態 | 條件 | 處理方式 |
| --- | --- | --- |
| WouldInstall | 目的地不存在 | 同意後建立 |
| Unchanged | 內容與候選相同 | 不寫入 |
| WouldUpdate | 目的地由同一範本的相同或較舊版本產生，且未經修改 | 同意後覆寫 |
| Newer | 目的地由同一範本的較新版本產生，且未經修改 | 不寫入，提醒使用者更新本技能 |
| Conflict | 目的地沒有管理標記、已被修改，或屬於不同範本 | 保留原檔，提供差異與合併建議 |

詢問使用者：「要建立或更新哪些子代理？（全部、指定名稱，或這次略過）」。取得明確同意前不寫入任何目的地。Conflict 項目必須由使用者針對該檔明確同意覆寫，才能寫入。

## 6. 寫入與驗證

1. 對使用者同意的每個候選檔執行 `agent-roster install <候選檔> <目的地>`。安裝器以暫存檔發布內容，首次建立需使用支援硬連結的檔案系統。它會拒絕同時安裝同一目的地、拒絕含連結的目的地路徑，並在取代既有檔案前再次核對原內容。只有使用者針對該檔同意覆寫 Conflict 或 Newer 時，才加 `--overwrite`。寫入後由使用者決定是否提交或推送。
2. 對每個目的地重跑 `agent-roster status` 與 `agent-roster validate`，結果都應為 Unchanged 與 PASS。
3. 專案層級的檔案會出現在 Git 狀態中，請使用者決定要提交給團隊，還是加入忽略清單。
4. 提醒使用者開新工作階段或重新載入後，新的子代理才會生效。

## 7. 接上工作流

新子代理不會被自動採用。寫入後重跑 `agent-roster audit`，新子代理會出現在「未接上」清單。依清單整理「哪個步驟派哪個子代理」的建議條文，並依範圍送出：

- 跨專案的派工規則，例如 SDD 實作者與審查者、BDD 審核者，交給 `propose-workflow-rule` 提案，不直接修改共用技能或本機技能副本。
- 專案層級的派工規則，例如後端變更加跑 backend-guard，提供可貼入專案 `CLAUDE.md` 或 `AGENTS.md` 的段落，取得同意後才寫入。

## 回報

依序列出：健檢摘要（各狀態引用數）、已修正與刻意保留的工作流項目、已建立、已更新、未變動、衝突保留與略過的子代理及理由、寫入的檔案（絕對路徑），以及接上工作流的待辦項目。

## 更新第三方插件引用

執行 update-refs 前讀[掃描範圍與限制](references/update-refs.md)，先預覽並取得寫入授權。

## 審查能力與會話時效

依[人選與實測格式](references/review-capabilities.md)核對當輪完整工具、獨立性、唯讀權限與逐項授權。缺證據維持待審，規劃不能取代審查。

## 進階健檢

在目標專案目錄以可信任的技能絕對路徑執行命令。若在其他目錄執行 compare，須指定 `--project <專案絕對路徑>`，否則預設查目前 Git 根目錄。

- [compare 雙端差異、來源與記憶](references/comparison.md)
- [報告、基準與趨勢](references/health-reports.md)
- [Hook 用途與跨端實測](references/hook-verification.md)
- [插件版本與升級](references/plugin-upgrade.md)
