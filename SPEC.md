# Gather: point-intercept transect capture

Version 1 spec. Draft for review, 2026-12-14.
Items marked **[OPEN]** still need a decision.

## 1. Purpose

Gather records point-intercept transects, with a species list from a belt beside the tape, on a phone in the field. It produces one tidy Excel workbook, plus a KMZ, for the project folder.

Its main use is classifying vegetation to MCV alliance, often as a template community for a later revegetation plan. It is sometimes used for reveg monitoring.

It replaces an earlier single-file, single-project transect form. It does not replace fieldkit. If Gather works, it can later grow into a broader field app.

## 2. Users and devices

- One or two people per site: one reader on the tape, one recorder on the phone.
- Mostly iPhones, one Android.
- Installed from a web address to the home screen (a PWA). After the first load it works with no signal.
- Data stays on the phone until someone exports it. There are no accounts, no cloud and no sync.

## 3. Field method (what the app assumes)

**Transect.** The default is a 50 m tape read every 0.5 m, giving 100 marks at 0.5, 1.0 … 50.0 m. Length and interval can be set per transect. **Both lock once the first mark is recorded.** Every mark stores its own distance.

**The point.** A thin pin is lowered vertically at each mark, and you sight straight up for anything taller than the pin. The reader calls out every plant the pin touches, by layer. Pin type is the crew's choice; the app doesn't care.

**Layers at each mark:**

| Layer | What goes in it | How many |
|---|---|---|
| Tree | Trees. A hit can be flagged as seedling or sapling. | 0 or more species |
| Shrub | Woody, multi-branched, doesn't die back | 0 or more species |
| Herb | Grasses and forbs, native or weedy | 0 or more species |
| Ground | The surface the pin lands on | exactly 1 |

- A species' layer comes from its growth form automatically. CNPS says not to split one species across layers, except for young trees.
- Ground codes:

  | Code | Meaning |
  |---|---|
  | S | bare soil |
  | G | gravel (2 mm – 7.5 cm) |
  | R | rock (loose, > 7.5 cm) |
  | BR | bedrock |
  | L | litter (detached plant material) |
  | EL | embedded litter |
  | D | duff (decomposed organic layer) |
  | WD | woody debris (dead wood on the ground) |
  | M | moss |
  | LC | lichen / biotic crust |
  | PB | plant base |
  | W | water |

**Plant state, per hit.** The default is live. The user can change it to:
- **dried this year**, e.g. a senesced annual still standing
- **dead**, from prior years (snags and dead wood)

**No skipping.** "Next" stays locked until the mark has a ground code. A mark that genuinely can't be read (road, water, fence) uses "can't read" plus a reason. It is left out of every calculation and still appears in the data.

**Belt.** The strip 1 m on each side of the tape (100 m² on a 50 m tape). It records presence only. You can add belt species at any time while on the transect. Every species hit on the line counts as in the belt automatically.

**Transect placement and count** are the crew's judgment (representative, scaled to site size and number of communities). They are not part of the app.

## 4. What gets recorded

**Survey day** (set once):
- Job number (YY_NNNN) and site name
- Date (automatic)
- Reader and recorder names
- Notes

**Phone tag:** the user's initials, set once on install. They go into every transect ID and file name, so data from different phones never collides.

**Transect:**
- ID: automatic, e.g. `AM-T1`
- Community or polygon tag, e.g. "CSS north", "Isocoma patch 2"
- Length and interval
- Start and end location (see §6)
- Start and end time (automatic)
- Notes

**Mark:** distance, time, the hits (species, layer, state, seedling/sapling flag), the ground code, or "can't read" with its reason.

## 5. Species and unknowns

- Species are picked by search-as-you-type from a bundled offline list and never typed freehand. That prevents typos.
- Every hit stores a species **code**, not a name. Fixing a name once fixes it everywhere, on the phone or in the workbook.
- The species list carries each species' name, common name, growth form (which sets its layer) and native/non-native status. Status belongs to the species, not the hit.
- Unknowns follow the CNPS convention:
  - **UNK-1, UNK-2 …** with a short field description (e.g. "small yellow aster, glandular")
  - A "collected" flag
  - Partial IDs written with parentheses on the uncertain part, e.g. *Brassica (nigra)*. Genus-only entries like *Bromus* sp. are allowed.
- When an unknown is resolved (in the app, or in the workbook's Species sheet), every hit and belt entry follows.
- The species list combines two sources:
  - **ELMT's plant list:** 1,259 species from the ELMT plant deck. It has current Jepson names, with California native status and growth habit from Calflora, and it is ranked first in search.
  - **USDA PLANTS:** the rest of California's plants. Their growth habit comes from USDA. USDA's native status is for the lower 48 states, not California, so these species are marked "verify native status".
- Search matches the scientific name, the common name, the USDA symbol, and the field shorthand of the first letters of genus + species (e.g. `isme` → *Isocoma menziesii*).
- Field-added species are flagged as such.

## 6. Location

Each transect's start and end come from the phone's GPS, taken carefully:
- The app waits until the reported accuracy is within a threshold (default 5 m).
- It then averages fixes over at least about 15 seconds, showing live accuracy while it works.
- It records the averaged point, the accuracy and the number of fixes.
- "Accept anyway" exists, but the point is then flagged as low accuracy.

An optional **Garmin waypoint name** field sits next to each end, for when the Garmin is the authority.

Bearing is calculated from the start and end points.

## 7. Calculations

The unit is **the transect**. Results are never pooled across transects. Transects with the same community tag are also summarized together, as a mean with min/max and the number of transects. Marks marked "can't read" are excluded from the counts below.

Two switches at the top of the Results sheet feed every number:
- **Count dried-this-year as cover**: default **ON**
- **Count dead as cover**: default **OFF**

A hit "counts" if it is live, or if its state's switch is on.

| Result | Definition |
|---|---|
| Absolute cover, per species | marks with ≥1 counting hit of that species ÷ marks read × 100. A species counts once per mark even if it's hit in two layers. |
| Relative cover in layer, per species | the species' absolute cover in that layer ÷ the summed absolute cover of all species in that layer × 100. This is the number MCV membership rules use. |
| Total plant cover | marks with ≥1 counting plant hit ÷ marks read |
| Native cover | marks with ≥1 counting native hit ÷ marks read |
| Non-native cover | marks with ≥1 counting non-native hit ÷ marks read |
| Bare ground | marks with ground = S and no counting plant hit ÷ marks read |
| Ground cover by code | marks with each ground code ÷ marks read |
| Line richness / belt richness | number of species hit on the line / number of species in the belt |

- Native and non-native cover can add to more than total plant cover, because one mark can have both.
- Total plant cover and native cover sit in separate, clearly labeled columns.
- There is no hardcoded "focal species" or 50% rule. Relative cover in layer is reported for every species, so any MCV rule can be checked against it.
- The phone shows the same numbers live for the current transect.

## 8. Output

Exporting from the share sheet produces two files:

**`<job>_<initials>_<date>.xlsx`**, e.g. `26_0123_AM_2026-12-14.xlsx`. Sheets:

1. **Transects**: one row per transect: ID, community, length, interval, locations and accuracy, Garmin names, times, crew, notes.
2. **Points**: one row per mark: ground code, time, can't-read reason.
3. **Hits**: one row per hit: transect, mark, layer, species code, state.
4. **Belt**: one row per species per transect.
5. **Species**: code, name, common name, growth form, native status, ID status. **Editing a name or status here recalculates everything.**
6. **Results**: the two switches, a per-transect summary, per-community summary, and a species-by-transect table (absolute and relative-in-layer cover).

Rules for the workbook:
- Results are live Excel formulas, not pasted numbers. Changing a switch or fixing a species updates them.
- There is no summary block glued under the data, and no method or history tabs.

**`<job>_<initials>_<date>.kmz`**: one line per transect from start to end, labeled with ID and community. Low-accuracy ends are flagged.

The share sheet saves both files straight to the SharePoint project folder (through the OneDrive/SharePoint app or Files). Exporting never deletes anything. The app warns when there are changes that haven't been exported, and "erase" is only offered after a successful export.

## 9. App behavior

- Autosaves on every tap.
- Large tap targets for one-handed use in sun and gloves.
- The screen stays awake while on a transect, where the phone allows it.
- The mark screen shows the mark number and distance, the layer rows with the species hit so far, ground buttons, the belt "add" button and back/next.
- Moving back to an earlier mark and editing it is allowed.
- A running strip shows this transect's marks read, total plant cover, native cover and bare ground.

## 10. Build and hosting

- **No build step:** plain HTML/CSS/JS, a service worker for offline use, and a web manifest for install.
- The Excel and KMZ files are written by a small zip writer inside the app. There are no outside libraries, so there is nothing to break or update.
- Storage is the phone's IndexedDB, and the app asks the browser to make it persistent.
- Hosting is GitHub Pages, which provides the HTTPS address the PWA installs from. It holds only the app's code, never any field data.
- Repo: `Creosote-Vibe/gather`, public, served by GitHub Pages. The code is public; field data never is.

## 11. Not in version 1

- Transect placement or sample-size guidance
- Merging data across phones (the files are kept distinguishable instead)
- Photos and wildlife or special-status observations (those are fieldkit's job)
- Cloud sync and accounts
- Plant height per hit
- Automatic comparison against reveg success criteria. The Results sheet gives the numbers; the criteria live in the plan.
