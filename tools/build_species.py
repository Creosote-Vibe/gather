"""Build species.json for Gather.

Sources:
  1. ELMT plant list: the review sheet of the ELMT SoCal Plants deck. It has Jepson names, California native
     status and growth habit from Calflora, in order of how often ELMT reports record each species.
  2. USDA PLANTS: every California plant symbol, with growth habit and native status from the PLANTS
     API (fetched by usda_fetch.py into a JSONL cache). USDA native status is lower-48-wide, not California.

Output rows: [code, scientific name, common name, layer T/S/H, native N/I/?, source E/U, 0 (unused: no usage ordering is published), aliases "a|b",
              see-also: for a USDA entry, the ELMT-list name it is probably an older name for]

usage: python -I build_species.py <elmt review sheet.csv> <usda_ca.jsonl> <out species.json>
         [--prev released species.json] [--syn gbif synonyms.json]

CODES ARE PERMANENT. Phones store hits by code, so a code must never change or disappear once released.
Pass the released species.json as --prev: every name already in it keeps its code, and any old
code whose name has dropped out of the sources is carried forward unchanged.

USDA lags Jepson, so some ELMT names are filed in USDA under an older name. --syn (from gbif_synonyms.py)
merges those, so one plant never has two codes, and keeps the old names as search aliases.
"""
import csv, json, os, re, sys
from collections import Counter

import argparse
ap = argparse.ArgumentParser()
ap.add_argument("elmt"); ap.add_argument("usda"); ap.add_argument("out")
ap.add_argument("--prev", help="the released species.json, so codes never change")
ap.add_argument("--syn", help="GBIF synonyms for ELMT names USDA doesn't know (gbif_synonyms.py)")
args = ap.parse_args()
elmt_path, usda_path, out_path, prev_path = args.elmt, args.usda, args.out, args.prev
SYN = json.load(open(args.syn, encoding="utf-8")) if args.syn else {}

def norm(name):
    n = name.lower().replace("×", "").replace(" subsp. ", " ssp. ")
    n = re.sub(r"\s+", " ", n).strip()
    return n

RANKS = {"var.", "ssp.", "subsp.", "f.", "x", "×"}
def stems(name):
    """First five letters of every epithet (not the genus or rank words)."""
    return {w[:5] for w in norm(name).split()[1:] if w not in RANKS}

def usda_layer(habits):
    hs = set(habits or [])
    if hs & {"Nonvascular", "Lichenous"} and not hs - {"Nonvascular", "Lichenous"}:
        return None
    if "Tree" in hs and not hs & {"Shrub", "Subshrub"}:
        return "T"
    if hs & {"Shrub", "Subshrub"}:
        return "S"
    if "Tree" in hs:
        return "T"
    return "H"

def usda_native(pairs):
    l48 = [s for r, s in pairs if r == "L48"]
    if not l48:
        return "?"
    s = l48[0]
    if "N" in s and "I" not in s:
        return "N"
    if "I" in s and "N" not in s:
        return "I"
    return "?"

prev = {}  # norm(name) -> released row
if prev_path and os.path.exists(prev_path):
    for row in json.load(open(prev_path, encoding="utf-8")):
        prev[norm(row[1])] = row

# ---- USDA ----
usda = {}
for line in open(usda_path, encoding="utf-8"):
    r = json.loads(line)
    if r.get("error"):
        continue
    if r.get("accepted_id") and r.get("id") and r["accepted_id"] != r["id"]:
        continue  # synonym
    usda[norm(r["sci"])] = r

# ---- ELMT ----
ELMT_HABIT = {"Tree": "T", "Shrub": "S", "Cactus": "S", "Annual herb": "H", "Perennial herb": "H", "Grass": "H",
              "Grass-like (sedge/rush)": "H", "Fern or fern ally": "H", "Herb": "H"}
HERB_LAYER_KEEP = {"Carpobrotus edulis"}  # MCV: Carpobrotus edulis herbaceous semi-natural alliance
rows, used_codes, elmt_names, merged_usda, see_also = [], set(), set(), {}, {}
with open(elmt_path, encoding="utf-8-sig") as f:
    elmt_rows = list(csv.DictReader(f))
elmt_names_all = {norm(r["scientific"]) for r in elmt_rows}  # never merge one ELMT species into another
layer_moves = []
if True:
    for i, r in enumerate(elmt_rows):
        habit = r["habit"]
        if habit.startswith("Moss"):
            continue
        sci = r["scientific"].strip()
        n = norm(sci)
        u = usda.get(n)
        habit_src = u  # USDA record used only for growth habit
        aliases = [s for s in SYN.get(sci, []) if norm(s) != n]
        if not u:  # USDA may file it under an older name: merge, so one plant has one code
            # Only when an epithet carries over (genus moves, gender endings). GBIF lumps more than
            # Jepson, so a different-epithet synonym can be a different plant: those stay aliases only.
            cands = []
            for s in aliases:  # each synonym, then its two-word species name
                for c in (s, " ".join(s.split()[:2])):
                    if c not in cands:
                        cands.append(c)
            for s in cands:
                if norm(s) in usda and norm(s) not in elmt_names_all and not habit_src:
                    habit_src = usda[norm(s)]
                if not (stems(s) & stems(sci)):
                    if norm(s) in usda and norm(s) not in elmt_names_all:
                        see_also.setdefault(norm(s), sci)
                    continue
                if norm(s) in usda and norm(s) not in merged_usda and norm(s) not in elmt_names_all:
                    u = usda[norm(s)]; merged_usda[norm(s)] = sci; habit_src = u
                    print(f"  merged USDA {u['sci']} ({u['symbol']}) into {sci}")
                    break
        if habit in ELMT_HABIT:
            layer = ELMT_HABIT[habit]
            # Calflora calls some subshrubs "perennial herb" (deerweed). Woody plants belong in the shrub
            # layer for MCV relative cover, so USDA's shrub/subshrub habit wins for perennials.
            # Only when USDA calls it purely woody (never also forb/herb), and not for plants MCV treats as
            # herbaceous alliances.
            hs = set(habit_src["habits"]) if habit_src else set()
            if (habit == "Perennial herb" and hs & {"Shrub", "Subshrub"} and not hs & {"Forb/herb", "Graminoid"}
                    and sci not in HERB_LAYER_KEEP):
                layer = "S"; layer_moves.append(f"{sci} (USDA: {', '.join(habit_src['habits'])})")
        else:  # Succulent, Vine: USDA decides, else herb
            layer = (usda_layer(habit_src["habits"]) if habit_src else None) or "H"
        o = r["origin"]
        native = "N" if o.startswith("Native") else "I" if (o.startswith("Non-native") or o.startswith("not treated")) else "?"
        code = prev[n][0] if n in prev else (u["symbol"] if u else None)
        if not code or code in used_codes:
            base = "E-" + re.sub(r"[^A-Z]", "", "".join(w[:3] for w in sci.upper().split()[:2]))
            code, k = base, 1
            while code in used_codes:
                k += 1; code = f"{base}{k}"
        used_codes.add(code)
        elmt_names.add(n)
        rows.append([code, sci, r["common"].strip(), layer, native, "E", 0, "|".join(aliases), ""])

n_elmt = len(rows)
for n, u in sorted(usda.items()):
    if n in elmt_names or n in merged_usda:
        continue
    layer = usda_layer(u["habits"])
    if layer is None:
        continue
    code = prev[n][0] if n in prev else u["symbol"]
    if code in used_codes:
        continue
    used_codes.add(code)
    sci = u["sci"].replace("ssp.", "subsp.")
    rows.append([code, sci, (u.get("common") or "").strip(), layer, usda_native(u["native"]), "U", 0, "", see_also.get(n, "")])

# carry forward released codes whose names dropped out of the sources
kept = 0
for n, row in prev.items():
    if row[0] not in used_codes:
        used_codes.add(row[0]); rows.append(row); kept += 1
if kept:
    print(f"carried forward {kept} released codes no longer in the sources")

for r in rows:
    r[6] = 0
rows.sort(key=lambda r: (r[5] != "E", r[1].lower()))  # alphabetical, so file order says nothing about usage
json.dump(rows, open(out_path, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(f"{len(layer_moves)} ELMT 'perennial herb' species put in the shrub layer:")
for m in layer_moves:
    print("  layer->shrub:", m)
print(f"{len(rows)} species: {n_elmt} ELMT, {len(rows) - n_elmt} USDA; {len(merged_usda)} USDA old names merged into ELMT entries")
print("layers", Counter(r[3] for r in rows))
print("native", Counter((r[5], r[4]) for r in rows))
