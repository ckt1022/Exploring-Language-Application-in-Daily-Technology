// 自由對話版後端（Cloudflare Worker）。
//
// POST /api/turn
//   輸入：{ scenario: {title, context, persona}, history: [{role, text}], message,
//           turn, maxTurns, examples: [{text, score, tag}], samples: {"10": [...], "0": [...], "-10": [...]} }
//   輸出：{ score, tag, reason, reply, source, provider }
// GET /api/health
//
// 支援兩種模型供應商，用 PROVIDER 切換（gemini 或 claude）：
//   Gemini：npx wrangler secret put GEMINI_API_KEY
//   Claude：npx wrangler secret put ANTHROPIC_API_KEY
// 沒有設定 PROVIDER 時，有 GEMINI_API_KEY 就用 Gemini，否則用 Claude。
import Anthropic from "@anthropic-ai/sdk";
import prompts from "./prompts.json";
import lexicon from "../data/lexicon.json";
import tags from "../data/tags.json";

const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";
// 評分重準確，扮演對方重速度；前一個模型忙碌或出錯時換下一個。
// 順序依 2026-12-10 實測：gemini-3.5-flash-lite 回覆最通順，多數 1～3 秒。
const DEFAULT_GEMINI_JUDGE_MODELS = "gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-2.5-flash,gemini-2.5-flash-lite";
const DEFAULT_GEMINI_PARTNER_MODELS = "gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-2.5-flash,gemini-2.5-flash-lite";
const SCORES = [10, 5, 0, -5, -10];
const TIER_LABEL = { 10: "明顯降溫", 5: "稍微降溫", 0: "持平", "-5": "稍微升溫", "-10": "明顯升溫" };
const signKey = (score) => (score > 0 ? "10" : score < 0 ? "-10" : "0");
const LIMITS = { message: 120, historyItems: 20, historyText: 200, examples: 3, samples: 6, perIpPerHour: 60 };
const BLOCKED_REPLY = "……你講話一定要這麼難聽嗎？我不想講了。";
const TAG_NAMES = Object.keys(tags);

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

function transcript(history) {
  return history
    .slice(-LIMITS.historyItems)
    .map((h) => (h.role === "player" ? "玩家" : "對方") + "：" + clip(h.text, LIMITS.historyText))
    .join("\n");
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
  constructor(message, status) { super(message); this.status = status; }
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
  const failures = [];
  for (const model of models) {
    let r = await geminiOnce(env, model, system, user, schema, true, level);
    // 400 多半是這個模型不支援思考設定：拿掉設定再試一次
    if (r.status === 400) r = await geminiOnce(env, model, system, user, schema, false);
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
  const allQuota = failures.length && failures.every((f) => f.endsWith(":429"));
  throw new UpstreamError((allQuota ? "Gemini 額度用完或請求太頻繁" : "Gemini 暫時無法使用") + "（" + failures.join("、") + "）", allQuota ? 429 : 502);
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
  const system = fill(prompts.judge_system, { tag_list: TAG_NAMES.join("、") });
  const user = fill(prompts.judge_user, {
    context: input.context, persona: input.persona, facts: input.facts, transcript: input.transcript,
    examples: input.examples.length
      ? input.examples.map((e) => `${e.score > 0 ? "+" : ""}${e.score}（${e.tag}）：${e.text}`).join("\n")
      : "（這一回合沒有參考範例）",
    message: input.message,
  });
  const text = providerOf(env) === "gemini"
    ? await geminiGenerate(env, system, user, GEMINI_JUDGE_SCHEMA, env.GEMINI_JUDGE_MODELS || DEFAULT_GEMINI_JUDGE_MODELS, "minimal")
    : await claudeGenerate(env, system, user, CLAUDE_JUDGE_SCHEMA, env.JUDGE_MODEL);
  const parsed = JSON.parse(text);
  const score = Number(parsed.score);
  if (!SCORES.includes(score)) throw new UpstreamError("評分格式錯誤", 502);
  const tag = TAG_NAMES.includes(parsed.tag) ? parsed.tag : (score > 0 ? "同理命名情緒" : score < 0 ? "賭氣退出" : "敷衍句點");
  return { score, tag, reason: clip(parsed.reason, 80) };
}

async function callPartner(env, input, judged) {
  const samples = (input.samples[signKey(judged.score)] || []).slice(0, LIMITS.samples);
  const system = fill(prompts.partner_system, {
    persona: input.persona, context: input.context, facts: input.facts,
    samples: samples.length ? samples.map((s) => "- " + s).join("\n") : "（無）",
  });
  const isLast = input.turn >= input.maxTurns;
  const user = fill(prompts.partner_user, {
    transcript: input.transcript, message: input.message,
    tier_label: TIER_LABEL[judged.score], turn: input.turn, max_turns: input.maxTurns,
    last_turn_note: isLast ? "這是最後一回合，請收尾。" : "",
  });
  const text = providerOf(env) === "gemini"
    ? await geminiGenerate(env, system, user, null, env.GEMINI_PARTNER_MODELS || DEFAULT_GEMINI_PARTNER_MODELS, "low")
    : await claudeGenerate(env, system, user, null, env.PARTNER_MODEL);
  // 保險：去掉引號，以及不是貼圖的括號旁白，例如（指自己）
  const cleaned = text.replace(/^["「]|["」]$/g, "").replace(/（(?![^（）]*貼圖)[^（）]{1,12}）/g, "").trim();
  return clip(cleaned || text, 120);
}

function readInput(body) {
  const sc = body.scenario || {};
  const message = clip(body.message, LIMITS.message).trim();
  if (!message) throw new Error("訊息是空的");
  const history = Array.isArray(body.history) ? body.history : [];
  const samples = {};
  for (const k of ["10", "0", "-10"]) {
    samples[k] = (body.samples?.[k] || []).map((s) => clip(s, 120)).slice(0, LIMITS.samples);
  }
  return {
    context: clip(sc.context, 300), persona: clip(sc.persona, 300), facts: clip(sc.facts || "（無）", 400),
    transcript: transcript(history), message,
    turn: Number(body.turn) || 1, maxTurns: Number(body.maxTurns) || 5,
    examples: (Array.isArray(body.examples) ? body.examples : []).slice(0, LIMITS.examples).map((e) => ({
      text: clip(e.text, 150), score: Number(e.score), tag: clip(e.tag, 20),
    })),
    samples,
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
      return json({ error: "處理失敗：" + e.message }, status, env);
    }
  },
};
