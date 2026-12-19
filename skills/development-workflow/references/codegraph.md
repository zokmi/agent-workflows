# 程式查詢

repo 根目錄存在 `.codegraph/` 時，先用 `codegraph_explore` 找符號、原始碼與呼叫路徑。MCP 缺少時試 `codegraph explore "<符號或問題>"`。工具或索引缺少時用 `rg`、語言伺服器及 Git 查閱，新增索引由使用者決定。

## Graphify

兩端先核對目前 Git 根目錄、分支與索引來源。已有 `graphify-out/graph.json` 時可用 Graphify 追文件與模組關係。兩種索引並存時優先用 CodeGraph 定位程式，再用 Graphify 查跨文件關係。不要把其他 worktree 的圖當作當前版本。

從可信任的專案根目錄執行。先以 `graphify --help` 確認本機版本提供的子命令。把示例名稱替換成索引中的實際節點。

```sh
graphify query "交接如何取得候選指紋" --graph graphify-out/graph.json --depth 2 --budget 1200
graphify explain "snapshot" --graph graphify-out/graph.json
graphify path "handoff" "snapshot" --graph graphify-out/graph.json
```

圖上的路徑只提供查找線索。以 `rg -n "snapshot|candidate" skills` 等原始碼搜尋、實際呼叫者、測試及 Git 差異交叉核對。查無路徑時檢查節點名稱與方向，必要時用 `--undirected` 探索關聯，不將反向關聯解讀成呼叫。若索引缺漏、過期或工具不可用，直接回到原始碼與文件並說明限制。未獲授權不建圖、不安裝 Hook、不傳送專案內容；查詢與輸出不得包含機密。
