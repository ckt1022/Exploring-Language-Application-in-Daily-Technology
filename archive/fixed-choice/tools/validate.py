"""檢查 data/scenarios/*.json 的格式。

執行：python3 tools/validate.py
有錯誤時以非零狀態結束。
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TAGS = json.loads((ROOT / "data" / "tags.json").read_text(encoding="utf-8"))
REQUIRED = ["id", "chapter", "title", "category", "difficulty", "context", "persona", "facts", "start", "nodes"]


def check(sc):
    errs = []
    for k in REQUIRED:
        if k not in sc:
            errs.append(f"缺少欄位 {k}")
    for i, line in enumerate(sc.get("prelude", [])):
        if line.get("from") not in ("me", "them", "system") or not line.get("text"):
            errs.append(f"prelude 第 {i + 1} 句格式錯誤")
    nodes = sc.get("nodes", {})
    if sc.get("start") not in nodes:
        errs.append("start 指向不存在的節點")
    for nid, node in nodes.items():
        has_partner = bool(node.get("partner")) or bool(node.get("partner_pool"))
        if not has_partner:
            errs.append(f"{nid}: 沒有對方台詞")
        if node.get("ending"):
            if node.get("choices"):
                errs.append(f"{nid}: 結局節點不應有選項")
            continue
        choices = node.get("choices", [])
        if len(choices) != 3:
            errs.append(f"{nid}: 選項數量是 {len(choices)}，應為 3")
        scores = sorted(c.get("score") for c in choices)
        if scores != [-10, 0, 10]:
            errs.append(f"{nid}: 分數組合是 {scores}，應為 -10/0/+10 各一")
        for c in choices:
            if not c.get("text"):
                errs.append(f"{nid}: 有選項沒有文字")
            if c.get("tag") not in TAGS:
                errs.append(f"{nid}: 未知標籤 {c.get('tag')}")
            if c.get("next") not in nodes:
                errs.append(f"{nid}: next 指向不存在的節點 {c.get('next')}")
    # 每個節點都要能從起點走到
    seen, stack = set(), [sc.get("start")]
    while stack:
        nid = stack.pop()
        if nid in seen or nid not in nodes:
            continue
        seen.add(nid)
        stack.extend(c["next"] for c in nodes[nid].get("choices", []))
    for nid in nodes:
        if nid not in seen:
            errs.append(f"{nid}: 從起點走不到這個節點")
    return errs


def main():
    files = sorted((ROOT / "data" / "scenarios").glob("*.json"))
    total = 0
    for f in files:
        sc = json.loads(f.read_text(encoding="utf-8"))
        errs = check(sc)
        total += len(errs)
        status = "OK" if not errs else f"{len(errs)} 個錯誤"
        print(f"{f.name:10s} {status}")
        for e in errs:
            print("   -", e)
    print(f"\n共檢查 {len(files)} 個檔案，{total} 個錯誤。")
    sys.exit(1 if total else 0)


if __name__ == "__main__":
    main()
