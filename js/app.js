/* 介面與遊戲流程 */
(function () {
  "use strict";

  const { config: CONFIG, tags: TAGS, scenarios: SCENARIOS } = window.GAME_DATA;
  const { Run, splitBubbles, moodOf } = window.Engine;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, reducedMotion ? Math.min(ms, 60) : ms));
  const signed = (n) => (n > 0 ? "+" : "") + n;
  const dirClass = (n) => (n > 0 ? "up" : n < 0 ? "down" : "flat");

  // ---------- 本機儲存（讀不到也能正常玩） ----------
  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
    },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 忽略 */ } },
  };
  // 規則和劇情都改過，用新的鍵，不沿用舊版成績
  const BEST_KEY = "stf-best-v2";
  const RANK = { fight: 0, cold: 1, good: 2 };
  function recordBest(id, ending) {
    const best = store.get(BEST_KEY, {});
    if (best[id] == null || RANK[ending] > RANK[best[id]]) { best[id] = ending; store.set(BEST_KEY, best); }
  }
  const cleanUrl = (u) => String(u || "").trim().replace(/\/+$/, "");
  const apiBase = () => cleanUrl(store.get("stf-api", "")) || cleanUrl(CONFIG.apiBase);

  const state = { run: null, busy: false, hintsShown: 0, ai: { online: false, provider: null } };

  // ---------- AI 連線 ----------
  const providerName = (p) => ({ gemini: "Gemini", claude: "Claude" })[p] || "AI";

  async function health(base) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetch(base + "/api/health", { signal: ctrl.signal });
      const body = await res.json();
      return { online: Boolean(body.ok && body.hasKey), reachable: Boolean(body.ok), provider: body.provider };
    } catch (e) {
      return { online: false, reachable: false, provider: null };
    } finally { clearTimeout(timer); }
  }

  async function checkAI() {
    state.ai = await health(apiBase());
    const box = $("ai-status");
    if (state.ai.online) {
      box.className = "ai-status online";
      box.textContent = `🟢 AI 已連線（${providerName(state.ai.provider)}）`;
    } else {
      box.className = "ai-status";
      const retry = el("button", "btn", "重新檢查");
      retry.addEventListener("click", checkAI);
      box.replaceChildren(
        el("div", "need-ai-title", state.ai.reachable ? "⚪ 後端還沒設定 API 金鑰" : "⚪ 還沒連上 AI"),
        document.createTextNode("請在終端機執行 "), el("code", null, "bash start.sh"),
        document.createTextNode("，再按重新檢查。"), el("br"), retry);
    }
    document.querySelectorAll(".level-card").forEach((c) => { c.disabled = !state.ai.online; });
  }

  // ---------- 畫面 ----------
  function show(id) {
    document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id));
  }
  let toastTimer = null;
  function toast(msg) {
    $("toast").textContent = msg;
    $("toast").hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $("toast").hidden = true; }, 2800);
  }

  function showHome() {
    state.run = null;
    const list = $("level-list");
    list.replaceChildren();
    const best = store.get(BEST_KEY, {});
    for (const [ch, title] of [[1, "第一章　讀空氣：你剛剛接錯話了"], [2, "第二章　滅火：這次真的惹到了"]]) {
      list.append(el("h2", "chapter-title", title));
      for (const sc of SCENARIOS.filter((s) => s.chapter === ch)) {
        const card = el("button", "level-card");
        const main = el("span", "lc-main");
        main.append(el("span", "lc-title", sc.title), el("span", "lc-quote", "「" + sc.opening[0] + "」"),
          el("span", "lc-sub", `難度 ${"★".repeat(sc.difficulty)}${"☆".repeat(3 - sc.difficulty)}`));
        card.append(main);
        if (best[sc.id]) {
          const badge = el("span", "lc-badge", CONFIG.endings[best[sc.id]].emoji);
          badge.title = "最佳紀錄：" + CONFIG.endings[best[sc.id]].label;
          card.append(badge);
        }
        card.disabled = !state.ai.online;
        card.addEventListener("click", () => startLevel(sc));
        list.append(card);
      }
    }
    show("screen-home");
    checkAI();
  }

  // ---------- 聊天 ----------
  const messages = $("messages");
  const input = $("chat-input");
  const append = (node) => { messages.append(node); messages.scrollTop = messages.scrollHeight; return node; };

  function addMsg(side, text) {
    const row = el("div", "msg " + side);
    row.append(text.startsWith("[圖片]") ? el("div", "img-placeholder", "🖼️ " + text.slice(4)) : el("div", "bubble", text));
    return append(row);
  }
  function addTyping() {
    const row = el("div", "msg them typing");
    const b = el("div", "bubble");
    b.setAttribute("aria-label", "對方輸入中");
    b.append(el("i"), el("i"), el("i"));
    row.append(b);
    return append(row);
  }
  async function showPartner(run, lines) {
    for (const line of lines.flatMap((l) => splitBubbles(l))) {
      const typing = addTyping();
      await sleep(350 + Math.min(line.length * 16, 700));
      typing.remove();
      if (state.run !== run) return;
      addMsg("them", line);
    }
  }

  function updateMeter(delta) {
    const run = state.run, h = run.harmony, mood = moodOf(CONFIG, h);
    $("harmony-num").textContent = h;
    $("meter-fill").style.width = h + "%";
    $("meter-fill").className = "meter-fill " + (h >= 55 ? "good" : h <= CONFIG.dangerLine ? "fight" : "");
    $("mood").textContent = mood.emoji;
    $("mood-label").textContent = mood.label;
    $("danger-banner").hidden = !run.danger;
    $("danger-banner").textContent = `⚠️ 快吵起來了！低於 ${CONFIG.fightLine} 就會吵架`;
    $("round-label").textContent = run.finished ? "結束" : `第 ${run.turn + 1} / ${CONFIG.maxTurns} 回合`;
    if (delta != null) {
      const d = $("delta");
      d.textContent = signed(delta);
      d.className = "delta " + dirClass(delta);
      void d.offsetWidth; // 重新觸發動畫
      d.classList.add("show");
    }
  }

  function setInput(on) {
    for (const id of ["chat-input", "send-btn", "hint-btn"]) $(id).disabled = !on;
    if (on) input.focus({ preventScroll: true });
  }
  function resizeInput() {
    input.style.height = "auto";
    input.style.height = Math.max(44, Math.min(input.scrollHeight, 120)) + "px";
    const n = input.value.length;
    $("count").textContent = n > CONFIG.maxMessageLength - 30 ? `${n} / ${CONFIG.maxMessageLength}` : "";
  }

  async function startLevel(sc) {
    const run = new Run(sc, CONFIG);
    state.run = run;
    state.busy = true;
    state.hintsShown = 0;
    messages.replaceChildren();
    $("hint-box").hidden = true;
    $("level-title").textContent = sc.title;
    input.value = "";
    resizeInput();
    setInput(false);

    const card = el("div", "context-card");
    const line = (label, text) => { const p = el("p"); p.append(el("strong", null, label), document.createTextNode(text)); return p; };
    card.append(line("發生什麼事　", sc.context), line("你心裡知道　", sc.truth));
    if (sc.notice) card.append(el("span", "notice", "※ " + sc.notice));
    messages.append(card);
    for (const l of sc.prelude) {
      if (l.from === "system") append(el("div", "system-line", l.text));
      else for (const part of splitBubbles(l.text)) addMsg(l.from, part);
    }
    append(el("div", "history-divider", "輪到你了，讓對方消氣"));
    updateMeter(null);
    show("screen-chat");
    messages.scrollTop = messages.scrollHeight;
    await showPartner(run, sc.opening);
    if (state.run !== run) return;
    state.busy = false;
    setInput(true);
  }

  // ---------- 提示：一次給一個，由淺到深 ----------
  $("hint-btn").addEventListener("click", () => {
    const { hints } = state.run.scenario;
    const box = $("hint-box");
    if (!box.hidden && state.hintsShown >= hints.length) { box.hidden = true; return; }
    if (box.hidden && state.hintsShown >= hints.length) { box.hidden = false; return; }
    state.hintsShown += 1;
    const ol = el("ol");
    hints.slice(0, state.hintsShown).forEach((h) => ol.append(el("li", null, h)));
    const left = hints.length - state.hintsShown;
    box.replaceChildren(ol, el("div", "hint-title", left ? `再按一次 💡 看下一個提示（還有 ${left} 個）` : "再按一次 💡 收起"));
    box.hidden = false;
  });

  // ---------- 送出 ----------
  async function askOnce(run, message) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch(apiBase() + "/api/turn", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: ctrl.signal,
        body: JSON.stringify({ scenarioId: run.scenario.id, history: run.history, message, harmony: run.harmony, turn: run.turn + 1 }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || typeof body.score !== "number") return { error: body.error || "HTTP " + res.status, status: res.status, retryAfter: body.retryAfter };
      return { body };
    } catch (e) {
      return { error: e.name === "AbortError" ? "等太久沒有回應" : "連不上 AI 後端", status: 0 };
    } finally { clearTimeout(timer); }
  }
  async function ask(run, message) {
    const first = await askOnce(run, message);
    if (first.body || first.status === 400) return first;
    if (first.status === 429) {
      if (!first.retryAfter) return first; // 今天的額度用完，重試也沒用
      toast(`AI 有點忙，${first.retryAfter} 秒後自動重送`);
      await new Promise((ok) => setTimeout(ok, first.retryAfter * 1000));
    } else await sleep(1200);
    return state.run === run ? askOnce(run, message) : first;
  }

  async function send() {
    const run = state.run;
    const text = input.value.trim();
    if (state.busy || !run || run.finished || !text) return;
    if (text.length > CONFIG.maxMessageLength) { toast(`訊息太長了，請在 ${CONFIG.maxMessageLength} 字以內`); return; }
    state.busy = true;
    setInput(false);
    $("hint-box").hidden = true;
    input.value = "";
    resizeInput();
    messages.querySelectorAll(".system-line.error").forEach((n) => n.remove());
    const row = addMsg("me", text);
    const typing = addTyping();

    const answer = await ask(run, text);
    typing.remove();
    if (state.run !== run) return;
    if (answer.error) {
      // 這一回合不算數，訊息放回輸入框讓玩家重送
      row.remove();
      append(el("div", "system-line error", `AI 沒有回應：${answer.error}。這句沒有送出，請再試一次。`));
      input.value = text;
      resizeInput();
      state.busy = false;
      setInput(true);
      return;
    }
    const r = answer.body;
    const feedback = el("div", "feedback " + dirClass(r.score));
    feedback.append(el("strong", null, `${signed(r.score)}・${r.tag}`), document.createTextNode("　" + r.reason));
    append(feedback);
    run.applyTurn(text, { score: r.score, tag: r.tag, reason: r.reason, reply: r.reply, source: r.source });
    updateMeter(r.score);
    await showPartner(run, [r.reply]);
    if (state.run !== run) return;
    state.busy = false;
    if (run.finished) endLevel(run);
    else setInput(true);
  }
  $("chat-form").addEventListener("submit", (e) => { e.preventDefault(); send(); });
  input.addEventListener("input", resizeInput);
  input.addEventListener("keydown", (e) => {
    // 選字中的 Enter 不送出（keyCode 229 是給舊版 Safari 用的）
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); send(); }
  });

  // ---------- 結局與復盤 ----------
  function endLevel(run) {
    const info = CONFIG.endings[run.ending];
    recordBest(run.scenario.id, run.ending);
    const card = el("div", "end-card");
    const btn = el("button", "btn primary", "看復盤");
    btn.addEventListener("click", () => showReview(run));
    card.append(el("div", "end-title", `${info.emoji} ${info.label}`), el("div", null, run.endingNote), btn);
    append(card);
    btn.focus({ preventScroll: true });
  }

  function showReview(run) {
    const sc = run.scenario, info = CONFIG.endings[run.ending];
    const body = $("review-body");
    const top = el("div", "ending-card " + run.ending);
    top.append(el("div", "ec-title", `${info.emoji} ${info.label}`), el("div", "ec-desc", `${info.desc}最終和諧值 ${run.harmony}。`));
    const need = el("div", "need-card");
    need.append(el("strong", null, "對方真正在意的是"), el("p", null, sc.need.replaceAll("玩家", "你")));

    const steps = el("ol", "step-list");
    for (const s of run.steps) {
      const li = el("li");
      const meta = el("div", "step-meta");
      meta.append(el("span", "score-chip " + dirClass(s.score), signed(s.score)), el("span", "tag-pill", s.tag),
        el("span", null, `和諧值 ${s.before} → ${s.after}`));
      li.append(el("div", "step-quote", s.text), meta, el("div", "step-reason", s.reason));
      if (TAGS[s.tag]) li.append(el("div", "step-concept", "語用概念：" + TAGS[s.tag].concept));
      steps.append(li);
    }

    const ref = el("details", "ref-card");
    ref.append(el("summary", null, "同一個開場，五種說法的差別"));
    for (const e of sc.examples) {
      const row = el("div", "ref-row");
      const txt = el("div");
      txt.append(el("div", null, e.text), el("div", "step-concept", e.tag));
      row.append(el("span", "score-chip " + dirClass(e.score), signed(e.score)), txt);
      ref.append(row);
    }
    body.replaceChildren(top, need, el("h3", null, "你的每一步"), steps, ref);
    show("screen-review");
    body.scrollTop = 0;

    const i = SCENARIOS.indexOf(sc);
    $("again").onclick = () => startLevel(sc);
    $("next").hidden = i >= SCENARIOS.length - 1;
    $("next").onclick = () => startLevel(SCENARIOS[i + 1]);
  }
  $("back-home").addEventListener("click", showHome);
  $("quit").addEventListener("click", () => {
    if (state.run && state.run.turn > 0 && !state.run.finished && !confirm("要離開這一關嗎？目前的對話不會保存。")) return;
    showHome();
  });

  // ---------- 設定 ----------
  const dialog = $("settings");
  $("open-settings").addEventListener("click", () => {
    $("api-base").value = cleanUrl(store.get("stf-api", ""));
    $("api-test-result").textContent = "";
    dialog.returnValue = "";
    dialog.showModal();
  });
  dialog.addEventListener("close", async () => {
    if (dialog.returnValue !== "save") return;
    store.set("stf-api", cleanUrl($("api-base").value));
    await checkAI();
    toast(state.ai.online ? "已連上 AI" : "已儲存，但目前連不上 AI");
  });
  $("api-test").addEventListener("click", async () => {
    const out = $("api-test-result");
    out.textContent = "測試中…";
    const r = await health(cleanUrl($("api-base").value) || cleanUrl(CONFIG.apiBase));
    out.textContent = r.online ? `✅ 連線成功（${providerName(r.provider)}）` : r.reachable ? "⚠️ 後端還沒設定金鑰" : "❌ 連不上";
  });

  $("mark-fight").style.left = CONFIG.fightLine + "%";
  $("mark-good").style.left = CONFIG.goodLine + "%";
  showHome();
})();
