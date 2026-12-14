# Gather

Gather is an offline phone app for point-intercept vegetation transects, with a belt species list. It turns a day's transects into one Excel workbook and a KMZ for the project folder. The design is in [SPEC.md](SPEC.md).

## Install on a phone

**App link: https://creosote-vibe.github.io/gather/** (or scan the code below with the phone camera).
Install from that address, not from this GitHub page: installing from github.com installs GitHub's own app.

<img src="install-qr.png" width="180" alt="QR code for the Gather app link">

The phone needs signal the first time. After that the app runs with none.

- **iPhone:** open the app's address in **Safari**. Tap **Share**, then **Add to Home Screen**, and always open Gather from that icon. Data entered in a Safari tab stays in Safari and does not carry over to the installed app.
- **Android:** open the address in Chrome and tap **Install** (or ⋮ → Add to Home screen).

On first open, enter your initials. They go into every transect ID (`AM-T1`) and every file name, so files from different phones never collide.

## In the field

1. **New survey day.** Enter the job number, site, reader and recorder.
2. **New transect.** Set the community or polygon, tape length and interval (default 50 m at 0.5 m).
3. **Capture start location.** The phone waits for ±5 m or better, then averages for 15 seconds. You can also type the Garmin waypoint name.
4. **Read each mark:**
   - Tap every species the pin touches.
     - Species already used on this transect appear as buttons.
     - **+ Species** searches the full list. Typing `isme` finds *Isocoma menziesii*.
   - Tap a hit to mark it **dried this year** or **dead**, or a tree as sapling or seedling.
   - Pick exactly one **ground** code. **Next** stays locked until you do.
   - **Can't read** is for marks on a road, in water and the like. They stay in the data but are left out of the math.
5. **Belt:** add species from the 1 m strip on each side at any time. Species hit on the line are included automatically.
6. **Unknowns:** use **+ Unknown**, give a short description, and flag it if a specimen was collected. Later, resolve it under **Species & unknowns**, or fix it in the workbook's Species sheet.
7. **Capture the end location** at the far end of the tape.

## Export

Tap **Export** on the survey day and save both files to the project folder in SharePoint:

- **`<job>_<initials>_<date>.xlsx`**:
  - **Results** has cover per transect, the per-community means and the species cover table.
  - **C3 and C4** switch whether dried-this-year and dead plants count as cover.
  - Fixing a name, layer or native status on the **Species** sheet recalculates everything.
- **`<job>_<initials>_<date>.kmz`** has the transect lines, with low-accuracy ends flagged.

Export often. The data lives only on the phone until it is exported. **Settings → Save a full backup** writes everything to a JSON file that **Restore** can load on any phone.

## Maintaining it

- **App code** is plain HTML, CSS and JavaScript, with no build step and no libraries. `export.js` holds the calculations and the Excel/KMZ writers. The cached numbers in the workbook and the phone's live numbers come from the same functions that mirror the Excel formulas.
- **Releasing a change:** bump `VERSION` in `sw.js` (and `app.js`), then push. Phones pick up the new version the next time they open the app with signal.
- **Species list:** `species.json` is built by `tools/build_species.py` from the ELMT plant list (the plant deck's review sheet) and USDA PLANTS (cached by `tools/usda_fetch.py`). **Species codes are permanent.** Rebuild with `python -I tools/build_species.py <elmt list.csv> <usda_ca.jsonl> species.json --prev <released species.json> --syn tools/gbif_synonyms.json`. Always pass `--prev` so existing codes are kept. `tools/gbif_synonyms.py` refreshes the synonym file. The list is alphabetical; it carries no usage ordering.
- **Testing:** serve the folder with `python -m http.server` and open it on `localhost`. A service worker needs a real browser such as Chrome or Safari; embedded previews may not run one.

## Data sources

- **ELMT plant list:** Jepson eFlora names, with California native status and growth habit from Calflora.
- **USDA PLANTS Database:** public domain. USDA native status covers the lower 48 states and is flagged in the app for checking against California.
