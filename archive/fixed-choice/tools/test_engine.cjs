// 遊戲核心邏輯測試。執行：node tools/test_engine.cjs
const assert = require("assert");
const loadData = require("./load-data.cjs");
const Engine = require("../js/engine.js");
const { createLocalJudge } = require("../js/judge-local.js");

const data = loadData();
const { config, scenarios } = data;
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log("✓", name); }
  catch (e) { console.error("✗", name, "\n  ", e.message); process.exitCode = 1; }
}

function seeded(seed) {
  return () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
}

function play(sc, pickFn, rng) {
  const run = new Engine.LevelRun(sc, config, rng || seeded(7));
  while (!run.finished) run.choose(pickFn(run.choices()));
  return run;
}

test("每關全選 +10 都是和好結局，和諧值 80", () => {
  for (const sc of scenarios) {
    const run = play(sc, (cs) => cs.find((c) => c.score === 10));
    assert.strictEqual(run.ending, "good", sc.id);
    assert.strictEqual(run.harmony, 80, sc.id);
  }
});

test("每關全選 -10 都是吵架結局，和諧值 20", () => {
  for (const sc of scenarios) {
    const run = play(sc, (cs) => cs.find((c) => c.score === -10));
    assert.strictEqual(run.ending, "fight", sc.id);
    assert.strictEqual(run.harmony, 20, sc.id);
  }
});

test("先錯一次、後面都對，可以和好（路線 A 救得回來）", () => {
  for (const sc of scenarios) {
    let first = true;
    const run = play(sc, (cs) => {
      const pick = cs.find((c) => c.score === (first ? -10 : 10));
      first = false;
      return pick;
    });
    assert.strictEqual(run.harmony, 60, sc.id);
    assert.strictEqual(run.ending, "good", sc.id);
  }
});

test("總分 60 以上但最後一句沒接好，只算冷戰", () => {
  for (const sc of scenarios) {
    for (const plan of [[10, 10, -10], [10, 10, 0], [10, 0, 0]]) {
      let i = 0;
      const run = play(sc, (cs) => { const want = plan[i++]; return cs.find((c) => c.score === want); });
      assert.ok(run.harmony >= 60, sc.id);
      assert.strictEqual(run.ending, "cold", sc.id + " " + plan);
      assert.ok(run.endingNote.length > 0);
    }
  }
});

test("連錯兩次會亮紅燈", () => {
  const run = new Engine.LevelRun(scenarios[0], config, seeded(3));
  run.choose(run.choices().find((c) => c.score === -10));
  run.choose(run.choices().find((c) => c.score === -10));
  assert.strictEqual(run.harmony, 30);
  assert.ok(run.danger);
  assert.ok(!run.finished);
});

test("隨機玩 500 次，每次都剛好三步結束", () => {
  const rng = seeded(42);
  for (let i = 0; i < 500; i++) {
    const sc = scenarios[Math.floor(rng() * scenarios.length)];
    const run = play(sc, (cs) => cs[Math.floor(rng() * cs.length)], rng);
    assert.strictEqual(run.steps.length, 3);
    assert.ok(["good", "cold", "fight"].includes(run.ending));
  }
});

test("同一個節點內選項順序固定，且三個都在", () => {
  const run = new Engine.LevelRun(scenarios[9], config, seeded(5));
  const a = run.choices();
  assert.strictEqual(a, run.choices());
  assert.deepStrictEqual(a.map((c) => c.score).sort(), [-10, 0, 10]);
});

test("對話類關卡的候選回覆會挑其中一組", () => {
  const sc = scenarios.find((s) => s.id === "d05");
  const node = sc.nodes.end_p10;
  const picked = Engine.partnerLines(node, () => 0.99);
  assert.deepStrictEqual(picked, node.partner_pool[1]);
});

test("最佳路線三步、全部 +10", () => {
  for (const sc of scenarios) {
    const bp = Engine.bestPath(sc);
    assert.strictEqual(bp.steps.length, 3, sc.id);
    assert.ok(bp.steps.every((s) => s.choice.score === 10), sc.id);
  }
});

test("故事模式抽 2 + 3 關，不重複，依難度排序", () => {
  for (let seed = 1; seed < 30; seed++) {
    const q = Engine.pickStory(scenarios, config, seeded(seed));
    assert.strictEqual(q.length, 5);
    assert.strictEqual(new Set(q.map((s) => s.id)).size, 5);
    assert.deepStrictEqual(q.map((s) => s.chapter), [1, 1, 2, 2, 2]);
    assert.ok(q[0].difficulty <= q[1].difficulty);
  }
});

test("自由對話：連續兩次 +10 到 70，超過 65，第 2 回合就和好", () => {
  const run = new Engine.FreeRun(scenarios[10], config);
  run.applyTurn("對不起", { score: 10, tag: "道歉承擔" });
  assert.ok(!run.finished);
  run.applyTurn("我陪你", { score: 10, tag: "具體提議補償" });
  assert.ok(run.finished);
  assert.strictEqual(run.ending, "good");
  assert.strictEqual(run.turn, 2);
});

test("自由對話：剛好 65 或 35 還能繼續，超過才結束", () => {
  const up = new Engine.FreeRun(scenarios[10], config);
  [5, 5, 5].forEach((s) => up.applyTurn("x", { score: s, tag: "t" }));
  assert.strictEqual(up.harmony, 65);
  assert.ok(!up.finished, "65 還不該結束");
  up.applyTurn("x", { score: 5, tag: "t" });
  assert.strictEqual(up.harmony, 70);
  assert.strictEqual(up.ending, "good");

  const down = new Engine.FreeRun(scenarios[10], config);
  [-10, -5].forEach((s) => down.applyTurn("x", { score: s, tag: "t" }));
  assert.strictEqual(down.harmony, 35);
  assert.ok(!down.finished, "35 還不該結束");
  down.applyTurn("x", { score: -5, tag: "t" });
  assert.strictEqual(down.harmony, 30);
  assert.strictEqual(down.ending, "fight");
});

test("自由對話：五回合停在分數線上也算冷戰", () => {
  const run = new Engine.FreeRun(scenarios[10], config);
  [10, 5, 0, 0, 0].forEach((s) => run.applyTurn("x", { score: s, tag: "t" }));
  assert.strictEqual(run.harmony, 65);
  assert.strictEqual(run.ending, "cold");
});

test("自由對話：五回合都沒超過分數線就是冷戰，和諧值 45 以下亮警告", () => {
  const run = new Engine.FreeRun(scenarios[10], config);
  [5, -10, -5, 10, -5].forEach((s, i) => {
    run.applyTurn("x", { score: s, tag: "t" });
    if (i === 2) assert.ok(run.danger, "40 應該亮警告");
  });
  assert.strictEqual(run.turn, 5);
  assert.strictEqual(run.harmony, 45);
  assert.strictEqual(run.ending, "cold");
  assert.ok(run.endingNote.includes("疙瘩"));
});

test("自由對話：AI 給 +5／-5 時，提示游標走同方向的劇本選項", () => {
  const sc = scenarios.find((s) => s.id === "s01");
  const run = new Engine.FreeRun(sc, config);
  run.applyTurn("x", { score: 5, tag: "t" });
  assert.strictEqual(run.cursor, "C");
  run.applyTurn("x", { score: -5, tag: "t" });
  assert.strictEqual(run.cursor, "C1");
  assert.strictEqual(run.examples().length, 3);
});

test("離線評分器：辱罵被擋、道歉加分、嘲諷扣分、單字敷衍持平", () => {
  const { judge } = createLocalJudge(data);
  assert.strictEqual(judge("你是智障嗎").blocked, true);
  assert.strictEqual(judge("對不起，是我不好，我們一起想辦法好不好？").score, 10);
  assert.strictEqual(judge("隨便你，你每次都這樣，去發文公審啊").score, -10);
  assert.strictEqual(judge("嗯").score, 0);
});

test("每種分級都有離線回覆可用", () => {
  for (const sc of scenarios) {
    const pools = Engine.partnerPoolByTier(sc);
    for (const k of ["10", "0", "-10"]) assert.ok(pools[k].length > 0, sc.id + " " + k);
  }
});

test("自由對話：離線回覆在劇本範圍內接劇本台詞，超出後回傳 null", () => {
  const sc = scenarios.find((s) => s.id === "s01");
  const run = new Engine.FreeRun(sc, config);
  assert.deepStrictEqual(run.scriptedReply(10, () => 0), sc.nodes.C.partner);
  run.applyTurn("x", { score: 10, tag: "t" });
  assert.deepStrictEqual(run.scriptedReply(-10, () => 0), sc.nodes.C1.partner);
  run.applyTurn("x", { score: -10, tag: "t" });
  assert.deepStrictEqual(run.scriptedReply(0, () => 0), sc.nodes.C1_end2.partner);
  run.applyTurn("x", { score: 0, tag: "t" });
  assert.strictEqual(run.scriptedReply(0), null);
});

test("長句會拆成多個泡泡，貼圖不會被單獨拆出", () => {
  const long = "約會時間你跟朋友約打球，那是你的輕鬆自在，但建立在不尊重他人的前提下。你不尊重我的感受，還告訴我你想要屬於你自己的輕鬆自在，過份了。";
  assert.strictEqual(Engine.splitBubbles(long).length, 2);
  const withSticker = "你看！這就是馬尾的最佳案例，那個鬢鬚大概這樣，之前都找不到類似的範例！（比讚貼圖）";
  const parts = Engine.splitBubbles(withSticker);
  assert.ok(parts[parts.length - 1].includes("範例！（比讚貼圖）"));
  assert.deepStrictEqual(Engine.splitBubbles("短句。"), ["短句。"]);
});

test("自由對話一開始就帶有前情對話", () => {
  const sc = scenarios.find((s) => s.id === "s07");
  const run = new Engine.FreeRun(sc, config);
  assert.strictEqual(run.history.length, 3);
  assert.strictEqual(run.history[2].role, "player");
});

console.log(`\n通過 ${passed} 項測試`);
