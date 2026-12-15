/* 離線評分器：不需要網路，也是報告裡和 AI 比較的基準線。
 *
 * 方法：
 *   1. 內容過濾：出現辱罵詞直接判 -10。
 *   2. 最近鄰：把玩家的話切成「兩字一組」，和資料集裡所有標註過的回話比相似度，
 *      取最像的幾句做加權投票。
 *   3. 詞表：正面詞（道歉、同理、一起）加分，負面詞（隨便、你每次、公審）扣分。
 *   兩者加總後換算成 +10／0／-10。
 */
(function (root) {
  "use strict";

  const PUNCT = /[\s，。！？、；：「」『』（）()…～~!?,.;:"'　\-—]/g;

  function normalize(text) { return String(text || "").toLowerCase().replace(PUNCT, ""); }

  function bigrams(text) {
    const s = normalize(text);
    const grams = new Map();
    if (s.length === 1) grams.set(s, 1);
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      grams.set(g, (grams.get(g) || 0) + 1);
    }
    return grams;
  }

  function cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    for (const [g, v] of a) { na += v * v; if (b.has(g)) dot += v * b.get(g); }
    for (const v of b.values()) nb += v * v;
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  }

  /** 收集資料集裡所有不重複的標註回話 */
  function buildCorpus(scenarios) {
    const seen = new Set();
    const corpus = [];
    for (const sc of scenarios) {
      for (const node of Object.values(sc.nodes)) {
        for (const c of node.choices || []) {
          const key = sc.id + "|" + c.text;
          if (seen.has(key)) continue;
          seen.add(key);
          corpus.push({ scenarioId: sc.id, text: c.text, score: c.score, tag: c.tag, grams: bigrams(c.text) });
        }
      }
    }
    return corpus;
  }

  function countHits(text, words) {
    const t = String(text).toLowerCase();
    return words.filter((w) => t.includes(w.toLowerCase())).length;
  }

  const DEFAULT_TAG = { "10": "同理命名情緒", "0": "敷衍句點", "-10": "賭氣退出" };

  function createLocalJudge(data, opts) {
    opts = opts || {};
    const corpus = opts.corpus || buildCorpus(data.scenarios);
    const lex = data.lexicon;
    const tags = data.tags;
    const k = opts.k || 5;

    /**
     * 評分一句話。
     * @param {string} text 玩家的話
     * @param {object} [ctx] { excludeScenario: 評估時排除同一關，避免作弊 }
     */
    function judge(text, ctx) {
      ctx = ctx || {};
      const raw = String(text || "").trim();
      if (countHits(raw, lex.blocked) > 0) {
        return { score: -10, tag: "人身攻擊", reason: "出現辱罵字眼，對話會直接失控。", blocked: true, source: "local" };
      }
      const norm = normalize(raw);
      if (norm.length === 0 || (norm.length <= 3 && lex.flat.some((w) => normalize(w) === norm))) {
        return { score: 0, tag: "敷衍句點", reason: tags["敷衍句點"].reason, source: "local" };
      }

      // 最近鄰投票
      const g = bigrams(raw);
      const ranked = corpus
        .filter((c) => c.scenarioId !== ctx.excludeScenario && c.text !== ctx.excludeText)
        .map((c) => ({ c, sim: cosine(g, c.grams) }))
        .sort((a, b) => b.sim - a.sim)
        .slice(0, k);
      let wsum = 0, knn = 0;
      for (const r of ranked) { wsum += r.sim; knn += r.sim * r.c.score; }
      knn = wsum > 0 ? knn / wsum : 0;
      const confidence = ranked.length ? ranked[0].sim : 0;

      // 詞表
      const pos = countHits(raw, lex.positive);
      const neg = countHits(raw, lex.negative);
      const lexScore = Math.max(-3, Math.min(3, pos - neg));

      const total = knn * Math.min(1, confidence * 2) + lexScore * 3;
      // 門檻 2 是用 tools/eval_local.cjs 試出來的（k=5 時準確率最高）
      const score = total >= 2 ? 10 : total <= -2 ? -10 : 0;

      const sameTier = ranked.find((r) => r.c.score === score && r.sim > 0.15);
      const tag = sameTier ? sameTier.c.tag : DEFAULT_TAG[String(score)];
      return { score, tag, reason: tags[tag] ? tags[tag].reason : "", source: "local",
               debug: { knn: +knn.toFixed(2), lex: lexScore, nearest: ranked[0] ? ranked[0].c.text : "" } };
    }

    return { judge, corpus };
  }

  const LocalJudge = { createLocalJudge, buildCorpus, bigrams, cosine, normalize };
  root.LocalJudge = LocalJudge;
  if (typeof module !== "undefined" && module.exports) module.exports = LocalJudge;
})(typeof window !== "undefined" ? window : globalThis);
