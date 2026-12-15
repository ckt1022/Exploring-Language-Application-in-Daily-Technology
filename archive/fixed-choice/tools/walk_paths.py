"""走完每個關卡的全部路徑，列出結局分布，並檢查計畫裡的條件。

執行：python3 tools/walk_paths.py
條件：
  1. 每關至少一條路徑和好、一條路徑吵架。
  2. 全選 +10 一定和好，全選 -10 一定吵架。
  3. 每條路徑都在三回合內走到結局。
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = json.loads((ROOT / "data" / "config.json").read_text(encoding="utf-8"))


def ending_of(harmony, last_score):
    """和 js/engine.js 的 endingOf 相同：最後一句不是 +10 時，最多只算冷戰。"""
    e = CONFIG["endings"]
    if harmony >= e["good"]["min"]:
        return "good" if last_score == 10 else "cold"
    if harmony >= e["cold"]["min"]:
        return "cold"
    return "fight"


def walk(sc):
    nodes = sc["nodes"]
    paths = []

    def go(nid, harmony, scores):
        node = nodes[nid]
        if node.get("ending"):
            paths.append((scores, harmony, ending_of(harmony, scores[-1])))
            return
        if len(scores) >= 3:
            paths.append((scores, harmony, "DEAD"))
            return
        for c in node["choices"]:
            h = max(CONFIG["minHarmony"], min(CONFIG["maxHarmony"], harmony + c["score"]))
            go(c["next"], h, scores + [c["score"]])

    go(sc["start"], CONFIG["startHarmony"], [])
    return paths


def main():
    problems = 0
    totals = {"good": 0, "cold": 0, "fight": 0}
    print(f"{'關卡':6s} {'路徑':>4s} {'和好':>4s} {'冷戰':>4s} {'吵架':>4s}  檢查")
    for f in sorted((ROOT / "data" / "scenarios").glob("*.json")):
        sc = json.loads(f.read_text(encoding="utf-8"))
        paths = walk(sc)
        cnt = {"good": 0, "cold": 0, "fight": 0, "DEAD": 0}
        for scores, h, end in paths:
            cnt[end] += 1
        for k in totals:
            totals[k] += cnt[k]
        issues = []
        if cnt["DEAD"]:
            issues.append(f"{cnt['DEAD']} 條死路")
        if not cnt["good"] or not cnt["fight"]:
            issues.append("缺少和好或吵架結局")
        for scores, h, end in paths:
            if all(s == 10 for s in scores) and end != "good":
                issues.append("全選 +10 沒有和好")
            if all(s == -10 for s in scores) and end != "fight":
                issues.append("全選 -10 沒有吵架")
            if len(scores) != 3:
                issues.append(f"路徑長度 {len(scores)}")
        problems += len(issues)
        print(f"{sc['id']:6s} {len(paths):4d} {cnt['good']:4d} {cnt['cold']:4d} {cnt['fight']:4d}  "
              + ("OK" if not issues else "；".join(sorted(set(issues)))))
    n = sum(totals.values())
    print(f"\n全部 {n} 條路徑：和好 {totals['good']}、冷戰 {totals['cold']}、吵架 {totals['fight']}")
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
