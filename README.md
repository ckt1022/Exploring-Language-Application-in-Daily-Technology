# 別吵了！

科技語言應用期末專題。你惹另一半生氣了，用自己的話在五回合內讓對方消氣。AI 扮演生氣的另一半，並為你的每句話評分。

## 開始玩

```bash
bash ~/nlp_project/start.sh
```

腳本會啟動 AI 後端並打開遊戲。首頁顯示「🟢 AI 已連線」就可以選關。停止時在終端機按 `Ctrl + C`。

## 規則

- **角色**：玩家是要減少衝突的一方，開場前已經說錯話或做錯事。對方是比較生氣的一方。
- **評分**：+10 明顯降溫、+5 稍微降溫、0 持平、-5 稍微升溫、-10 明顯升溫。以對方聽到的感受為準。
- **結束**：和諧值從 50 開始，超過 65 和好、低於 35 吵架，都立刻結束。剛好 65 或 35 還能繼續。五回合後還在中間是冷戰。
- **提示**：每關三個，按 💡 逐一顯示。

## 專案結構

```
index.html  css/  js/     網頁。js/game-data.js 是自動產生的
data/                     關卡、設定、標籤（自動產生）
server/worker.js          AI 後端（Cloudflare Worker）
server/prompts.json       評分員與對方的提示詞
tools/build_data.py       關卡資料的唯一來源
dataset/labeled/          原始劇本的 342 句標註，報告評估用
archive/fixed-choice/     舊的固定選項版，打開裡面的 index.html 仍可玩故事模式與自選關卡
```

## 修改關卡

改 `tools/build_data.py`，每個欄位的用途寫在檔案開頭。改完執行：

```bash
python3 tools/build_data.py     # 重新產生資料
python3 tools/validate.py       # 檢查格式與角色立場
node tools/test_engine.cjs      # 遊戲邏輯測試
```

寫給 AI 看的欄位（`persona`、`facts`、`unknown`、`need`）一律用「玩家／對方」，不要寫「你」，否則 AI 會搞混自己是誰。對方還不知道的事要放在 `unknown`，不然 AI 會提前說溜嘴。

## AI 後端

- 金鑰放在 `server/.dev.vars`（`GEMINI_API_KEY=...`），已排除在版本控制外。
- 模型清單在 `server/wrangler.toml`，前一個忙碌時自動換下一個。`PROVIDER` 改成 `claude` 可換用 Claude，需設定 `ANTHROPIC_API_KEY`。
- 每回合呼叫兩次模型，一次評分、一次回話。實測中位數約 2 秒。
- Gemini 免費額度有每分鐘與每日上限。撞到每分鐘上限時遊戲會自動等待重送；每日額度用完要等重置。

部署到網路：

```bash
cd server
npx wrangler login
npx wrangler secret put GEMINI_API_KEY
npx wrangler deploy
```

把得到的網址填進 `tools/build_data.py` 的 `apiBase` 並重新產生資料，再把專案推上 GitHub、開啟 GitHub Pages。公開前請把 `wrangler.toml` 的 `ALLOWED_ORIGIN` 改成你的網頁網址，避免別人盜用額度。

## 報告用：評估 AI 評分員

```bash
python3 tools/eval_judge.py                   # 預覽提示詞，不呼叫 API
python3 tools/eval_judge.py --run             # 新關卡 75 句，五個量級
python3 tools/eval_judge.py --run --set old   # 原始劇本 342 句，三個量級
node tools/eval_local.cjs                     # 基準線：不用 AI 的評分器，64.3%
```

- 新關卡 75 句的分數是初步標註，寫進報告前要由組員獨立標註確認。
- 原始劇本有些關卡的對方當時並沒有生氣，和現在的前提不同，解讀結果時要說明。
