// 在 Node 裡載入 js/game-data.js（它原本是給瀏覽器用的）。
const fs = require("fs");
const path = require("path");
const vm = require("vm");

module.exports = function loadData() {
  const file = path.join(__dirname, "..", "js", "game-data.js");
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(file, "utf8"), sandbox);
  // 轉成本環境的物件，避免跨環境比較時出錯
  return JSON.parse(JSON.stringify(sandbox.window.GAME_DATA));
};
