# 健檢報告與差異

將 compare 的 JSON 透過標準輸入交給同一 CLI 的 `report - --format markdown`，或以 `report <本次檔案> --before <上次檔案> --format json` 比較。接受 compare JSON 及本工具輸出的 JSON、Markdown（須保留結尾資料區）。只讀本機授權檔案，報告保存於工作樹外。使用 --memory 時兩次須用相同家目錄、專案、清單來源、記憶選取和順序。工具核對插件清單來源、記憶數量和版本健檢對象，其他範圍須自行核對。

以平台、類別和短碼比對。current 表示單次快照，added、removed、changed、unchanged 分別為新增、未再出現、數量變化與持續。同名技能與插件計算來源數，Hook 依事件彙總註冊數，記憶依 memoryId 或舊模式的序號加上行號定位。未再出現可能源於掃描範圍或行號改變，仍須回原始健檢核實。短碼只供對照，報告仍屬私人資料。

## 多輪趨勢

```sh
node "<技能絕對路徑>/bin/agent-roster.mjs" trend first.json second.md latest.json --format markdown
```

按時間由早到晚提供 2 至 100 份 compare 或 report 快照。只接受無連結的本機一般檔，單份上限 4 MiB、合計 16 MiB，識別碼數乘以輪數最多一百萬。可用一次標準輸入 -，預設 JSON。使用同一版、相同來源範圍及實測條件，範圍碼不符會中止。順序和證據完整性須人工核對。第一輪作為基準，rounds 計算每輪不同短碼的存在、新增、持續、消失及復發數量。items 記錄各輪數量、連續存在輪數、復發次數及最後出現輪次。短碼消失不等於人工結案。僅在本機彙整，不自動保存檔案。

## 雙端差異與健檢基準

Claude Code 和 Codex 都使用同一個 compare。先讀 resourceGroups 的 differences 定位檔案類別，再用 impact 篩選檢查順序。scripts 包含執行腳本，permissions 包含執行位元及工具權限文字，workflow 涵蓋步驟、標題、必須事項及判定詞，documentation 和 resources 則表示文件及其他資源變動。標記可重疊，僅作靜態線索。確認實際行為仍須核對差異並用隔離資料實測。無法完整讀取的群組維持 unknown。

以 --execution-checks 加入本次觀測的 JSON 陣列，每端、名稱和模式各限一筆。模式為 host、script、manual 或 mcp，結果為 passed、failed、blocked 或 unknown。使用兩端當輪能力清單，檢查 MCP 時也列出工具完整名稱。

```json
[
  {"agent":"claude","name":"push-review","mode":"script","outcome":"passed"},
  {"agent":"codex","name":"push-review","mode":"host","outcome":"unknown"},
  {"agent":"codex","name":"delivery-review","mode":"manual","outcome":"passed"},
  {"agent":"codex","name":"mcp__demo__read","mode":"mcp","outcome":"blocked"}
]
```

```sh
node "<技能絕對路徑>/bin/agent-roster.mjs" compare --available codex.txt --claude-available claude.txt --execution-checks observations.json
```

execution 分列觀測與前置條件。listed 為完整名稱可見性，restricted 表示設定受限，unregistered 表示已知宿主用途缺少登記，unlisted 表示 MCP 名稱未列在提供的清單，unknown 表示沒有確認前置條件。缺席時先查清單範圍。這些資料不會授予審查資格或取代 --review-checks。直接執行腳本只記 script，宿主真正觸發的正反案例才交給 --hook-checks。

記憶掃描會略過常見元件、型別與布林常值，保留已知名稱、明示叫用、命名空間及斜線或錢號引用。overlap.manualOrigins 每組對應一行混合或人工重複規則。document 是本輪規則輸入序號，line 從 1 起算。以 scope、file 和 managed 核對專案覆寫或受管段落。匯入文件只標 import，報告不輸出規則正文。

baseline.analyzer 為分析規則版本。report 與 trend 區分家目錄、專案、記憶範圍、會話清單提供狀態、實測項目及插件清單與快取是否一致。變更範圍或從舊版升級時重新建立比較基準。cacheAligned 為 false 時先更新安裝清單再重掃，保留舊快照。相同範圍的結果變動仍能追蹤。

每個技能的 Markdown 分析上限為 4 MiB 及 100,000 個非空行，超限時資源比較回報 unknown。不同的 Hook 預期決策集合或技能 automatic／manual 測試模式須重建比較基準。
