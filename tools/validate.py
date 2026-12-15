"""檢查 data/scenarios.json 的格式與角色立場。執行：python3 tools/validate.py"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCENARIOS = json.loads((ROOT / "data" / "scenarios.json").read_text(encoding="utf-8"))
TAGS = json.loads((ROOT / "data" / "tags.json").read_text(encoding="utf-8"))
REQUIRED = ["id", "chapter", "title", "category", "difficulty", "context", "truth", "prelude", "opening",
            "persona", "facts", "need", "hints", "examples", "voice"]


def check(s):
    errs = [f"缺少欄位 {k}" for k in REQUIRED if not s.get(k)]
    if errs:
        return errs
    if any(l["from"] not in ("me", "them", "system") or not l["text"] for l in s["prelude"]):
        errs.append("prelude 格式錯誤")
    # 開場前最後一句要是玩家說的：玩家先惹到對方，對方才生氣
    if s["prelude"][-1]["from"] != "me":
        errs.append("prelude 最後一句應該是玩家說的")
    # 只給 AI 看的欄位不能出現「你」，否則 AI 會以為在說自己
    for k in ("persona", "facts", "unknown", "need"):
        if "你" in s.get(k, "").replace("「誰叫你」", "").replace("「你怎麼每次都這樣」", ""):
            errs.append(f"{k} 出現「你」，請改用「玩家／對方」")
    if len(s["hints"]) != 3:
        errs.append("hints 應為 3 個")
    if [e["score"] for e in s["examples"]] != [10, 5, 0, -5, -10]:
        errs.append("examples 應依序為五個量級")
    for e in s["examples"]:
        if e["tag"] not in TAGS:
            errs.append(f"未知標籤 {e['tag']}")
        elif TAGS[e["tag"]]["dir"] != (e["score"] > 0) - (e["score"] < 0):
            errs.append(f"標籤「{e['tag']}」和分數 {e['score']} 方向不一致")
    if not s["voice"].get("angry") or not s["voice"].get("soft"):
        errs.append("voice 要有 angry 與 soft")
    return errs


def main():
    total = 0
    for s in SCENARIOS:
        errs = check(s)
        total += len(errs)
        print(f"{s['id']} {s['title']}：{'OK' if not errs else '；'.join(errs)}")
    if len({s["id"] for s in SCENARIOS}) != len(SCENARIOS):
        total += 1
        print("有重複的 id")
    print(f"\n共 {len(SCENARIOS)} 關，{total} 個錯誤。")
    sys.exit(1 if total else 0)


if __name__ == "__main__":
    main()
