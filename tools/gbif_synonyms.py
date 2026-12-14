"""Fetch GBIF synonyms for ELMT-list names that USDA PLANTS doesn't recognise (USDA lags Jepson).
Output JSON: {elmt name: [synonym canonical names]}. Resumable.
usage: python -I gbif_synonyms.py <species.json> <out synonyms.json>
"""
import json, os, sys, time, urllib.parse, urllib.request

species_path, out_path = sys.argv[1:3]
rows = json.load(open(species_path, encoding="utf-8"))
names = [r[1] for r in rows if r[5] == "E" and r[0].startswith("E-")]
out = json.load(open(out_path, encoding="utf-8")) if os.path.exists(out_path) else {}

def get(url):
    for a in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "plant-list-builder"}), timeout=30) as r:
                return json.load(r)
        except Exception:
            time.sleep(2 * (a + 1))
    return None

for i, name in enumerate(names):
    if name in out:
        continue
    m = get("https://api.gbif.org/v1/species/match?kingdom=Plantae&name=" + urllib.parse.quote(name)) or {}
    key = m.get("acceptedUsageKey") or m.get("usageKey")
    syns = set()
    if key:
        acc = get(f"https://api.gbif.org/v1/species/{key}") or {}
        if acc.get("canonicalName") and acc["canonicalName"] != name:
            syns.add(acc["canonicalName"])
        off = 0
        while True:
            s = get(f"https://api.gbif.org/v1/species/{key}/synonyms?limit=100&offset={off}") or {}
            for r in s.get("results", []):
                if r.get("canonicalName"):
                    syns.add(r["canonicalName"])
            if s.get("endOfRecords", True):
                break
            off += 100
    syns.discard(name)
    out[name] = sorted(syns)
    if i % 25 == 0:
        json.dump(out, open(out_path, "w", encoding="utf-8"), indent=0)
        print(i, name, len(syns), flush=True)
json.dump(out, open(out_path, "w", encoding="utf-8"), indent=0)
print("done", len(out))
