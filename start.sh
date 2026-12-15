#!/usr/bin/env bash
# 一鍵啟動：開 AI 後端，並用 Windows 瀏覽器打開遊戲。
# 用法：bash start.sh          （啟動後端並打開遊戲）
#       bash start.sh --no-open（只啟動後端）
# 停止：在這個視窗按 Ctrl + C
set -e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT/server"

if [ ! -d node_modules ]; then
  echo "第一次執行，安裝後端套件中…"
  npm install --no-audit --no-fund
fi

if [ ! -f .dev.vars ]; then
  echo "⚠️  找不到 server/.dev.vars，AI 模式會無法使用。"
  echo "   請建立這個檔案，內容寫：GEMINI_API_KEY=你的金鑰"
fi

if [ "$1" != "--no-open" ]; then
  # 等後端啟動後再打開遊戲
  (
    for i in $(seq 1 60); do
      if curl -s http://localhost:8787/api/health >/dev/null 2>&1; then break; fi
      sleep 1
    done
    cd "$ROOT"
    if command -v explorer.exe >/dev/null 2>&1; then
      explorer.exe index.html
    else
      echo "請用瀏覽器打開：$ROOT/index.html"
    fi
    echo ""
    echo "✅ 遊戲已打開。要用 AI 自由對話，請在首頁「AI 後端設定」填入 http://localhost:8787"
    echo "   停止後端請按 Ctrl + C"
  ) &
fi

exec npx wrangler dev --port 8787
