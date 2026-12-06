"""Compare an existing private export to the checked-in import assets, without changing data."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import unicodedata


def audit(folder):
    manifest = json.loads((folder / "manifest.json").read_bytes())
    raw = (folder / (manifest["sha256"] + ".json")).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == manifest["sha256"]
    data = json.loads(raw)
    assets = Path(__file__).resolve().parents[1] / "assets"
    phrases = json.loads((assets / "phrases.json").read_bytes())
    inverse = json.loads((assets / "phrase_verses.json").read_bytes())
    verses = {v["id"]: v for v in data["verses"]}
    issues, counts = [], Counter()
    grouped = {}
    for o in data["occurrences"]:
        grouped.setdefault(o["phrase_id"], []).append(o)

    def key(v):
        return v["verse_pk"][1:].replace("V", ":")

    def words(v, a, b):
        tokens = v["verse"].split(" ")
        if not 1 <= a <= b <= len(tokens):
            return None
        return "".join(c for c in " ".join(tokens[a-1:b]) if not unicodedata.category(c).startswith("M"))

    assert len(phrases) == len(data["phrases"])
    overlaps = Counter()
    for p in data["phrases"]:
        pid = p["phrase_id"]
        src = verses[p["source_verse_id"]]
        a, b = p["source_word_from"], p["source_word_to"]
        spec = phrases[str(pid)]
        assert spec["source"] == dict(key=key(src), **{"from": a, "to": b})
        source = words(src, a, b)
        if source is None:
            issues.append(dict(phrase=pid, verse=src["verse_pk"], kind="source bounds", start=a, end=b))
        rows = grouped[p["id"]]
        expected = Counter((k,x,y) for k, ranges in spec["ayah"].items() for x,y in ranges)
        for name,field,observed in [
            ("count","occurrences_count",len(rows)),
            ("ayahs","ayahs_count",len(spec["ayah"])),
            ("surahs","surahs_count",len({k.split(":")[0] for k in spec["ayah"]})),
        ]:
            assert spec[name] == p[field]
            if observed != p[field]:
                issues.append(dict(phrase=pid,kind=field,declared=p[field],observed=observed))
        actual = Counter()
        for r in rows:
            v = verses[r["verse_id"]]
            x,y = r["word_from"], r["word_to"]
            actual[key(v),x,y] += 1
            if pid not in inverse.get(key(v),[]):
                issues.append(dict(phrase=pid,occurrence=r["id"],verse=v["verse_pk"],kind="absent from inverse index"))
            part = words(v,x,y)
            reason = ("occurrence bounds" if part is None else "unresolved source" if source is None
                      else "different folded text" if part != source else "same folded text")
            counts[reason] += 1
            if reason != "same folded text":
                issues.append(dict(phrase=pid, occurrence=r["id"], verse=v["verse_pk"],kind=reason,start=x,end=y))
            for i in range(x,y+1): overlaps[v["id"],i] += 1
        assert expected == actual
    return dict(phrases=len(phrases), occurrences=len(data["occurrences"]), comparison=counts,
                overlappingWordPositions=sum(n>1 for n in overlaps.values()), unresolved=issues)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path)
    args = parser.parse_args()
    print(json.dumps(audit(args.export), indent=2))
