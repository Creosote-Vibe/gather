"""Fetch USDA PLANTS growth habit, duration and native status for every CA plant symbol.
Resumable: appends to a JSONL cache and skips symbols already fetched.
usage: python -I usda_fetch.py taxa.json out.jsonl
"""
import json, sys, time, urllib.request, concurrent.futures as cf, os, re, threading

taxa_path, out_path = sys.argv[1], sys.argv[2]
taxa = [t for t in json.load(open(taxa_path, encoding="utf-8")) if t["iconic_group"] == "Plantae"]
done = set()
if os.path.exists(out_path):
    for line in open(out_path, encoding="utf-8"):
        try: done.add(json.loads(line)["symbol"])
        except Exception: pass
todo = [t for t in taxa if t["usda_symbol"] not in done]
print(f"{len(taxa)} plants, {len(done)} cached, {len(todo)} to fetch", flush=True)
lock = threading.Lock()
out = open(out_path, "a", encoding="utf-8")

def strip(s): return re.sub(r"<[^>]+>", "", s or "").strip()

def get(t):
    sym = t["usda_symbol"]
    url = f"https://plantsservices.sc.egov.usda.gov/api/PlantProfile?symbol={sym}"
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "plant-list-builder"}), timeout=30) as r:
                d = json.load(r)
            rec = {"symbol": sym, "sci": t["sci_name"], "common": t["common_name"], "family": t["family"],
                   "usda_sci": strip(d.get("ScientificName")), "rank": d.get("Rank"),
                   "accepted_id": d.get("AcceptedId"), "id": d.get("Id"),
                   "durations": d.get("Durations") or [], "habits": d.get("GrowthHabits") or [],
                   "native": [(n.get("Region"), n.get("Status")) for n in (d.get("NativeStatuses") or [])]}
            with lock:
                out.write(json.dumps(rec) + "\n"); out.flush()
            return True
        except Exception as e:
            time.sleep(2 * (attempt + 1))
    with lock:
        out.write(json.dumps({"symbol": sym, "sci": t["sci_name"], "error": True}) + "\n"); out.flush()
    return False

n = 0
with cf.ThreadPoolExecutor(4) as ex:
    for ok in ex.map(get, todo):
        n += 1
        if n % 500 == 0: print(n, flush=True)
print("done", n, flush=True)
