// 遊戲後端（Cloudflare Worker）。
//
// POST /api/turn
//   輸入：{ scenarioId, history: [{role: "player"|"partner", text}], message, harmony, turn }
//         history 只含開場之後的對話；前情、人設、事實由後端依 scenarioId 查。
//   輸出：{ score, tag, reason, reply, source, provider }
// GET /api/health
//
// 支援兩種模型供應商，用 PROVIDER 切換（gemini 或 claude）：
//   Gemini：npx wrangler secret put GEMINI_API_KEY
//   Claude：npx wrangler secret put ANTHROPIC_API_KEY
// 沒有設定 PROVIDER 時，有 GEMINI_API_KEY 就用 Gemini，否則用 Claude。
import Anthropic from "@anthropic-ai/sdk";
import prompts from "./prompts.json";
import config from "../data/config.json";
import lexicon from "../data/lexicon.json";
import scenarios from "../data/scenarios.json";
import tags from "../data/tags.json";

const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";
// 評分重準確，扮演對方重速度；前一個模型忙碌或出錯時換下一個。
// 順序依 2026-12-10 實測：gemini-3.5-flash-lite 回覆最通順，多數 1～3 秒。
const DEFAULT_GEMINI_JUDGE_MODELS = "gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-2.5-flash,gemini-2.5-flash-lite";
const DEFAULT_GEMINI_PARTNER_MODELS = "gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-2.5-flash,gemini-2.5-flash-lite";
const SCORES = [10, 5, 0, -5, -10];
const EFFECT = {
  10: "這句話說中了你在意的事，氣消了不少",
  5: "感覺得到善意，但還沒有說到重點",
  0: "沒什麼感覺，心裡還是悶",
  "-5": "聽了更不舒服，覺得玩家在辯解或帶刺",
  "-10": "聽了非常火大，覺得被攻擊或不被尊重",
};
const LIMITS = { message: config.maxMessageLength, historyItems: 12, historyText: 200, perIpPerHour: 120 };
const BLOCKED_REPLY = "……你講話一定要這麼難聽嗎？我不想講了。";
const TAG_NAMES = Object.keys(tags);
const tagsOf = (dir) => TAG_NAMES.filter((t) => tags[t].dir === dir);
const scenarioById = new Map(scenarios.map((x) => [x.id, x]));

// Claude 的結構化輸出格式（JSON Schema）
const CLAUDE_JUDGE_SCHEMA = {
  type: "object",
  properties: {
    score: { type: "integer", enum: SCORES },
    tag: { type: "string", enum: TAG_NAMES },
    reason: { type: "string" },
  },
  required: ["score", "tag", "reason"],
  additionalProperties: false,
};

// Gemini 的結構化輸出格式（列舉只支援字串，所以分數用字串表示）
const GEMINI_JUDGE_SCHEMA = {
  type: "OBJECT",
  properties: {
    score: { type: "STRING", enum: SCORES.map(String) },
    tag: { type: "STRING", enum: TAG_NAMES },
    reason: { type: "STRING" },
  },
  required: ["score", "tag", "reason"],
  propertyOrdering: ["score", "tag", "reason"],
};

// 每個 Worker 執行個體各自計數，只是盡力而為的限流。
const usage = new Map();

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

function json(body, status, env) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders(env) },
  });
}

const clip = (s, n) => String(s ?? "").slice(0, n);
const fill = (tpl, vars) => tpl.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : ""));

function providerOf(env) {
  const p = String(env.PROVIDER || "").toLowerCase();
  if (p === "gemini" || p === "claude") return p;
  return env.GEMINI_API_KEY ? "gemini" : "claude";
}

function hasKey(env) {
  return providerOf(env) === "gemini" ? Boolean(env.GEMINI_API_KEY) : Boolean(env.ANTHROPIC_API_KEY);
}

/** 完整對話紀錄：前情 + 開場 + 開場之後的對話 */
function transcript(sc, history) {
  const pic = (t) => (t.startsWith("[圖片]") ? `（傳了圖片：${t.slice(4)}）` : t);
  const before = sc.prelude.map((l) => (l.from === "system" ? `（${l.text}）` : (l.from === "me" ? "玩家" : "對方") + "：" + pic(l.text)));
  const opening = sc.opening.map((t) => "對方：" + t);
  const after = history.map((h) => (h.role === "player" ? "玩家" : "對方") + "：" + h.text);
  return [...before, ...opening, ...after].join("\n");
}

function rateLimited(ip) {
  const hour = Math.floor(Date.now() / 3600000);
  const key = ip + ":" + hour;
  const n = (usage.get(key) || 0) + 1;
  usage.set(key, n);
  if (usage.size > 5000) usage.clear();
  return n > LIMITS.perIpPerHour;
}

class UpstreamError extends Error {
  constructor(message, status, retryAfter) { super(message); this.status = status; this.retryAfter = retryAfter; }
}

/** 從 Gemini 的 429 回應判斷：每日額度用完回傳 null，每分鐘上限回傳建議等待秒數。 */
function waitSeconds(data) {
  const details = data?.error?.details || [];
  if (details.some((d) => (d.violations || []).some((v) => /PerDay/i.test(v.quotaId || "")))) return null;
  const delay = details.map((d) => parseFloat(d.retryDelay)).find((n) => Number.isFinite(n));
  return Math.min(Math.ceil(delay || 15), 60);
}

// ---------------------------------------------------------------------------
// Gemini（REST API）
// ---------------------------------------------------------------------------
// 思考設定：2.x 版用 thinkingBudget，3 版以後用 thinkingLevel。
// 評分用 minimal（快）；扮演對方用 low，多想一下，回覆比較通順。
function thinkingConfig(model, level) {
  return /^gemini-2\./.test(model) ? { thinkingBudget: 0 } : { thinkingLevel: level || "minimal" };
}

const GEMINI_TIMEOUT_MS = 15000;

async function geminiOnce(env, model, system, user, schema, withThinking, level) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: {
      ...(schema ? { responseMimeType: "application/json", responseSchema: schema, temperature: 0 } : { temperature: 0.8 }),
      ...(withThinking ? { thinkingConfig: thinkingConfig(model, level) } : {}),
    },
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), GEMINI_TIMEOUT_MS);
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } catch (e) {
    return { status: 0, data: {}, timeout: e.name === "AbortError" };
  } finally {
    clearTimeout(timer);
  }
}

/** 依序嘗試清單裡的模型；忙碌、額度用完、逾時或設定不相容時換下一個。 */
async function geminiGenerate(env, system, user, schema, modelList, level) {
  const models = String(modelList).split(",").map((m) => m.trim()).filter(Boolean);
  const failures = [], waits = [];
  for (const model of models) {
    let r = await geminiOnce(env, model, system, user, schema, true, level);
    // 400 多半是這個模型不支援思考設定：拿掉設定再試一次
    if (r.status === 400) r = await geminiOnce(env, model, system, user, schema, false);
    if (r.status === 429) { const w = waitSeconds(r.data); if (w != null) waits.push(w); }
    if (r.status !== 200) {
      failures.push(`${model}:${r.timeout ? "逾時" : r.status || "連線失敗"}`);
      continue;
    }
    const data = r.data;
    if (data.promptFeedback?.blockReason) { failures.push(`${model}:拒絕`); continue; }
    const cand = data.candidates?.[0];
    const text = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("").trim();
    if (!text) { failures.push(`${model}:沒有文字(${cand?.finishReason || "?"})`); continue; }
    return text;
  }
  console.warn("Gemini 全部失敗：" + failures.join("、"));
  // 有模型只是撞到每分鐘上限：告訴網頁等幾秒再試
  if (waits.length) throw new UpstreamError("AI 有點忙", 429, Math.min(...waits));
  if (failures.every((f) => f.endsWith(":429"))) throw new UpstreamError("Gemini 今天的免費額度用完了", 429);
  throw new UpstreamError("AI 暫時無法使用", 502);
}

// ---------------------------------------------------------------------------
// Claude（Anthropic SDK）
// ---------------------------------------------------------------------------
function claudeText(response) {
  if (response.stop_reason === "refusal") throw new UpstreamError("模型拒絕回應", 502);
  const block = response.content.find((b) => b.type === "text");
  if (!block) throw new UpstreamError("模型沒有回傳文字", 502);
  return block.text.trim();
}

async function claudeGenerate(env, system, user, schema, model) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 30000 });
  try {
    const response = await client.beta.messages.create({
      model: model || DEFAULT_CLAUDE_MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: schema ? { effort: "low", format: { type: "json_schema", schema } } : { effort: "low" },
      system,
      messages: [{ role: "user", content: user }],
    });
    return claudeText(response);
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) throw new UpstreamError("AI 服務忙碌中", 429);
    if (e instanceof Anthropic.APIError) throw new UpstreamError("AI 服務錯誤：" + (e.status || ""), 502);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// 評分與扮演
// ---------------------------------------------------------------------------
async function callJudge(env, input) {
  const sc = input.scenario;
  const system = fill(prompts.judge_system, {
    tags_pos: tagsOf(1).join("、"), tags_zero: tagsOf(0).join("、"), tags_neg: tagsOf(-1).join("、"),
  });
  const user = fill(prompts.judge_user, {
    persona: sc.persona, facts: sc.facts, unknown: sc.unknown || "（無）", need: sc.need,
    examples: sc.examples.map((e) => `${e.score > 0 ? "+" : ""}${e.score}（${e.tag}）：${e.text}`).join("\n"),
    transcript: input.transcript, message: input.message,
  });
  const text = providerOf(env) === "gemini"
    ? await geminiGenerate(env, system, user, GEMINI_JUDGE_SCHEMA, env.GEMINI_JUDGE_MODELS || DEFAULT_GEMINI_JUDGE_MODELS, "minimal")
    : await claudeGenerate(env, system, user, CLAUDE_JUDGE_SCHEMA, env.JUDGE_MODEL);
  const parsed = JSON.parse(text);
  const score = Number(parsed.score);
  if (!SCORES.includes(score)) throw new UpstreamError("評分格式錯誤", 502);
  // 標籤方向和分數不一致時，換成同方向的預設標籤
  const dir = Math.sign(score);
  const fallback = { 1: "釐清意圖", 0: "敷衍句點", "-1": "爭辯對錯" }[dir];
  const tag = tags[parsed.tag]?.dir === dir ? parsed.tag : fallback;
  return { score, tag, reason: clip(String(parsed.reason || "").replaceAll("玩家", "你"), 80) };
}

/** 這句話之後的心情與結局，讓對方的回話和分數一致 */
function situation(harmony, turn) {
  if (harmony > config.goodLine) return { mood: "消氣了，可以嘴硬一下，但明顯願意和好", note: "這是對話的最後一句：接受玩家的心意，溫暖地收尾，不要再提出新的不滿。" };
  if (harmony < config.fightLine) return { mood: "氣炸了，不想再談", note: "這是對話的最後一句：生氣地結束對話，不要留下和好的空間。" };
  const mood = harmony >= 60 ? "氣消了大半，口氣變軟，但還有一點在意"
    : harmony >= 55 ? "氣消了一點，還是有點不開心，會嘴硬"
    : harmony >= 50 ? "還在生氣，口氣不好，但願意繼續講"
    : harmony >= 45 ? "比剛才更生氣，開始不耐煩"
    : "非常生氣，快要不想講了";
  if (turn >= config.maxTurns) return { mood, note: "這是對話的最後一句：沒有吵起來，但也還沒和好。帶著疙瘩先結束對話，例如說晚點再談。" };
  return { mood, note: "對話還會繼續，還沒有完全和好，不要說原諒玩家了。" };
}

async function callPartner(env, input, judged) {
  const sc = input.scenario;
  const after = Math.max(config.minHarmony, Math.min(config.maxHarmony, input.harmony + judged.score));
  const now = situation(after, input.turn);
  const samples = after >= 60 ? sc.voice.soft : after >= 55 ? [...sc.voice.angry, ...sc.voice.soft] : sc.voice.angry;
  const system = fill(prompts.partner_system, {
    persona: sc.persona, facts: sc.facts, unknown: sc.unknown || "（無）", need: sc.need, samples: samples.map((x) => "- " + x).join("\n"),
  });
  const user = fill(prompts.partner_user, {
    transcript: input.transcript, message: input.message,
    effect: EFFECT[judged.score], mood: now.mood, outcome_note: now.note,
  });
  const text = providerOf(env) === "gemini"
    ? await geminiGenerate(env, system, user, null, env.GEMINI_PARTNER_MODELS || DEFAULT_GEMINI_PARTNER_MODELS, "low")
    : await claudeGenerate(env, system, user, null, env.PARTNER_MODEL);
  // 保險：去掉開頭的「對方：」、整句引號，以及不是貼圖的括號旁白
  const cleaned = text.trim().replace(/^對方：/, "").replace(/^[「"](.*)[」"]$/s, "$1")
    .replace(/（(?![^（）]*貼圖)[^（）]{1,12}）/g, "").replace(/\s*\n+\s*/g, " ").trim();
  // 上一句已經用過貼圖，這句就不要再用
  const plain = input.stickerUsed ? cleaned.replace(/（[^（）]*貼圖）/g, "").trim() : cleaned;
  return clip(plain || cleaned || text, 140);
}

function readInput(body) {
  const scenario = scenarioById.get(body.scenarioId);
  if (!scenario) throw new Error("找不到這一關");
  const message = clip(body.message, LIMITS.message).trim();
  if (!message) throw new Error("訊息是空的");
  const history = (Array.isArray(body.history) ? body.history : []).slice(-LIMITS.historyItems)
    .map((h) => ({ role: h?.role === "player" ? "player" : "partner", text: clip(h?.text, LIMITS.historyText) }));
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : d);
  return {
    scenario, message, transcript: transcript(scenario, history),
    stickerUsed: /貼圖）/.test(history.findLast((h) => h.role === "partner")?.text || ""),
    harmony: num(body.harmony, config.startHarmony), turn: num(body.turn, 1),
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders(env) });
    if (url.pathname === "/api/health") return json({ ok: true, provider: providerOf(env), hasKey: hasKey(env) }, 200, env);
    if (url.pathname !== "/api/turn" || request.method !== "POST") return json({ error: "找不到這個路徑" }, 404, env);

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (rateLimited(ip)) return json({ error: "請求太頻繁，請稍後再試" }, 429, env);

    let input;
    try {
      input = readInput(await request.json());
    } catch (e) {
      return json({ error: "輸入格式錯誤：" + e.message }, 400, env);
    }

    // 內容過濾：辱罵字眼不送給模型
    const lower = input.message.toLowerCase();
    if (lexicon.blocked.some((w) => lower.includes(w.toLowerCase()))) {
      return json({ score: -10, tag: "人身攻擊", reason: "出現辱罵字眼，對話會直接失控。",
                    reply: BLOCKED_REPLY, source: "filter" }, 200, env);
    }

    const provider = providerOf(env);
    if (!hasKey(env)) {
      return json({ error: `後端尚未設定 ${provider === "gemini" ? "GEMINI_API_KEY" : "ANTHROPIC_API_KEY"}` }, 500, env);
    }
    try {
      const judged = await callJudge(env, input);
      const reply = await callPartner(env, input, judged);
      return json({ ...judged, reply, source: "ai", provider }, 200, env);
    } catch (e) {
      const status = e instanceof UpstreamError ? e.status : 502;
      return json({ error: e instanceof UpstreamError ? e.message : "處理失敗", retryAfter: e.retryAfter }, status, env);
    }
  },
};
