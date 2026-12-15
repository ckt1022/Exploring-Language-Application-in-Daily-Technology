// 遊戲核心邏輯測試。執行：node tools/test_engine.cjs
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const read = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", f), "utf8"));
const E = require("../js/engine.js");
const config = read("config.json"), scenarios = read("scenarios.json"), tags = read("tags.json");

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log("✓", name); }
  catch (e) { console.error("✗", name, "\n  ", e.message); process.exitCode = 1; }
}
function play(scores) {
  const run = new E.Run(scenarios[0], config);
  for (const score of scores) { if (run.finished) break; run.applyTurn("x", { score, tag: "t", reply: "y" }); }
  return run;
}

test("開場 50 分，對方就已經在生氣", () => {
  assert.strictEqual(play([]).harmony, 50);
  assert.strictEqual(E.moodOf(config, 50).label, "正在生氣");
});
test("超過 65 立刻和好", () => {
  const run = play([10, 10, 10]);
  assert.deepStrictEqual([run.turn, run.harmony, run.ending], [2, 70, "good"]);
});
test("低於 35 立刻吵架", () => {
  const run = play([-10, -10, -10]);
  assert.deepStrictEqual([run.turn, run.harmony, run.ending], [2, 30, "fight"]);
});
test("剛好 65 或 35 還能繼續", () => {
  assert.strictEqual(play([10, 5]).finished, false);
  assert.strictEqual(play([-10, -5]).finished, false);
  assert.strictEqual(play([10, 5, 5]).ending, "good");
  assert.strictEqual(play([-10, -5, -5]).ending, "fight");
});
test("五回合結束還在中間是冷戰，停在分數線上也是", () => {
  assert.strictEqual(play([5, -5, 0, 5, -5]).ending, "cold");
  assert.strictEqual(play([10, 5, 0, 0, 0]).ending, "cold");
  assert.strictEqual(play([0, 0, 0, 0]).finished, false);
});
test("第五回合才超過分數線，算和好不算冷戰", () => assert.strictEqual(play([0, 0, 5, 10, 5]).ending, "good"));
test("45 以下亮警告，結束後不亮", () => {
  assert.ok(play([-5]).danger);
  assert.ok(!play([0]).danger);
  assert.ok(!play([-10, -10]).danger);
});
test("結束後不能再送出", () => assert.throws(() => play([10, 10]).applyTurn("x", { score: 0 })));
test("對話紀錄只有開場之後的訊息，且雙方交替", () => {
  assert.deepStrictEqual(play([5, 0]).history.map((h) => h.role), ["player", "partner", "player", "partner"]);
});
test("長句拆成多個泡泡，貼圖不會單獨拆出，內容不遺失", () => {
  const s = "你看！這就是馬尾的最佳案例，那個鬢鬚大概這樣，之前都找不到類似的範例！（比讚貼圖）";
  const parts = E.splitBubbles(s);
  assert.ok(parts.length > 1 && parts.at(-1).includes("範例！（比讚貼圖）"));
  for (const sc of scenarios) for (const l of [...sc.opening, ...sc.prelude.map((x) => x.text)]) {
    const p = E.splitBubbles(l);
    assert.ok(p.every((x) => x.length <= 45), sc.id);
    assert.strictEqual(p.join("").replace(/，/g, ""), l.replace(/，/g, ""), sc.id);
  }
});
test("每一關都是玩家先惹到對方，五個量級都有示範", () => {
  for (const sc of scenarios) {
    assert.strictEqual(sc.prelude.at(-1).from, "me", sc.id);
    assert.deepStrictEqual(sc.examples.map((e) => e.score), [10, 5, 0, -5, -10], sc.id);
    for (const e of sc.examples) assert.strictEqual(tags[e.tag].dir, Math.sign(e.score), sc.id + e.text);
  }
});
test("網頁資料檔不含只給 AI 看的欄位", () => {
  const box = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "js", "game-data.js"), "utf8"), box);
  for (const s of box.window.GAME_DATA.scenarios) assert.ok(!("facts" in s) && !("persona" in s) && s.need && s.truth);
});
console.log(`\n通過 ${passed} 項測試`);
