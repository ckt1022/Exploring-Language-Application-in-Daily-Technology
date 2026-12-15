/* 遊戲核心邏輯：不碰畫面，瀏覽器與 Node 都能使用。 */
(function (root) {
  "use strict";

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function shuffle(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  /**
   * 判定結局：good / cold / fight。
   * 總分決定大方向，但最後一句沒接好（不是 +10）時，最多只算冷戰：
   * 對方最後一句話如果是冷淡或不高興的，畫面不能顯示和好。
   */
  function endingOf(config, harmony, lastScore) {
    const e = config.endings;
    let ending = harmony >= e.good.min ? "good" : harmony >= e.cold.min ? "cold" : "fight";
    if (ending === "good" && lastScore != null && lastScore < 10) ending = "cold";
    return ending;
  }

  /** 結局被「最後一句」降級時的說明 */
  function endingNote(config, harmony, lastScore, ending) {
    if (ending === "cold" && harmony >= config.endings.good.min && lastScore < 10) {
      return "總分有到和好的標準，但最後一句沒有接好，對方心裡還有疙瘩，所以只算冷戰。";
    }
    return "";
  }

  /**
   * 把太長的一句話拆成好幾個泡泡，像真人連發訊息。
   * 在句號、問號、驚嘆號、刪節號後面拆；貼圖和太短的片段併回前一句。
   */
  function splitBubbles(line, maxLen) {
    maxLen = maxLen || 30;
    if (line.length <= maxLen) return [line];
    const parts = [];
    let cur = "";
    for (let i = 0; i < line.length; i++) {
      const ch = line[i], next = line[i + 1] || "";
      cur += ch;
      const isEnd = "。！？!?".includes(ch) || (ch === "…" && line[i - 1] === "…");
      if (isEnd && next && !"。！？!?…）」』～~".includes(next) && cur.length >= 8) {
        parts.push(cur);
        cur = "";
      }
    }
    if (cur) parts.push(cur);
    const merged = [];
    for (const part of parts) {
      const bare = part.replace(/（[^（）]*）/g, "").trim();
      if (merged.length && bare.length < 5) merged[merged.length - 1] += part;
      else merged.push(part);
    }
    // 還是太長的句子，在逗號處再切開（泡泡尾端不留逗號）
    const out = [];
    for (const part of merged) {
      if (part.length <= 36) { out.push(part); continue; }
      const pieces = part.split(/(?<=，)/);
      let buf = "";
      for (const piece of pieces) {
        if (buf.length >= 14 && buf.length + piece.length > 26) { out.push(buf.replace(/，$/, "")); buf = ""; }
        buf += piece;
      }
      if (buf) out.push(buf);
    }
    return out;
  }

  /** 取得節點的對方台詞；有候選組時隨機挑一組 */
  function partnerLines(node, rng) {
    if (node.partner_pool) return node.partner_pool[Math.floor(rng() * node.partner_pool.length)];
    return node.partner || [];
  }

  /** 固定選項版：一關的進行狀態 */
  class LevelRun {
    constructor(scenario, config, rng) {
      this.scenario = scenario;
      this.config = config;
      this.rng = rng || Math.random;
      this.harmony = config.startHarmony;
      this.nodeId = scenario.start;
      this.steps = [];
      this.finished = false;
      this.ending = null;
      this._order = null;
    }
    get node() { return this.scenario.nodes[this.nodeId]; }
    /** 目前節點的對方台詞 */
    partner() { return partnerLines(this.node, this.rng); }
    /** 目前可選的選項（順序已打亂，同一個節點內固定） */
    choices() {
      if (!this.node.choices) return [];
      if (!this._order) this._order = shuffle(this.node.choices, this.rng);
      return this._order;
    }
    /** 選擇一個選項（傳入 choices() 回傳的物件） */
    choose(choice) {
      if (this.finished) throw new Error("這一關已經結束");
      if (!this.node.choices.includes(choice)) throw new Error("選項不屬於目前節點");
      const before = this.harmony;
      this.harmony = clamp(before + choice.score, this.config.minHarmony, this.config.maxHarmony);
      this.steps.push({ nodeId: this.nodeId, choice, before, after: this.harmony });
      this.nodeId = choice.next;
      this._order = null;
      if (this.node.ending) {
        this.finished = true;
        this.ending = endingOf(this.config, this.harmony, choice.score);
        this.endingNote = endingNote(this.config, this.harmony, choice.score, this.ending);
      }
      return { harmony: this.harmony, finished: this.finished, ending: this.ending };
    }
    get danger() { return this.harmony <= this.config.dangerHarmony; }
  }

  /** 每一步都選最高分的路線，給復盤畫面用 */
  function bestPath(scenario) {
    const path = [];
    let id = scenario.start;
    while (scenario.nodes[id] && !scenario.nodes[id].ending) {
      const node = scenario.nodes[id];
      const best = node.choices.reduce((a, b) => (b.score > a.score ? b : a));
      path.push({ partner: node.partner || node.partner_pool[0], choice: best });
      id = best.next;
    }
    const end = scenario.nodes[id];
    return { steps: path, ending: end ? (end.partner || end.partner_pool[0]) : [] };
  }

  /** 故事模式：每章各抽幾關 */
  function pickStory(scenarios, config, rng) {
    rng = rng || Math.random;
    const ch1 = shuffle(scenarios.filter((s) => s.chapter === 1), rng).slice(0, config.story.chapter1Levels);
    const ch2 = shuffle(scenarios.filter((s) => s.chapter === 2), rng).slice(0, config.story.chapter2Levels);
    ch1.sort((a, b) => a.difficulty - b.difficulty);
    ch2.sort((a, b) => a.difficulty - b.difficulty);
    return ch1.concat(ch2);
  }

  /** 分數的方向：正、零、負（劇本只有三種分數，自由對話有五種） */
  function signKey(score) { return score > 0 ? "10" : score < 0 ? "-10" : "0"; }

  /** 每種分級可用的對方台詞，給自由對話版使用；endingsOnly 只收結局台詞 */
  function partnerPoolByTier(scenario, endingsOnly) {
    const pools = { "10": [], "0": [], "-10": [] };
    for (const node of Object.values(scenario.nodes)) {
      for (const c of node.choices || []) {
        const target = scenario.nodes[c.next];
        if (endingsOnly && !target.ending) continue;
        const groups = target.partner_pool || [target.partner];
        for (const g of groups) {
          const line = g.join("");
          if (!pools[signKey(c.score)].includes(line)) pools[signKey(c.score)].push(line);
        }
      }
    }
    return pools;
  }

  /** 自由對話版：一關的進行狀態 */
  class FreeRun {
    constructor(scenario, config) {
      this.scenario = scenario;
      this.config = config;
      this.harmony = config.startHarmony;
      this.turn = 0;
      // 前情對話也放進對話紀錄，讓 AI 知道來龍去脈
      this.history = (scenario.prelude || [])
        .filter((l) => l.from !== "system")
        .map((l) => ({
          role: l.from === "me" ? "player" : "partner",
          text: l.text.startsWith("[圖片]") ? "（傳了圖片：" + l.text.slice(4) + "）" : l.text,
        }));
      this.steps = [];
      this.cursor = scenario.start; // 資料集裡對應的節點，用來給提示與評分範例
      this.finished = false;
      this.ending = null;
      this.calls = 0;
    }
    get maxTurns() { return this.config.free.maxTurns; }
    /** 目前回合在資料集裡對應的三個標註選項；超出資料集時回傳空陣列 */
    examples() {
      const node = this.cursor && this.scenario.nodes[this.cursor];
      return node && node.choices ? node.choices : [];
    }
    /** 劇本裡同方向選項之後，對方說的話；超出劇本時回傳 null */
    scriptedReply(score, rng) {
      const match = this.examples().find((c) => signKey(c.score) === signKey(score));
      return match ? partnerLines(this.scenario.nodes[match.next], rng || Math.random) : null;
    }
    addPartner(lines) { for (const l of lines) this.history.push({ role: "partner", text: l }); }
    /** 套用一回合的評分結果 */
    applyTurn(message, judged) {
      this.turn += 1;
      this.history.push({ role: "player", text: message });
      const before = this.harmony;
      this.harmony = clamp(before + judged.score, this.config.minHarmony, this.config.maxHarmony);
      this.steps.push({ text: message, before, after: this.harmony, ...judged });
      // 資料集游標：走向同方向的選項（AI 給 +5 時走 +10 那條，給 -5 時走 -10 那條）
      const ex = this.examples();
      const match = ex.find((c) => signKey(c.score) === signKey(judged.score));
      this.cursor = match ? match.next : null;
      if (this.cursor && this.scenario.nodes[this.cursor].ending) this.cursor = null;
      // 分數線：超過 65 或低於 35 才結束；剛好 65、35 還能繼續
      const f = this.config.free;
      if (this.harmony > f.goodLine) this.finish("good");
      else if (this.harmony < f.fightLine) this.finish("fight");
      else if (this.turn >= f.maxTurns) this.finish("cold");
      return { harmony: this.harmony, finished: this.finished };
    }
    finish(ending) {
      const f = this.config.free;
      this.finished = true;
      this.ending = ending;
      this.endingNote = ending === "good" ? `第 ${this.turn} 回合和諧值超過 ${f.goodLine}，提早和好！`
        : ending === "fight" ? `第 ${this.turn} 回合和諧值低於 ${f.fightLine}，吵起來了。`
        : `${f.maxTurns} 回合結束時，和諧值還在 ${f.fightLine} 到 ${f.goodLine} 之間：沒吵起來，但心裡還有疙瘩。`;
    }
    get danger() { return this.harmony <= this.config.free.dangerLine; }
  }

  const Engine = { clamp, shuffle, signKey, endingOf, endingNote, splitBubbles, partnerLines, LevelRun, FreeRun, bestPath, pickStory, partnerPoolByTier };
  root.Engine = Engine;
  if (typeof module !== "undefined" && module.exports) module.exports = Engine;
})(typeof window !== "undefined" ? window : globalThis);
