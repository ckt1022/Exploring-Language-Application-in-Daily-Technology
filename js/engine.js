/* 遊戲核心邏輯：不碰畫面，瀏覽器與 Node 都能使用。 */
(function (root) {
  "use strict";

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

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
      if (isEnd && next && !"。！？!?…）」』～~".includes(next) && cur.length >= 8) { parts.push(cur); cur = ""; }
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
      let buf = "";
      for (const piece of part.split(/(?<=，)/)) {
        if (buf.length >= 14 && buf.length + piece.length > 26) { out.push(buf.replace(/，$/, "")); buf = ""; }
        buf += piece;
      }
      if (buf) out.push(buf);
    }
    return out.map((s) => s.trim());
  }

  /** 對方現在的心情。開場（50）就已經在生氣。 */
  function moodOf(config, h) {
    if (h > config.goodLine) return { emoji: "😊", label: "消氣了" };
    if (h >= 60) return { emoji: "😌", label: "快消氣了" };
    if (h >= 55) return { emoji: "😒", label: "氣消了一點" };
    if (h >= 50) return { emoji: "😠", label: "正在生氣" };
    if (h >= config.fightLine) return { emoji: "😡", label: "越來越火大" };
    return { emoji: "🤬", label: "氣炸了" };
  }

  /** 超過 goodLine 和好、低於 fightLine 吵架；剛好等於分數線還能繼續；回合用完是冷戰。 */
  function outcomeOf(config, harmony, turn) {
    if (harmony > config.goodLine) return "good";
    if (harmony < config.fightLine) return "fight";
    return turn >= config.maxTurns ? "cold" : "continue";
  }

  /** 一關的進行狀態 */
  class Run {
    constructor(scenario, config) {
      this.scenario = scenario;
      this.config = config;
      this.harmony = config.startHarmony;
      this.turn = 0;
      this.steps = [];
      this.finished = false;
      this.ending = null;
      // 只記錄開場之後的對話；前情與開場由後端依關卡編號補上
      this.history = [];
    }
    applyTurn(message, judged) {
      if (this.finished) throw new Error("這一關已經結束");
      const before = this.harmony;
      this.turn += 1;
      this.harmony = clamp(before + judged.score, this.config.minHarmony, this.config.maxHarmony);
      this.history.push({ role: "player", text: message });
      if (judged.reply) this.history.push({ role: "partner", text: judged.reply });
      this.steps.push({ text: message, before, after: this.harmony, ...judged });
      const outcome = outcomeOf(this.config, this.harmony, this.turn);
      if (outcome !== "continue") { this.finished = true; this.ending = outcome; }
      return outcome;
    }
    get danger() { return !this.finished && this.harmony <= this.config.dangerLine; }
    get endingNote() {
      const c = this.config;
      if (this.ending === "good") return `第 ${this.turn} 回合和諧值超過 ${c.goodLine}，對方消氣了。`;
      if (this.ending === "fight") return `第 ${this.turn} 回合和諧值低於 ${c.fightLine}，吵起來了。`;
      if (this.ending === "cold") return `${c.maxTurns} 回合結束，和諧值還在 ${c.fightLine} 到 ${c.goodLine} 之間。`;
      return "";
    }
  }

  const Engine = { clamp, splitBubbles, moodOf, outcomeOf, Run };
  root.Engine = Engine;
  if (typeof module !== "undefined" && module.exports) module.exports = Engine;
})(typeof window !== "undefined" ? window : globalThis);
