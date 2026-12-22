#!/usr/bin/env python3
"""Build a second set of county files from the counties' own, newer parcel maps.

    tools/venv/bin/python pipeline/county_maps.py            # after build.py
    tools/venv/bin/python pipeline/county_maps.py --check    # only download and compare, build nothing

Counties without a map of their own, or whose map isn't clearly newer than the
statewide file, keep the statewide (MARIS) records. Writes:
    data/packs/ms-county/          one parcel file per county that has its own map
    data/work/county/report.json   how each county's map compares with the statewide file
and adds what the app needs to know to app/public/data/ms/state.json.
"""

import argparse
import json
import shutil
from concurrent.futures import ProcessPoolExecutor

import geopandas as gpd
import numpy as np
import pandas as pd
import pyogrio
import shapely
from shapely.geometry import shape

from build import ACRE, APP, EQUAL_AREA, PARCEL_ZOOMS, ROOT, WORK, crosscheck, extract, load_counties, load_land, log, tippecanoe, write_parcels
from county_download import RAW, SOURCES, download
from county_records import comparable, newest, normalize, parcel_key
from owners import owner_class

FOLDER = WORK / "county"
PACKS = ROOT / "data" / "packs" / "ms-county"

# Bump when the published files change, so installed copies can tell.
COUNTY_VERSION = "2026.12"
# Ids from county maps start here, so an id alone says which source a parcel came from.
FIRST_ID = 500_000


def read(slug, num):
    """One county's own records, in the app's fields, with a comparison to the statewide file."""
    info = json.loads((RAW / f"{slug}.json").read_text())
    records, shapes = [], []
    with open(RAW / f"{slug}.geojsonl") as lines:
        for line in lines:
            feature = json.loads(line)
            if (feature["geometry"] or {}).get("coordinates"):
                shapes.append(shape(feature["geometry"]))
                records.append(normalize(feature["properties"]))
    fields = pd.DataFrame(records)
    changed = fields.pop("changed")
    parcels = gpd.GeoDataFrame(fields, geometry=shapes, crs=4326)
    parcels = parcels[parcels.area > 0].reset_index(drop=True)
    parcels.insert(0, "fid", num * 1_000_000 + FIRST_ID + np.arange(len(parcels)))
    parcels.insert(2, "cls", parcels.owner.map(owner_class))
    parcels["acres"] = (parcels.to_crs(EQUAL_AREA).area / ACRE).round(2)
    parcels["tax_year"] = ""
    write_parcels(parcels, slug, FOLDER)

    state = pyogrio.read_dataframe(WORK / "parcels" / f"{slug}.geojsonl", read_geometry=False)
    state["deed_date"] = pd.to_datetime(state.deed_date, errors="coerce").dt.strftime("%Y-%m-%d").fillna("")
    ours, theirs = (
        pd.DataFrame({"parcel": t.parcel.map(parcel_key), "owner": t.owner.map(comparable), "deed_date": t.deed_date})
        .query("parcel != '' and owner != ''").drop_duplicates("parcel").set_index("parcel")
        for t in (parcels, state)
    )
    both = ours.join(theirs, how="inner", rsuffix="_state")
    differs = both[both.owner != both.owner_state]
    # An edit date shared by most records is when the county reloaded its map, not when anything was sold.
    if changed.value_counts(normalize=True).iloc[0] > 0.5 and changed.mode()[0]:
        changed[:] = ""
    return {
        "slug": slug,
        "parcels": len(parcels),
        "statewide_parcels": len(state),
        "with_owner_pct": round(100 * float((parcels.owner != "").mean()), 1),
        "statewide_with_owner_pct": round(100 * float((state.owner != "").mean()), 1),
        "same_parcel_numbers_pct": round(100 * len(both) / max(1, len(ours)), 1),
        "owner_differs_pct": round(100 * len(differs) / max(1, len(both)), 1),
        # Where owners differ, a recent sale in the statewide file means the county's map missed it.
        # Around 10 to 20% is normal for a newer map, since some land sells twice.
        "missed_sales_pct": round(100 * float((differs.deed_date_state >= "2023-01-01").mean()), 1) if len(differs) else 0.0,
        "newest_deed": current(newest(parcels.deed_date)),
        "statewide_newest_deed": newest(state.deed_date),
        "newest_change": newest(changed),
        "layer_edited": info["layer_edited"],
        "downloaded": info["downloaded"],
        "terms": info["terms"],
        "classes": parcels.cls.value_counts().to_dict(),
    }


def current(date):
    """Some counties stopped filling in deed dates years ago. Those say nothing about how new the map is."""
    return date if date >= "2023-01-01" else ""


def verdict(r):
    """Why a county's own map shouldn't be offered, or nothing if it should."""
    if r["inside_county_pct"] < 97:
        return "parcels fall outside the county"
    if not 0.85 <= r["parcels"] / r["statewide_parcels"] <= 1.3:
        return "very different number of parcels"
    if r["with_owner_pct"] < min(85, r["statewide_with_owner_pct"] - 5):
        return "too many parcels without an owner"
    if r["missed_sales_pct"] > 40 or "" < r["newest_deed"] <= r["statewide_newest_deed"]:
        return "older than the statewide file"
    if r["owner_differs_pct"] < 2:
        return "almost the same as the statewide file"
    return ""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--jobs", type=int, default=4)
    a = ap.parse_args()

    everything = load_counties(False)
    chosen = everything[everything.slug.isin(SOURCES)]
    for slug in chosen.slug:
        download(slug)
    land = load_land(False).to_crs(EQUAL_AREA)
    n = len(chosen)
    with ProcessPoolExecutor(a.jobs) as pool:
        reports = list(pool.map(read, chosen.slug, chosen.num))
        for r, c in zip(reports, pool.map(crosscheck, chosen.slug, [land] * n, chosen.to_crs(EQUAL_AREA).geometry, [FOLDER] * n)):
            r.update(c)
            r["left_out"] = verdict(r)
            log(f"{r['slug']}: {r['left_out'] or 'ok, newest ' + (r['newest_deed'] or r['newest_change'] or 'unknown')}")
    (FOLDER / "report.json").write_text(json.dumps(reports, indent=1) + "\n")
    if a.check:
        return

    good = {r["slug"]: r for r in reports if not r["left_out"]}
    # Tiles on a county line hold both neighbours' parcels, so use the best records for each.
    folder = {slug: FOLDER if slug in good else WORK for slug in everything.slug}
    whole = FOLDER / "parcels.pmtiles"
    tippecanoe(whole, {k: [f / k / f"{slug}.geojsonl" for slug, f in folder.items()] for k in ("parcels", "labels")}, *PARCEL_ZOOMS)

    shutil.rmtree(PACKS, ignore_errors=True)
    PACKS.mkdir(parents=True)
    state = json.loads((APP / "state.json").read_text())
    state["countyVersion"] = COUNTY_VERSION
    outlines = everything.to_crs(4326).set_index("slug").geometry
    numbers = everything.set_index("slug").num
    for county in state["counties"]:
        county.pop("own", None)
        county["num"] = int(numbers[county["slug"]])
        r = good.get(county["slug"])
        if not r:
            continue
        cover = shapely.union(shapely.from_wkb((FOLDER / "cover" / f"{county['slug']}.wkb").read_bytes()), outlines[county["slug"]])
        region = FOLDER / "region.geojson"
        region.write_text(shapely.to_geojson(cover))
        pack = PACKS / f"{county['slug']}-parcels.pmtiles"
        extract(whole, pack, f"--region={region}")
        west, south, east, north = cover.bounds
        w, s, e, t = county["bounds"]
        county["bounds"] = [round(min(w, west), 4), round(min(s, south), 4), round(max(e, east), 4), round(max(t, north), 4)]
        county["own"] = {
            "parcels": r["parcels"],
            "bytes": pack.stat().st_size,
            "newest": max(r["newest_deed"], r["newest_change"]),
            "downloaded": r["downloaded"],
        }
    (APP / "state.json").write_text(json.dumps(state, separators=(",", ":")) + "\n")
    size = sum(c["own"]["bytes"] for c in state["counties"] if "own" in c)
    log(f"{len(good)} counties with their own map, {size / 1e9:.2f} GB; left out: {[r['slug'] for r in reports if r['left_out']]}")


if __name__ == "__main__":
    main()
