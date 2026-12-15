# 別吵了！阻止吵架的對話小遊戲

科技語言應用期末專題。玩家面對一段快要吵起來的聊天，每句回話都會讓「和諧值」上升或下降，目標是讓吵架不要發生。

完整的設計理由與資料處理決定，請看 [專題計畫.md](專題計畫.md)。

## 馬上開始玩

直接用瀏覽器打開 `index.html` 就能玩，不需要安裝任何東西。

要用 AI 自由對話，執行一鍵啟動腳本。它會啟動後端，並用瀏覽器打開遊戲。

```bash
bash ~/nlp_project/start.sh
```

自由對話預設就是 AI 評分，不用手動設定。遊戲打開時會自動檢查後端，首頁會顯示「🟢 AI 已連線（Gemini）」。停止後端時，在終端機按 `Ctrl + C`。

自由對話一定要有 AI。玩家打的每一句話都不一樣，劇本的固定台詞接不上，所以：
- 後端沒有啟動時，自由對話的關卡會被停用，畫面會說明怎麼啟動。
- AI 某一回合沒有回應時，會自動重試一次；還是失敗，訊息會放回輸入框，這一回合不算數，請玩家重送。
- 故事模式和自選關卡是固定選項，不需要 AI。

| 模式 | 說明 |
|---|---|
| 故事模式 | 第一章抽 2 關、第二章抽 3 關，共 3 顆愛心，吵架一次扣一顆 |
| 自選關卡 | 15 關任選，固定三選一 |
| 自由對話 | 玩家自己打字，由 AI（預設 Gemini）評分並扮演對方。需要先啟動 AI 後端 |

計分規則（固定選項：故事模式、自選關卡）：
- 每關從和諧值 50 開始，每句回話 +10、0 或 -10。
- 三回合後，60 以上和好，40 到 50 冷戰，30 以下吵架。
- 最後一句要接得好（+10）才算和好；最後一句沒接好，總分再高也只算冷戰。

計分規則（自由對話：AI 評分）：
- 每關從和諧值 50 開始，AI 依五個量級評分：+10 明顯降溫、+5 稍微降溫、0 持平、-5 稍微升溫、-10 明顯升溫。
- 和諧值超過 65 就和好、低於 35 就吵架，都會立刻結束。剛好 65 或 35 還能繼續。
- 五回合打完還在 35 到 65 之間（含 35 和 65），判冷戰。和諧值掉到 45 以下會亮警告。
- 這些數字在 `tools/build_data.py` 的 `CONFIG["free"]` 裡調整。
- 自由對話最多 5 回合，到 80 提早和好，掉到 20 提早吵架。

## 專案結構

```
index.html            網頁本體（單一頁面）
css/style.css         樣式，支援深色模式與手機
js/game-data.js       打包好的資料（自動產生，不要手改）
js/engine.js          遊戲邏輯：計分、結局、故事模式抽關、自由對話回合
js/judge-local.js     離線評分器：規則加最近鄰（只用在評估，當作和 AI 比較的基準線）
js/app.js             畫面與流程
data/scenarios/       15 個關卡的 JSON（自動產生）
data/config.json      門檻、回合數、愛心數（自動產生）
data/tags.json        20 個策略標籤、預設理由、語用學概念（自動產生）
data/lexicon.json     離線評分與內容過濾的詞表（自動產生）
server/               自由對話版的 AI 後端（Cloudflare Worker）
tools/                資料產生、檢查、測試、評估腳本
```

## 修改台詞或分數

所有資料只有一個來源：`tools/build_data.py`。改完之後執行下面三行，確認沒有壞掉。

```bash
python3 tools/build_data.py     # 重新產生 data/ 和 js/game-data.js
python3 tools/validate.py       # 檢查格式：分數組合、標籤、節點連結
python3 tools/walk_paths.py     # 走完全部路徑，檢查結局分布
```

門檻和回合數在同一個檔案最上方的 `CONFIG` 裡調整。

## 測試

```bash
node tools/test_engine.cjs      # 遊戲邏輯測試，共 15 項
node tools/eval_local.cjs       # 離線評分器的準確率
```

目前的結果：

| 項目 | 結果 |
|---|---|
| 資料格式檢查 | 15 個關卡，0 個錯誤 |
| 路徑窮舉 | 405 條路徑：和好 90、冷戰 255、吵架 60，沒有死路 |
| 遊戲邏輯測試 | 19 項全部通過 |
| 離線評分器準確率 | 343 句中 60.3%，隨機猜約 33% |

離線評分器評估時會排除同一關的資料，避免直接查到答案。

## 自由對話版：接上 AI 後端

後端是一支 Cloudflare Worker，負責保管 API 金鑰、呼叫模型、過濾辱罵內容、限制呼叫次數。前端不會接觸到金鑰。預設使用 Gemini，也可以切換成 Claude。

**本機測試**
1. 金鑰已經放在 `server/.dev.vars`，這個檔案在 `.gitignore` 裡，不會被上傳。
2. 啟動後端：

   ```bash
   cd server
   npm install
   npx wrangler dev
   ```

3. 打開 `index.html`，首頁會自動顯示「🟢 AI 已連線（Gemini）」。遊戲預設連 `http://localhost:8787`，不用手動設定。

**部署到網路上**

```bash
cd server
npx wrangler login
npx wrangler secret put GEMINI_API_KEY   # 貼上 Gemini 金鑰
npx wrangler deploy
```

部署完成會得到一個網址。把 `tools/build_data.py` 裡 `CONFIG` 的 `apiBase` 改成這個網址，再執行 `python3 tools/build_data.py`，所有玩家打開網頁就會自動連到它。只想自己測試的話，也可以在遊戲首頁的「AI 後端設定」貼上網址。

**模型設定**在 `server/wrangler.toml`：
- `PROVIDER` 決定用 `gemini` 還是 `claude`。
- 評分和扮演對方各有一份 Gemini 模型清單，前一個忙碌、逾時、額度用完或出錯時自動換下一個。每個模型最多等 15 秒。
- 清單順序依 2026-12-10 實測排列，`gemini-3.5-flash-lite` 回覆最通順，排第一。
- 實測每回合大多 3 到 5 秒；遇到模型忙碌、需要換備用模型時，約 10 到 20 秒。
- 這把金鑰是免費額度。測試期間 `gemini-3.5-flash` 的額度已經用完，所以排在最後。額度通常每天重置。
- 改用 Claude 時，把 `PROVIDER` 改成 `claude`，並設定 `ANTHROPIC_API_KEY`。Claude 預設用 `claude-opus-5-5`，並開啟伺服器端的備援模型機制。
- 後端連不上或出錯時，遊戲會自動改用離線評分，不會中斷。

**背景事實**：每一關的 JSON 都有 `facts` 欄位，例如「中的是兩百元的小獎，打算請你吃早午餐」。玩家看不到，只給 AI 參考，讓 AI 被問到細節時能照事實回答、不會亂編。要改請改 `tools/build_data.py` 裡各關的 `facts`。

**提示詞**在 `server/prompts.json`。後端和評估腳本共用這一份，所以評估結果反映的就是遊戲裡的評分員。

## 報告用：AI 評分和人工標註的一致率

```bash
python3 tools/eval_judge.py                     # 預覽提示詞，不呼叫 API
python3 tools/eval_judge.py --run --limit 20    # 先試 20 句
python3 tools/eval_judge.py --run               # 全部 343 句，不給範例
python3 tools/eval_judge.py --run --mode loo    # 給同一回合另外兩個選項當範例
python3 tools/eval_judge.py --run --provider claude   # 改用 Claude（需 pip install -r tools/requirements.txt）
```

Gemini 的金鑰會自動從 `server/.dev.vars` 讀取。人工標註只有 -10、0、+10 三種，AI 會給五個量級，所以報表主要看「方向準確率」：降溫、持平、升溫有沒有判對（+5 算降溫、-5 算升溫）。另外會印出分數完全相同的比例、AI 給 ±5 的比例，以及 3×5 的混淆矩陣。逐句結果存在 `tools/results/`。可以直接拿來和離線評分器的 60.3% 比較。

已試跑的結果：改成五個量級後，試跑前 8 句（都屬於第一章），方向準確率 75%，其中 AI 給 ±5 的比例 62.5%。樣本太少，不能代表整體，請跑完全部 343 句再寫進報告。

## 部署成公開網頁

把整個資料夾推上 GitHub，在儲存庫設定裡開啟 GitHub Pages，選 main 分支的根目錄即可。`server/node_modules/` 已經寫在 `.gitignore`，不會被上傳。

## 已知限制

- 後端的限流是每個 Worker 執行個體各自計數，只能擋住一般的濫用。
- AI 評分只試跑過 20 句，完整的準確率要執行上面的評估腳本。
- 附錄 A 新增的 126 組第三回合台詞是補寫的，建議組員校對語氣。
