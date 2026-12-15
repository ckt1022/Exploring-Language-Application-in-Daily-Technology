"""評估 AI 評分員和人工標註的一致程度。

  python3 tools/eval_judge.py                   # 只預覽提示詞，不呼叫 API
  python3 tools/eval_judge.py --run             # 新關卡 75 句（五個量級）
  python3 tools/eval_judge.py --run --set old   # 舊劇本 343 句（三個量級）
  python3 tools/eval_judge.py --run --limit 20  # 只跑前 20 句

測試集：
  new  每關五句示範，立場和遊戲相同。預設使用。
  old  原始劇本的標註。注意有些關卡的對方當時並沒有生氣，和現在的遊戲前提不同。

預設不給 AI 看參考範例；--mode loo 會給同一題的其他句子當範例，但不含答案那一句。
Gemini 金鑰讀環境變數 GEMINI_API_KEY 或 server/.dev.vars。
用 Claude：pip install -r tools/requirements.txt，設定 ANTHROPIC_API_KEY，加上 --provider claude。
提示詞和後端共用 server/prompts.json，結果存在 tools/results/。
"""
import argparse
import csv
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROMPTS = json.loads((ROOT / "server" / "prompts.json").read_text(encoding="utf-8"))
TAGS = json.loads((ROOT / "data" / "tags.json").read_text(encoding="utf-8"))
DEFAULT_MODELS = {"claude": "claude-opus-5-5", "gemini": "gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-2.5-flash,gemini-2.5-flash-lite"}

GEMINI_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "score": {"type": "STRING", "enum": ["10", "5", "0", "-5", "-10"]},
        "tag": {"type": "STRING", "enum": list(TAGS)},
        "reason": {"type": "STRING"},
    },
    "required": ["score", "tag", "reason"],
    "propertyOrdering": ["score", "tag", "reason"],
}

JUDGE_SCHEMA = {
    "type": "object",
    "properties": {
        "score": {"type": "integer", "enum": [10, 5, 0, -5, -10]},
        "tag": {"type": "string", "enum": list(TAGS)},
        "reason": {"type": "string"},
    },
    "required": ["score", "tag", "reason"],
    "additionalProperties": False,
}


def fill(tpl, **kw):
    out = tpl
    for k, v in kw.items():
        out = out.replace("{" + k + "}", str(v))
    return out


def pic(t):
    return f"（傳了圖片：{t[4:]}）" if t.startswith("[圖片]") else t


def prelude_of(sc):
    return [("玩家" if l["from"] == "me" else "對方", pic(l["text"])) for l in sc.get("prelude", []) if l["from"] != "system"]


def load_new():
    items = []
    for sc in json.loads((ROOT / "data" / "scenarios.json").read_text(encoding="utf-8")):
        here = prelude_of(sc) + [("對方", t) for t in sc["opening"]]
        for e in sc["examples"]:
            items.append({"scenario": sc, "chapter": sc["chapter"], "text": e["text"], "score": e["score"], "tag": e["tag"],
                          "transcript": here, "others": [o for o in sc["examples"] if o is not e]})
    return items


def load_old():
    """舊劇本：每一句不重複的標註回話，連同它前面的對話紀錄。"""
    items, seen = [], set()
    for f in sorted((ROOT / "dataset" / "labeled").glob("*.json")):
        sc = json.loads(f.read_text(encoding="utf-8"))
        nodes = sc["nodes"]
        transcript_of = {sc["start"]: prelude_of(sc)}
        queue = [sc["start"]]
        while queue:
            nid = queue.pop(0)
            node = nodes[nid]
            here = transcript_of[nid] + [("對方", l) for l in (node.get("partner") or node["partner_pool"][0])]
            for c in node.get("choices", []):
                if (sc["id"], c["text"]) not in seen:
                    seen.add((sc["id"], c["text"]))
                    items.append({"scenario": sc, "chapter": sc["chapter"], "text": c["text"], "score": c["score"],
                                  "tag": c["tag"], "transcript": here, "others": [o for o in node["choices"] if o is not c]})
                if c["next"] not in transcript_of:
                    transcript_of[c["next"]] = here + [("玩家", c["text"])]
                    queue.append(c["next"])
    return items


def build_prompt(item, mode):
    sc = item["scenario"]
    names = lambda d: "、".join(t for t, v in TAGS.items() if v["dir"] == d)
    examples = "（沒有參考範例）"
    if mode == "loo":
        examples = "\n".join(f"{o['score']:+d}（{o['tag']}）：{o['text']}" for o in item["others"])
    system = fill(PROMPTS["judge_system"], tags_pos=names(1), tags_zero=names(0), tags_neg=names(-1))
    user = fill(PROMPTS["judge_user"], persona=sc["persona"], facts=sc["facts"],
                unknown=sc.get("unknown", "（無）"),
                need=sc.get("need", "（未提供）"), examples=examples, message=item["text"],
                transcript="\n".join(f"{who}：{t}" for who, t in item["transcript"]))
    return system, user


def gemini_key():
    key = os.environ.get("GEMINI_API_KEY")
    dev_vars = ROOT / "server" / ".dev.vars"
    if not key and dev_vars.exists():
        for line in dev_vars.read_text(encoding="utf-8").splitlines():
            if line.startswith("GEMINI_API_KEY="):
                key = line.split("=", 1)[1].strip()
    return key


def judge_gemini(key, models, item, mode):
    """和後端相同的 Gemini 呼叫方式：依序嘗試模型，忙碌時換下一個。"""
    system, user = build_prompt(item, mode)
    for attempt in range(3):
        for model in models.split(","):
            model = model.strip()
            thinking = {"thinkingBudget": 0} if model.startswith("gemini-2.") else {"thinkingLevel": "minimal"}
            body = {
                "systemInstruction": {"parts": [{"text": system}]},
                "contents": [{"role": "user", "parts": [{"text": user}]}],
                "generationConfig": {"responseMimeType": "application/json", "responseSchema": GEMINI_SCHEMA,
                                     "temperature": 0, "thinkingConfig": thinking},
            }
            req = urllib.request.Request(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                data=json.dumps(body).encode("utf-8"),
                headers={"Content-Type": "application/json", "x-goog-api-key": key})
            try:
                with urllib.request.urlopen(req, timeout=60) as res:
                    data = json.loads(res.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                if e.code in (400, 404, 429, 500, 503, 504):
                    continue
                return {"error": f"HTTP {e.code}"}
            except (urllib.error.URLError, TimeoutError):
                continue
            cand = (data.get("candidates") or [{}])[0]
            text = "".join(p.get("text", "") for p in cand.get("content", {}).get("parts", []) if not p.get("thought"))
            if not text:
                return {"error": "沒有回傳文字：" + str(cand.get("finishReason"))}
            r = json.loads(text)
            r["score"] = int(r["score"])
            r["model"] = data.get("modelVersion", model)
            return r
        time.sleep(5 * (attempt + 1))
    return {"error": "所有模型都忙碌，重試後仍失敗"}


def judge(client, model, item, mode):
    import anthropic
    system, user = build_prompt(item, mode)
    for attempt in range(3):
        try:
            resp = client.beta.messages.create(
                model=model,
                max_tokens=4000,
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
                output_config={"effort": "low", "format": {"type": "json_schema", "schema": JUDGE_SCHEMA}},
                system=system,
                messages=[{"role": "user", "content": user}],
            )
            if resp.stop_reason == "refusal":
                return {"error": "refusal"}
            text = next(b.text for b in resp.content if b.type == "text")
            return json.loads(text)
        except anthropic.RateLimitError:
            time.sleep(5 * (attempt + 1))
        except anthropic.APIStatusError as e:
            if e.status_code >= 500:
                time.sleep(3)
                continue
            return {"error": f"HTTP {e.status_code}"}
        except anthropic.APIConnectionError:
            time.sleep(3)
    return {"error": "重試後仍失敗"}


def sign(x):
    return (x > 0) - (x < 0)


def report(items, results, path):
    levels = [10, 5, 0, -5, -10]
    rows = [t for t in levels if any(it["score"] == t for it in items)]
    matrix = {t: {u: 0 for u in levels} for t in rows}
    good = [(it, r) for it, r in zip(items, results) if "error" not in r]
    with open(path, "w", newline="", encoding="utf-8-sig") as fh:
        w = csv.writer(fh)
        w.writerow(["關卡", "玩家回話", "人工分數", "人工標籤", "AI 分數", "AI 標籤", "AI 理由", "錯誤"])
        for it, r in zip(items, results):
            w.writerow([it["scenario"]["id"], it["text"], it["score"], it["tag"],
                        r.get("score", ""), r.get("tag", ""), r.get("reason", ""), r.get("error", "")])
    for it, r in good:
        matrix[it["score"]][r["score"]] += 1
    n = len(good)
    pct = lambda hits: f"{100 * hits / n:.1f}%" if n else "—"
    print(f"\n有效結果 {n} / {len(items)} 句")
    print(f"方向正確（降溫／持平／升溫）{pct(sum(sign(r['score']) == sign(it['score']) for it, r in good))}")
    print(f"分數完全相同 {pct(sum(r['score'] == it['score'] for it, r in good))}")
    print(f"誤差在一級以內 {pct(sum(abs(r['score'] - it['score']) <= 5 for it, r in good))}")
    print("\n混淆矩陣（列＝人工標註，欄＝AI）")
    print("人工\\AI " + "".join(f"{u:+6d}" for u in levels))
    for t in rows:
        print(f"{t:+6d}  " + "".join(f"{matrix[t][u]:6d}" for u in levels))
    print(f"\n逐句結果：{path}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--run", action="store_true", help="真的呼叫 API（會產生費用）")
    ap.add_argument("--mode", choices=["zero", "loo"], default="zero")
    ap.add_argument("--set", choices=["new", "old"], default="new")
    ap.add_argument("--limit", type=int, default=0, help="只跑前 N 句")
    ap.add_argument("--provider", choices=["gemini", "claude"], default="gemini")
    ap.add_argument("--model", default=None, help="模型名稱；Gemini 可用逗號列出多個備援模型")
    ap.add_argument("--workers", type=int, default=3)
    args = ap.parse_args()

    items = load_old() if args.set == "old" else load_new()
    if args.limit:
        items = items[: args.limit]
    model = args.model or DEFAULT_MODELS[args.provider]
    print(f"共 {len(items)} 句標註回話，模式 {args.mode}，{args.provider}：{model}")

    if not args.run:
        system, user = build_prompt(items[0], args.mode)
        print("\n── 預覽第一句的提示詞 ──\n[system]\n" + system + "\n\n[user]\n" + user)
        print("\n這是預覽。加上 --run 才會真的呼叫 API。")
        return

    if args.provider == "gemini":
        key = gemini_key()
        if not key:
            sys.exit("找不到 GEMINI_API_KEY（環境變數或 server/.dev.vars）")
        call = lambda it: judge_gemini(key, model, it, args.mode)
    else:
        try:
            import anthropic
        except ImportError:
            sys.exit("請先安裝：pip install -r tools/requirements.txt")
        client = anthropic.Anthropic(max_retries=2)
        call = lambda it: judge(client, model, it, args.mode)
    done = [0]

    def work(it):
        r = call(it)
        done[0] += 1
        if done[0] % 20 == 0:
            print(f"  已完成 {done[0]} / {len(items)}")
        return r

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        results = list(pool.map(work, items))

    out_dir = ROOT / "tools" / "results"
    out_dir.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    report(items, results, out_dir / f"judge_{args.provider}_{args.set}_{args.mode}_{stamp}.csv")


if __name__ == "__main__":
    main()
