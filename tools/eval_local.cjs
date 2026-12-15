// 評估離線評分器（規則＋最近鄰）的準確率。
// 執行：node tools/eval_local.cjs
// 每一句都排除同一關的資料再評分（leave-one-scenario-out），避免直接查到答案。
const fs = require("fs");
const path = require("path");
const { createLocalJudge, buildCorpus } = require("./judge-local.cjs");

const dir = path.join(__dirname, "..", "dataset");
const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const data = {
  scenarios: fs.readdirSync(path.join(dir, "labeled")).sort().map((f) => read("labeled/" + f)),
  lexicon: read("baseline-lexicon.json"),
  tags: read("baseline-tags.json"),
};
const corpus = buildCorpus(data.scenarios);
const { judge } = createLocalJudge(data, { corpus });

const tiers = [10, 0, -10];
const matrix = {};
for (const t of tiers) matrix[t] = { 10: 0, 0: 0, "-10": 0 };
let correct = 0;
const byChapter = { 1: [0, 0], 2: [0, 0] };
const chapterOf = Object.fromEntries(data.scenarios.map((s) => [s.id, s.chapter]));

for (const item of corpus) {
  const r = judge(item.text, { excludeScenario: item.scenarioId });
  matrix[item.score][r.score] += 1;
  const ok = r.score === item.score;
  if (ok) correct += 1;
  byChapter[chapterOf[item.scenarioId]][0] += ok ? 1 : 0;
  byChapter[chapterOf[item.scenarioId]][1] += 1;
}

const pct = (a, b) => ((100 * a) / b).toFixed(1) + "%";
console.log(`離線評分器：${corpus.length} 句，準確率 ${pct(correct, corpus.length)}`);
console.log(`  第一章（讀空氣）${pct(...byChapter[1])}，第二章（滅火）${pct(...byChapter[2])}`);
console.log("\n混淆矩陣（列＝人工標註，欄＝評分器）");
console.log("人工\\評分     +10     0   -10");
for (const t of tiers) {
  const row = matrix[t];
  console.log(`${String(t).padStart(4)}       ${String(row[10]).padStart(4)}  ${String(row[0]).padStart(4)}  ${String(row[-10]).padStart(4)}`);
}
