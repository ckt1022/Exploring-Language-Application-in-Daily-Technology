/* 介面與遊戲流程 */
(function () {
  "use strict";

  const DATA = window.GAME_DATA;
  const CONFIG = DATA.config;
  const TAGS = DATA.tags;
  const { LevelRun, FreeRun, bestPath, pickStory, partnerPoolByTier, partnerLines, shuffle, splitBubbles } = window.Engine;
  const byId = Object.fromEntries(DATA.scenarios.map((s) => [s.id, s]));
  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const $ = (sel) => document.querySelector(sel);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, reducedMotion ? Math.min(ms, 80) : ms));

  // ---------- 本機儲存（只放個人方便用的資料，讀不到也能正常玩） ----------
  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 忽略 */ }
    },
  };
  const RANK = { fight: 0, cold: 1, good: 2 };
  function recordBest(id, ending) {
    const best = store.get("stf-best", {});
    if (best[id] == null || RANK[ending] > RANK[best[id]]) { best[id] = ending; store.set("stf-best", best); }
  }
  /** 後端網址：使用者自訂的優先，沒有就用預設值（本機後端） */
  function apiBase() {
    const custom = store.get("stf-api", null);
    return (((custom && String(custom).trim()) || CONFIG.apiBase || "")).replace(/\/+$/, "");
  }

  // ---------- 狀態 ----------
  const state = {
    mode: null,       // story | select | free
    story: null,      // { queue, index, hearts, results }
    run: null,        // LevelRun 或 FreeRun
    busy: false,
    usedReplies: new Set(),
    ai: { checked: false, online: false, provider: null },
  };

  // ---------- AI 後端連線檢查 ----------
  const PROVIDER_NAME = { gemini: "Gemini", claude: "Claude" };
  async function checkAI() {
    const base = apiBase();
    let online = false, provider = null;
    if (base) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3000);
      try {
        const res = await fetch(base + "/api/health", { signal: ctrl.signal });
        const body = await res.json();
        online = Boolean(body.ok && body.hasKey);
        provider = body.provider || null;
      } catch (e) { online = false; }
      finally { clearTimeout(timer); }
    }
    state.ai = { checked: true, online, provider };
    renderAIStatus();
    return state.ai;
  }
  function aiLabel() { return PROVIDER_NAME[state.ai.provider] || "AI"; }
  function renderAIStatus() {
    const box = $("#ai-status");
    if (state.ai.online) {
      box.className = "ai-status online";
      box.textContent = `🟢 AI 已連線（${aiLabel()}），自由對話會由 AI 評分`;
    } else {
      box.className = "ai-status";
      box.replaceChildren(document.createTextNode("⚪ AI 後端沒有啟動，自由對話暫時不能玩。在終端機執行 "),
        el("code", null, "bash start.sh"), document.createTextNode(" 就能開啟。故事模式和自選關卡不受影響。"));
    }
  }
  checkAI();

  // ---------- 畫面切換 ----------
  function show(id) {
    document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id));
  }

  let toastTimer = null;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
  }

  // ---------- 首頁按鈕 ----------
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const a = btn.dataset.action;
    if (a === "story") startStory();
    else if (a === "select") openSelect("select");
    else if (a === "free") openSelect("free");
    else if (a === "menu") show("screen-menu");
    else if (a === "settings") openSettings();
    else if (a === "quit") quitLevel();
  });

  // ---------- 選關 ----------
  async function openSelect(mode) {
    if (mode === "free") await checkAI();
    state.mode = mode;
    state.story = null;
    $("#select-title").textContent = mode === "free" ? "自由對話：選擇關卡" : "選擇關卡";
    const note = $("#select-mode-note");
    if (mode === "free") {
      if (state.ai.online) {
        note.textContent = `AI 已連線（${aiLabel()}）：由 AI 評分並扮演對方。`;
      } else {
        note.replaceChildren(
          el("div", "need-ai-title", "⚪ 自由對話需要 AI 後端"),
          document.createTextNode("你打的每一句話都不一樣，只有 AI 能接得上。請在終端機執行 "),
          el("code", null, "bash start.sh"),
          document.createTextNode("，再按下面的按鈕。"),
        );
        const retry = el("button", "btn primary", "重新檢查連線");
        retry.addEventListener("click", () => openSelect("free"));
        note.append(el("br"), retry);
      }
    } else note.textContent = "";
    const list = $("#level-list");
    list.replaceChildren();
    const best = store.get("stf-best", {});
    const chapters = [[1, "第一章　讀空氣：聽懂玩笑和弦外之音"], [2, "第二章　滅火：對方已經生氣了"]];
    for (const [ch, title] of chapters) {
      list.append(el("h3", "chapter-title", title));
      for (const sc of DATA.scenarios.filter((s) => s.chapter === ch)) {
        const card = el("button", "level-card");
        const main = el("div", "lc-main");
        main.append(el("div", "lc-title", sc.title));
        main.append(el("div", "lc-sub", `${sc.category}・難度 ${"★".repeat(sc.difficulty)}`));
        card.append(main);
        const b = best[sc.id];
        card.append(el("span", "lc-badge", b ? CONFIG.endings[b].emoji : ""));
        if (mode === "free" && !state.ai.online) card.disabled = true;
        card.addEventListener("click", () => startLevel(sc));
        list.append(card);
      }
    }
    show("screen-select");
  }

  // ---------- 故事模式 ----------
  function startStory() {
    state.mode = "story";
    state.story = { queue: pickStory(DATA.scenarios, CONFIG), index: 0, hearts: CONFIG.story.hearts, results: [] };
    startLevel(state.story.queue[0]);
  }

  function renderHearts() {
    const h = $("#hearts");
    if (state.mode !== "story") { h.textContent = ""; return; }
    const s = state.story;
    h.textContent = "❤️".repeat(s.hearts) + "🤍".repeat(CONFIG.story.hearts - s.hearts);
  }

  function quitLevel() {
    if (state.run && !state.run.finished && !confirm("確定要離開這一關嗎？進度不會保存。")) return;
    state.run = null;
    if (state.mode === "story") show("screen-menu");
    else openSelect(state.mode);
  }

  // ---------- 聊天畫面 ----------
  function moodEmoji(h) {
    if (h >= 70) return "😊";
    if (h >= 60) return "🙂";
    if (h >= 40) return "😐";
    if (h > 30) return "😠";
    return "🤬";
  }

  function updateMeter(delta) {
    const run = state.run;
    const h = run.harmony;
    $("#harmony-num").textContent = h;
    const fill = $("#meter-fill");
    fill.style.width = h + "%";
    const isFree = run instanceof FreeRun;
    const goodAt = isFree ? CONFIG.free.goodLine - 10 : CONFIG.endings.good.min;
    const dangerAt = isFree ? CONFIG.free.dangerLine : CONFIG.dangerHarmony;
    fill.className = "meter-fill " + (h >= goodAt ? "good" : h <= dangerAt ? "fight" : "");
    const mood = $("#mood");
    mood.textContent = moodEmoji(h);
    $("#danger-banner").hidden = !(run.danger && !run.finished);
    if (delta != null) {
      const d = $("#delta");
      d.textContent = (delta > 0 ? "+" : "") + delta;
      d.className = "delta " + (delta > 0 ? "up" : delta < 0 ? "down" : "flat");
      void d.offsetWidth;
      d.classList.add("show");
      mood.classList.add("bump");
      setTimeout(() => mood.classList.remove("bump"), 250);
    }
    const round = run instanceof FreeRun
      ? `第 ${Math.min(run.turn + 1, run.maxTurns)} / ${run.maxTurns} 回合`
      : `第 ${Math.min(run.steps.length + 1, 3)} / 3 回合`;
    $("#round-label").textContent = run.finished ? "結束" : round;
  }

  function scrollDown() {
    const m = $("#messages");
    m.scrollTop = m.scrollHeight;
  }

  function addMsg(side, text, chip) {
    const row = el("div", "msg " + side);
    row.append(el("div", "bubble", text));
    if (chip != null) {
      const c = el("span", "score-chip " + (chip > 0 ? "up" : chip < 0 ? "down" : "flat"), (chip > 0 ? "+" : "") + chip);
      row.append(c);
    }
    $("#messages").append(row);
    scrollDown();
    return row;
  }

  /** 在玩家訊息下方顯示這句話的評分理由 */
  function addFeedback(score, tag, reason) {
    const box = el("div", "feedback " + (score > 0 ? "up" : score < 0 ? "down" : "flat"));
    box.append(el("strong", null, `${score > 0 ? "+" : ""}${score}${tag ? "・" + tag : ""}`));
    if (reason) box.append(document.createTextNode("　" + reason));
    $("#messages").append(box);
    scrollDown();
  }

  function addImage(label, side) {
    const row = el("div", "msg " + (side || "them"));
    row.append(el("div", "img-placeholder", "🖼️ " + label));
    $("#messages").append(row);
    scrollDown();
  }

  async function showPartner(lines, image) {
    if (image) { await sleep(400); addImage(image); }
    for (const line of lines.flatMap((l) => splitBubbles(l))) {
      const typing = el("div", "msg them typing");
      const b = el("div", "bubble");
      b.append(el("i"), el("i"), el("i"));
      typing.append(b);
      $("#messages").append(typing);
      scrollDown();
      await sleep(450 + Math.min(line.length * 18, 900));
      typing.remove();
      addMsg("them", line);
    }
  }

  function startLevel(sc) {
    state.usedReplies = new Set();
    state.run = state.mode === "free" ? new FreeRun(sc, CONFIG) : new LevelRun(sc, CONFIG);
    $("#level-title").textContent = (state.mode === "story"
      ? `第 ${state.story.index + 1} / ${state.story.queue.length} 關・` : "") + sc.title;
    renderHearts();
    const msgs = $("#messages");
    msgs.replaceChildren();
    const ctx = el("div", "context-card");
    ctx.append(el("strong", null, "前情提要　"), document.createTextNode(sc.context));
    if (sc.notice) ctx.append(el("span", "notice", "※ " + sc.notice));
    msgs.append(ctx);
    if (sc.prelude && sc.prelude.length) {
      for (const line of sc.prelude) {
        if (line.from === "system") msgs.append(el("div", "system-line", line.text));
        else if (line.text.startsWith("[圖片]")) addImage(line.text.slice(4), line.from === "me" ? "me" : "them");
        else for (const part of splitBubbles(line.text)) addMsg(line.from === "me" ? "me" : "them", part);
      }
      msgs.append(el("div", "history-divider", "以上是之前的對話"));
    }
    $("#choices").replaceChildren();
    const free = state.mode === "free";
    $("#choices").hidden = free;
    $("#free-form").hidden = !free;
    $("#hint-box").hidden = true;
    $("#free-status").textContent = free ? `AI 評分模式（${aiLabel()}）` : "";
    if (free) setFreeEnabled(false); // 開場訊息播完才能輸入
    // 分數條的兩條標線：自由對話是 35／65，固定選項是 30／60
    $(".meter-mark.danger").style.left = (free ? CONFIG.free.fightLine : CONFIG.dangerHarmony) + "%";
    $(".meter-mark.good").style.left = (free ? CONFIG.free.goodLine : CONFIG.endings.good.min) + "%";
    $("#danger-banner").textContent = free
      ? `⚠️ 快吵起來了！和諧值低於 ${CONFIG.free.fightLine} 就會吵架`
      : "⚠️ 快吵起來了！下一句要小心";
    updateMeter(null);
    show("screen-chat");
    playNode();
  }

  // ---------- 固定選項版 ----------
  async function playNode() {
    const run = state.run;
    const node = run instanceof FreeRun ? run.scenario.nodes[run.scenario.start] : run.node;
    state.busy = true;
    const box = $("#choices");
    box.replaceChildren(el("div", "waiting", "對方輸入中…"));
    if (run instanceof FreeRun) {
      const lines = partnerLines(node, Math.random);
      await showPartner(lines, node.image);
      run.addPartner(lines);
      state.busy = false;
      setFreeEnabled(true);
      return;
    }
    await showPartner(run.partner(), node.image);
    if (state.run !== run) return;
    if (run.finished) { endLevel(); return; }
    box.replaceChildren();
    for (const c of run.choices()) {
      const b = el("button", "choice-btn", c.text);
      b.addEventListener("click", () => onChoose(c));
      box.append(b);
    }
    state.busy = false;
  }

  async function onChoose(choice) {
    if (state.busy) return;
    state.busy = true;
    $("#choices").querySelectorAll("button").forEach((b) => { b.disabled = true; });
    addMsg("me", choice.text, choice.score);
    addFeedback(choice.score, choice.tag, choice.reason || (TAGS[choice.tag] ? TAGS[choice.tag].reason : ""));
    state.run.choose(choice);
    updateMeter(choice.score);
    await sleep(500);
    playNode();
  }

  // ---------- 自由對話版 ----------
  function setFreeEnabled(on) {
    $("#free-input").disabled = !on;
    $("#send-btn").disabled = !on;
    $("#hint-btn").disabled = !on;
    if (on) $("#free-input").focus();
  }

  const input = $("#free-input");
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#free-form").requestSubmit(); }
  });
  $("#free-form").addEventListener("submit", (e) => { e.preventDefault(); sendFree(); });

  $("#hint-btn").addEventListener("click", () => {
    const box = $("#hint-box");
    if (!box.hidden) { box.hidden = true; return; }
    box.replaceChildren();
    const ex = state.run.examples();
    if (ex.length) {
      box.append(el("div", "hint-title", "劇本裡這一回合的三種說法（點一下帶入輸入框）："));
      for (const c of shuffle(ex, Math.random)) {
        const chip = el("button", "hint-chip", c.text);
        chip.type = "button";
        chip.addEventListener("click", () => { input.value = c.text; box.hidden = true; input.focus(); });
        box.append(chip);
      }
    } else {
      box.append(el("div", "hint-title", "這一回合已超出劇本，試試這些方向："));
      const ul = el("ul");
      for (const t of ["說出對方的感受，例如「你是不是覺得…」", "具體承認自己哪裡做得不好", "提出一個具體的補償或約定", "對方在開玩笑時，順著梗接下去"]) ul.append(el("li", null, t));
      box.append(ul);
    }
    box.hidden = false;
  });

  function samplesForRequest(sc) {
    const pools = partnerPoolByTier(sc);
    const out = {};
    for (const k of Object.keys(pools)) out[k] = shuffle(pools[k], Math.random).slice(0, 6);
    return out;
  }

  /** 呼叫 AI 後端一次。回傳 { ok, body } 或 { ok: false, error } */
  async function askAIOnce(run, message) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch(apiBase() + "/api/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ctrl.signal,
        body: JSON.stringify({
          scenario: { title: run.scenario.title, context: run.scenario.context, persona: run.scenario.persona, facts: run.scenario.facts },
          history: run.history, message, turn: run.turn + 1, maxTurns: run.maxTurns,
          examples: run.examples().map((c) => ({ text: c.text, score: c.score, tag: c.tag })),
          samples: samplesForRequest(run.scenario),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || typeof body.score !== "number") return { ok: false, error: body.error || "HTTP " + res.status };
      return { ok: true, body };
    } catch (e) {
      return { ok: false, error: e.name === "AbortError" ? "等太久沒有回應" : "連不上 AI 後端" };
    } finally {
      clearTimeout(timer);
    }
  }

  /** 失敗時自動重試一次 */
  async function askAI(run, message) {
    if (run.calls >= CONFIG.free.maxCallsPerGame) return { ok: false, error: "這一局的 AI 呼叫次數已達上限" };
    run.calls += 1;
    let r = await askAIOnce(run, message);
    if (!r.ok) {
      await sleep(1200);
      r = await askAIOnce(run, message);
    }
    return r;
  }

  async function sendFree() {
    const run = state.run;
    if (state.busy || !run || run.finished) return;
    const text = input.value.trim();
    if (!text) return;
    if (text.length > CONFIG.free.maxMessageLength) { toast(`訊息太長了，請在 ${CONFIG.free.maxMessageLength} 字以內`); return; }
    state.busy = true;
    setFreeEnabled(false);
    $("#hint-box").hidden = true;
    input.value = "";
    input.style.height = "auto";
    const row = addMsg("me", text);

    const typing = el("div", "msg them typing");
    const tb = el("div", "bubble");
    tb.append(el("i"), el("i"), el("i"));
    typing.append(tb);
    $("#messages").append(typing);
    scrollDown();

    const answer = await askAI(run, text);
    typing.remove();
    if (state.run !== run) return;
    if (!answer.ok) {
      // 不拿劇本台詞硬接：這一回合不算數，訊息放回輸入框讓玩家重送
      row.remove();
      const note = el("div", "system-line", "AI 這次沒有回應（" + answer.error + "），訊息沒有送出，請再按一次送出。");
      $("#messages").append(note);
      scrollDown();
      input.value = text;
      state.busy = false;
      setFreeEnabled(true);
      checkAI();
      return;
    }
    const result = answer.body;

    const chip = el("span", "score-chip " + (result.score > 0 ? "up" : result.score < 0 ? "down" : "flat"),
      (result.score > 0 ? "+" : "") + result.score);
    row.append(chip);
    addFeedback(result.score, result.tag, result.reason);
    run.applyTurn(text, { score: result.score, tag: result.tag, reason: result.reason, source: result.source });
    updateMeter(result.score);
    const replyLines = Array.isArray(result.reply) ? result.reply : [String(result.reply || "……")];
    await showPartner(replyLines);
    run.addPartner(replyLines);
    state.busy = false;
    if (run.finished) endLevel();
    else setFreeEnabled(true);
  }

  // ---------- 結局與復盤 ----------
  function endLevel() {
    const run = state.run;
    const ending = run.ending;
    const info = CONFIG.endings[ending];
    recordBest(run.scenario.id, ending);
    $("#choices").replaceChildren();
    setFreeEnabled(false);
    updateMeter(null);
    if (state.mode === "story") {
      if (ending === "fight") state.story.hearts -= 1;
      state.story.results.push({ scenario: run.scenario, ending, harmony: run.harmony });
      renderHearts();
    }
    const card = el("div", "end-card");
    card.append(el("div", "end-title", `${info.emoji} ${info.label}`));
    card.append(el("div", null, `最終和諧值 ${run.harmony}`));
    if (run.endingNote) card.append(el("div", "ec-note", run.endingNote));
    const btn = el("button", "btn primary", "看復盤");
    btn.addEventListener("click", () => showReview());
    card.append(btn);
    $("#messages").append(card);
    scrollDown();
  }

  function reasonOf(step) {
    const c = step.choice || step;
    if (c.reason) return c.reason;
    return TAGS[c.tag] ? TAGS[c.tag].reason : "";
  }

  function showReview() {
    const run = state.run;
    const info = CONFIG.endings[run.ending];
    const card = $("#ending-card");
    card.className = "ending-card " + run.ending;
    card.replaceChildren(
      el("div", "big-emoji", info.emoji),
      el("div", "ec-title", info.label),
      el("div", "ec-desc", `${info.desc}最終和諧值 ${run.harmony}。`),
    );
    if (run.endingNote) card.append(el("div", "ec-note", run.endingNote));

    const list = $("#step-list");
    list.replaceChildren();
    const SOURCE = { ai: "AI 評分", local: "離線評分", filter: "內容過濾" };
    for (const step of run.steps) {
      const c = step.choice || step;
      const li = el("li");
      li.append(el("div", "step-quote", c.text));
      const meta = el("div", "step-meta");
      meta.append(el("span", "score-chip " + (c.score > 0 ? "up" : c.score < 0 ? "down" : "flat"), (c.score > 0 ? "+" : "") + c.score));
      if (c.tag) meta.append(el("span", "tag-pill", c.tag));
      meta.append(el("span", null, `和諧值 ${step.before} → ${step.after}`));
      if (step.source) meta.append(el("span", "tag-pill", SOURCE[step.source] || step.source));
      li.append(meta);
      li.append(el("div", "step-reason", reasonOf(step)));
      if (TAGS[c.tag]) li.append(el("div", "step-concept", "語用概念：" + TAGS[c.tag].concept));
      list.append(li);
    }

    const bp = bestPath(run.scenario);
    const bpBody = $("#best-path-body");
    bpBody.replaceChildren();
    for (const s of bp.steps) {
      bpBody.append(el("div", "bp-them", "對方：" + s.partner.join("")));
      bpBody.append(el("div", "bp-me", "你：" + s.choice.text + "（+10・" + s.choice.tag + "）"));
    }
    bpBody.append(el("div", "bp-them", "對方：" + bp.ending.join("")));
    $("#best-path").open = false;

    const btns = $("#review-buttons");
    btns.replaceChildren();
    const add = (label, cls, fn) => { const b = el("button", "btn " + cls, label); b.addEventListener("click", fn); btns.append(b); };
    if (state.mode === "story") {
      const s = state.story;
      const last = s.index >= s.queue.length - 1;
      if (s.hearts <= 0 || last) add("看結算", "primary", showSummary);
      else add("下一關", "primary", () => { s.index += 1; startLevel(s.queue[s.index]); });
    } else {
      add("再玩一次", "primary", () => startLevel(run.scenario));
      add("回關卡列表", "", () => openSelect(state.mode));
    }
    show("screen-review");
    $(".review-body").scrollTop = 0;
  }

  function showSummary() {
    const s = state.story;
    const card = $("#summary-card");
    const over = s.hearts <= 0;
    const good = s.results.filter((r) => r.ending === "good").length;
    card.className = "ending-card " + (over ? "fight" : good === s.queue.length ? "good" : "cold");
    card.replaceChildren(
      el("div", "big-emoji", over ? "💔" : good === s.queue.length ? "🏆" : "🌱"),
      el("div", "ec-title", over ? "Game Over" : good === s.queue.length ? "完美和事佬！" : "過關！"),
      el("div", "ec-desc", `完成 ${s.results.length} / ${s.queue.length} 關，和好 ${good} 關，剩下 ${s.hearts} 顆愛心。`),
    );
    const list = $("#summary-list");
    list.replaceChildren();
    for (const r of s.results) {
      const e = CONFIG.endings[r.ending];
      list.append(el("li", null, `${r.scenario.title}：${e.emoji} ${e.label}（和諧值 ${r.harmony}）`));
    }
    show("screen-summary");
  }

  // ---------- AI 後端設定 ----------
  function openSettings() {
    $("#api-base").value = apiBase();
    $("#api-test-result").textContent = "";
    $("#settings").showModal();
  }
  $("#settings").addEventListener("close", async () => {
    if ($("#settings").returnValue === "save") {
      store.set("stf-api", $("#api-base").value.trim());
      await checkAI();
      toast(state.ai.online ? `已連上 AI 後端（${aiLabel()}）` : "已儲存，但目前連不上 AI 後端");
    }
  });
  $("#api-test").addEventListener("click", async () => {
    const out = $("#api-test-result");
    const base = ($("#api-base").value.trim() || CONFIG.apiBase || "").replace(/\/+$/, "");
    if (!base) { out.textContent = "請先輸入網址"; return; }
    out.textContent = "測試中…";
    try {
      const res = await fetch(base + "/api/health");
      const body = await res.json();
      const name = body.provider === "gemini" ? "Gemini" : body.provider === "claude" ? "Claude" : "AI";
      out.textContent = body.ok ? (body.hasKey ? `✅ 連線成功（${name}）` : `⚠️ 連得上，但後端還沒設定 ${name} 的 API 金鑰`) : "❌ 回應異常";
    } catch (e) {
      out.textContent = "❌ 連不上：" + e.message;
    }
  });
})();
