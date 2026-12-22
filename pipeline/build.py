#!/usr/bin/env python3
"""Turn public Mississippi GIS data into offline map files.

    tools/venv/bin/python pipeline/build.py              # all 82 counties
    tools/venv/bin/python pipeline/build.py scott leake  # just a few, for development

Writes:
    app/public/data/ms/   small statewide files that ship inside the app
    data/packs/ms/        detailed files per county, downloaded separately
    data/work/report.json quality checks for every county

Downloads are cached in data/raw; pass --refresh to fetch them again.
"""

import argparse
import datetime
import json
import re
import subprocess
import sys
import urllib.parse
import urllib.request
import zipfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import pyogrio
import shapely

from owners import clean, owner_class

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
WORK = ROOT / "data" / "work"
PACKS = ROOT / "data" / "packs" / "ms"
APP = ROOT / "app" / "public" / "data" / "ms"
BIN = ROOT / "tools" / "bin"

MARIS = "https://maris.mississippi.edu/MARISdata"
MARIS_GIS = "https://gis.mississippi.edu/server/rest/services"
PADUS = "https://edits.nationalmap.gov/arcgis/rest/services/PAD-US/PAD_US_4_1/MapServer/0"

EQUAL_AREA = 5070  # metres, used for every area figure
ACRE = 4046.8564224

# Bump when the published county files change, so installed copies can tell.
DATA_VERSION = "2024.1"
OVERVIEW_ZOOM = 11  # the bundled statewide basemap stops here; county files carry on
PARCEL_ZOOMS = ("-Z13", "-z15")

# What each Wildlife Management Area zone type means for a hunter. Anything not
# listed is treated as "limited", so a new type can't be mistaken for open land.
WMA_OPEN = {
    "WMA": "", "WMA tobe": "", "WMA ZONE2": "", "USFS": "", "16 section lease 2015": "",
    "Dog Hunting Area": "dog hunting area", "Still Hunting Area": "still hunting area",
    "Waterfowl": "waterfowl area", "Greentree": "greentree reservoir", "Greentree System": "greentree reservoir",
    "IMPOUNDMENT": "impoundment", "Lake": "lake",
}
WMA_LIMITED = {
    "Refuge": "refuge", "Restricted Area": "restricted area", "SP": "state park",
    "Handicap Area": "hunters with disabilities only", "handicapped": "hunters with disabilities only",
    "YOUTH AND HANDICAP": "youth and hunters with disabilities only",
}


def log(msg):
    print(f"[build] {msg}", flush=True)


# ---- Fetching ------------------------------------------------------------


def fetch(url, timeout):
    # Some government servers reject urllib's default client name.
    return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "gis-data-fetch/1.0"}), timeout=timeout)


def download(url, dest, refresh=False):
    if dest.exists() and not refresh:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    log(f"downloading {url}")
    tmp = dest.with_suffix(dest.suffix + ".part")
    with fetch(url, 300) as r, open(tmp, "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
    tmp.rename(dest)
    return dest


def shapefile(zip_path):
    """Unpack a zipped shapefile next to the zip and return the .shp path."""
    folder = zip_path.with_suffix("")
    if not folder.exists():
        with zipfile.ZipFile(zip_path) as z:
            z.extractall(folder)
    shp = next(p for p in folder.rglob("*") if p.suffix.lower() == ".shp")
    # A shapefile's parts must share one name; some counties mix upper and lower case.
    for part in list(shp.parent.iterdir()):
        stem, dot, rest = part.name.partition(".")
        if stem != shp.stem and stem.lower() == shp.stem.lower():
            part.rename(part.with_name(shp.stem + dot + rest))
    return shp


def arcgis(layer, dest, refresh=False, **params):
    """Download every matching feature of an ArcGIS layer as WGS84 GeoJSON."""
    if not dest.exists() or refresh:
        params = {"where": "1=1", "outFields": "*", "outSR": 4326, "f": "geojson", **params}
        features, offset = [], 0
        while True:
            # Older servers reject any paging parameter, so only send it when needed.
            q = urllib.parse.urlencode({**params, "resultOffset": offset} if offset else params)
            with fetch(f"{layer}/query?{q}", 300) as r:
                page = json.load(r)
            if "error" in page:
                sys.exit(f"{layer}: {page['error']}")
            features += page["features"]
            more = page.get("exceededTransferLimit") or page.get("properties", {}).get("exceededTransferLimit")
            if not more or not page["features"]:
                break
            offset += len(page["features"])
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(json.dumps({"type": "FeatureCollection", "features": features}))
        log(f"fetched {len(features)} features from {layer}")
    return pyogrio.read_dataframe(dest)


# ---- Counties ------------------------------------------------------------


def load_counties(refresh):
    name = "MS_CountyBoundaries_2015.zip"
    raw = pyogrio.read_dataframe(shapefile(download(f"{MARIS}/Boundaries/{name}", RAW / "counties" / name, refresh)))
    raw = raw[raw.CONAME.notna()]  # unnamed records are open water in the Sound
    names = raw.CONAME.str.replace("_", " ").replace({"Desoto": "DeSoto"})
    out = gpd.GeoDataFrame(
        {"name": names, "slug": names.str.lower().str.replace(" ", "-")}, geometry=raw.geometry, crs=raw.crs
    ).sort_values("slug", ignore_index=True)
    assert len(out) == 82 and out.slug.is_unique, f"expected 82 counties, found {len(out)}"

    out["num"] = range(1, 83)
    return out


def county_zip(slug, refresh):
    key = {"pearl-river": "PEARLRIVER"}.get(slug, slug.upper().replace("-", "_"))
    name = f"MDEQ_{key}_PARCELS_24.zip"
    return download(f"{MARIS}/Parcels/County_Parcels_by_Year/MS_County_Parcels_2024/{name}", RAW / "parcels" / name, refresh)


def text(series):
    return series.map(clean)


def write_parcels(parcels, slug, folder):
    """Write a county's parcels, owner labels and coverage area for the tile step."""
    parcels = parcels.to_crs(4326)
    labels = parcels.loc[parcels.owner != "", ["fid", "owner", "acres", "geometry"]].copy()
    labels.geometry = labels.geometry.make_valid().representative_point()
    write_lines(parcels, folder / "parcels" / f"{slug}.geojsonl")
    write_lines(labels, folder / "labels" / f"{slug}.geojsonl")

    # The area a county's download must cover: every ~1 km cell that holds a parcel.
    b = np.floor(parcels.bounds.to_numpy() * 100).astype(int)
    cells = {(x, y) for x0, y0, x1, y1 in b for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)}
    cover = shapely.union_all([shapely.box(x / 100, y / 100, (x + 1) / 100, (y + 1) / 100) for x, y in cells])
    (folder / "cover").mkdir(parents=True, exist_ok=True)
    (folder / "cover" / f"{slug}.wkb").write_bytes(shapely.to_wkb(cover))
    return parcels


def build_county(slug, num, refresh):
    """Write one county's parcels as GeoJSON lines and return its quality report."""
    raw = pyogrio.read_dataframe(shapefile(county_zip(slug, refresh)))
    total = len(raw)
    raw = raw[raw.geometry.notna() & ~raw.geometry.is_empty].reset_index(drop=True)
    city, st, zipcode = text(raw.MCITY1), text(raw.MSTATE1), text(raw.MZIP1)
    sec, twp, rng = text(raw.SECTION), text(raw.TWSP), text(raw.RANGE)
    dates = pd.to_datetime(raw.DEEDDATE, errors="coerce", format="mixed")
    dates = dates.where(dates.dt.year.between(1800, datetime.date.today().year))
    parcels = gpd.GeoDataFrame(
        {
            "fid": num * 1_000_000 + np.arange(1, len(raw) + 1),
            "owner": text(raw.OWNNAME),
            "cls": raw.OWNNAME.map(owner_class),
            # The first address line is often a second owner or "care of" name.
            "addr1": text(raw.MAILADD1),
            "addr2": text(raw.MAILADD2),
            "city": [clean(f"{c}, {s} {z}") if c else "" for c, s, z in zip(city, st, zipcode)],
            "site": text(raw.SITEADD).str.replace(r"^0( |$)", "", regex=True),
            "parcel": text(raw.PARNO),
            "acres": (raw.geometry.to_crs(EQUAL_AREA).area / ACRE).round(2),
            "tax_acres": pd.to_numeric(raw.TAXACRES, errors="coerce").fillna(0).round(2),
            "legal": text(raw.LEGLDESC),
            "deed": text(raw.DEEDREF).replace("-", ""),
            "deed_date": dates.dt.strftime("%Y-%m-%d").fillna(""),
            "str": [f"S{s} T{t} R{r}" if s and t and r else "" for s, t, r in zip(sec, twp, rng)],
            "tax_year": text(raw.TAXYEAR),
        },
        geometry=raw.geometry,
        crs=raw.crs,
    )
    parcels = write_parcels(parcels, slug, WORK)
    return {
        "slug": slug,
        "source_records": total,
        "parcels": len(parcels),
        "with_owner": int((parcels.owner != "").sum()),
        "tax_year": parcels.tax_year.mode()[0],
        "acres": round(float(parcels.acres.sum())),
        "classes": parcels.cls.value_counts().to_dict(),
    }


# ---- Public land, WMAs and 16th Section land -------------------------------


def polygons(gdf):
    """Repair geometries and keep only their polygon parts."""
    gdf = gdf.copy()
    gdf.geometry = gdf.geometry.make_valid()
    gdf = gdf.explode(index_parts=False)
    return gdf[gdf.geom_type == "Polygon"].reset_index(drop=True)


def load_wmas(refresh):
    name = "MS_WildlifeManagementAreas_2026.zip"
    wma = pyogrio.read_dataframe(shapefile(download(f"{MARIS}/Boundaries/{name}", RAW / "wma" / name, refresh))).to_crs(4326)
    zone = text(wma.TYPE)
    area = text(wma.Name_Zoom)
    # Unlabelled slivers and river sandbars aren't hunting areas.
    keep = (area != "") & (zone != "") & (zone != "SANDBAR")
    wma, zone, area = wma[keep].copy(), zone[keep], area[keep]

    def sort(z):
        if z == "PRIVATE":
            return "wma_private", ""
        if z in WMA_OPEN:
            return "wma", WMA_OPEN[z]
        if z in WMA_LIMITED:
            return "wma_limited", WMA_LIMITED[z]
        if z.upper().startswith("NO HUNTING"):
            return "wma_limited", "no hunting"
        return "wma_limited", "special rules"

    wma["kind"], wma["detail"] = zip(*zone.map(sort))
    tidy = area.map(lambda a: a.title() if a.isupper() else a[0].upper() + a[1:])
    wma["name"] = tidy.where(tidy.str.contains(r"\b(?:WMA|SP|State Park|Area|Range)$", case=False), tidy + " WMA")
    wma["name"] = wma.name.str.replace(r"\bSP$", "State Park", regex=True).str.replace(r"\bWma\b", "WMA", regex=True)
    wma["src"] = "MDWFP / MARIS 2026"
    unknown = sorted(set(zone) - set(WMA_OPEN) - set(WMA_LIMITED) - {"PRIVATE"} - {z for z in zone if z.upper().startswith("NO HUNTING")})
    log(f"WMA zones: {wma.kind.value_counts().to_dict()}; shown as 'special rules': {unknown}")
    return wma


def load_land(refresh):
    pad = arcgis(PADUS, RAW / "ms" / "padus.geojson", refresh, where="State_Nm='MS'")
    # Left out: 16th Section land, which PAD-US tags "Open Access" although its
    # hunting rights are leased (Miss. Secretary of State); private and nonprofit
    # land; and 2012 WMA outlines, which the state's own 2026 file replaces.
    outdated = pad.GIS_Src.str.contains("WPAs2012", na=False)
    pad = pad[(pad.Mang_Name != "SLB") & ~pad.Own_Type.isin(["PVT", "NGO"]) & ~outdated].copy()
    # "UNK" owners here are all Corps of Engineers and TVA projects.
    pad["kind"] = pad.Own_Type.map({"FED": "federal", "UNK": "federal", "STAT": "state"}).fillna("local")
    pad["name"] = text(pad.Unit_Nm)
    pad["detail"] = pad.Pub_Access.map({"OA": "open", "RA": "restricted", "XA": "closed", "UK": "unknown"}).fillna("unknown")
    pad["src"] = "USGS PAD-US 4.1"
    # The same refuge can be listed twice under different programs.
    pad.geometry = pad.geometry.make_valid()
    pad = pad.dissolve(by=["kind", "name", "detail"], as_index=False, aggfunc="first")

    s16 = arcgis(f"{MARIS_GIS}/Cadastral/MS_16thSectLands_2021/MapServer/0", RAW / "ms" / "section16.geojson", refresh)
    s16["kind"], s16["name"], s16["detail"] = "section16", "16th Section school land", ""
    s16["src"] = "MARIS 2021 (2012 boundaries)"

    cols = ["kind", "name", "detail", "src", "geometry"]
    land = pd.concat([polygons(g[cols]) for g in (pad, s16, load_wmas(refresh))], ignore_index=True)
    land.insert(0, "fid", range(1, len(land) + 1))
    log(f"land layer: {land.kind.value_counts().to_dict()}")
    return land


# ---- Writing tiles ---------------------------------------------------------


def write_lines(gdf, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.unlink(missing_ok=True)
    pyogrio.write_dataframe(gdf, path, driver="GeoJSONSeq", COORDINATE_PRECISION=7)
    return path


def tippecanoe(output, layers, *options):
    temp = WORK / "tmp"
    temp.mkdir(parents=True, exist_ok=True)
    args = [str(BIN / "tippecanoe"), "-o", str(output), "--force", "--quiet", "-P", "-t", str(temp), "--use-attribute-for-id=fid"]
    # Neighbouring parcels must keep identical shared edges, and none may be dropped.
    args += ["--no-simplification-of-shared-nodes", "--simplify-only-low-zooms", "--no-tiny-polygon-reduction"]
    args += ["--no-feature-limit", "--no-tile-size-limit", "-r1", *options]
    for layer, paths in layers.items():
        for path in paths:
            args += ["-L", json.dumps({"file": str(path), "layer": layer})]
    subprocess.run(args, check=True)
    log(f"{output.name}: {output.stat().st_size / 1e6:.1f} MB")


def extract(source, output, *options):
    subprocess.run([str(BIN / "pmtiles"), "extract", str(source), str(output), *options], check=True, capture_output=True)


def basemap(counties, build, refresh):
    path = RAW / "basemap" / "ms.pmtiles"
    if not path.exists() or refresh:
        region = WORK / "ms-region.geojson"
        state = counties.to_crs(EQUAL_AREA).union_all().buffer(3000).simplify(500)
        region.write_text(gpd.GeoSeries([state], crs=EQUAL_AREA).to_crs(4326).to_json())
        path.parent.mkdir(parents=True, exist_ok=True)
        build = build or (datetime.date.today() - datetime.timedelta(days=1)).strftime("%Y%m%d")
        log(f"extracting the {build} OpenStreetMap basemap")
        extract(f"https://build.protomaps.com/{build}.pmtiles", path, f"--region={region}")
    return path


def crosscheck(slug, land, county, folder=WORK):
    """How well do the tax roll and the public land layer agree?"""
    p = pyogrio.read_dataframe(folder / "parcels" / f"{slug}.geojsonl").to_crs(EQUAL_AREA)
    near = land.cx[slice(*p.total_bounds[[0, 2]]), slice(*p.total_bounds[[1, 3]])]
    # Reprojecting can fold an edge over. Repair both sides and keep only their areas,
    # and snap to a millimetre so near-identical edges don't trip the overlay.
    def tidy(shapes):
        return shapely.buffer(shapely.make_valid(shapes), 0)

    federal = shapely.union_all(tidy(near.geometry.values[near.kind == "federal"]), grid_size=0.001)
    inside = pd.Series(shapely.area(shapely.intersection(tidy(p.geometry.values), federal, grid_size=0.001)) / ACRE, index=p.index)
    roll = p.cls == "federal"
    points = p.representative_point()
    return {
        # A low share here would mean the county's coordinates are wrong.
        "inside_county_pct": round(100 * float(points.within(county.buffer(1000)).mean()), 2),
        "federal_acres_tax_roll": round(float((p.area[roll] / ACRE).sum())),
        "federal_acres_in_public_layer": round(float(inside.sum())),
        "federal_acres_in_both": round(float(inside[roll].sum())),
    }


def label_point(outline):
    """Where to write a county's name: its middle, or a spot inside it if the middle falls outside."""
    middle = outline.centroid
    point = middle if outline.contains(middle) else outline.representative_point()
    return [round(point.x, 4), round(point.y, 4)]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("counties", nargs="*", help="county names such as scott or pearl-river (default: all)")
    ap.add_argument("--refresh", action="store_true", help="re-download source data")
    ap.add_argument("--basemap-build", help="Protomaps daily build, YYYYMMDD (default: yesterday)")
    ap.add_argument("--jobs", type=int, default=4, help="counties to process at once (each needs up to 1 GB of memory)")
    a = ap.parse_args()
    for folder in (PACKS, APP, WORK):
        folder.mkdir(parents=True, exist_ok=True)

    everything = load_counties(a.refresh)
    wanted = [re.sub(r"[ _]", "-", c.lower()) for c in a.counties] or list(everything.slug)
    if missing := set(wanted) - set(everything.slug):
        sys.exit(f"unknown county: {', '.join(sorted(missing))}")
    chosen = everything[everything.slug.isin(wanted)]

    land = load_land(a.refresh)
    base = basemap(everything, a.basemap_build, a.refresh)

    with ProcessPoolExecutor(a.jobs) as pool:
        reports = []
        for r in pool.map(build_county, chosen.slug, chosen.num, [a.refresh] * len(chosen)):
            log(f"{r['slug']}: {r['parcels']} parcels, {r['with_owner'] / r['parcels']:.1%} with an owner")
            reports.append(r)
        flat_land = land.to_crs(EQUAL_AREA)
        flat = chosen.to_crs(EQUAL_AREA)
        for r, c in zip(reports, pool.map(crosscheck, chosen.slug, [flat_land] * len(chosen), flat.geometry)):
            r.update(c)
    (WORK / "report.json").write_text(json.dumps(reports, indent=1) + "\n")

    outlines = everything[["num", "slug", "name", "geometry"]].rename(columns={"num": "fid"}).to_crs(4326)
    tippecanoe(
        APP / "overlays.pmtiles",
        {"land": [write_lines(land, WORK / "land.geojsonl")], "county": [write_lines(outlines, WORK / "counties.geojsonl")]},
        "-Z5", "-z14",
    )
    extract(base, APP / "basemap.pmtiles", f"--maxzoom={OVERVIEW_ZOOM}")

    # Build every county in one go, then cut it up. Border tiles then hold the
    # parcels of both neighbours, whichever county's file they come from.
    state = WORK / "parcels.pmtiles"
    tippecanoe(
        state,
        {k: [WORK / k / f"{slug}.geojsonl" for slug in chosen.slug] for k in ("parcels", "labels")},
        *PARCEL_ZOOMS,
    )
    index = []
    for r, county in zip(reports, chosen.itertuples()):
        cover = shapely.from_wkb((WORK / "cover" / f"{county.slug}.wkb").read_bytes())
        outline = gpd.GeoSeries([county.geometry], crs=chosen.crs).to_crs(4326).iloc[0]
        cover = shapely.union(cover, outline)
        region = WORK / "region.geojson"
        region.write_text(shapely.to_geojson(cover))
        parcels, detail = (PACKS / f"{county.slug}-{kind}.pmtiles" for kind in ("parcels", "basemap"))
        extract(state, parcels, f"--region={region}")
        extract(base, detail, f"--region={region}", f"--minzoom={OVERVIEW_ZOOM + 1}")
        index.append({
            "num": int(county.num),
            "slug": county.slug,
            "name": county.name,
            "bounds": [round(float(v), 4) for v in cover.bounds],
            "label": label_point(outline),
            "parcels": r["parcels"],
            "bytes": {"parcels": parcels.stat().st_size, "basemap": detail.stat().st_size},
        })
    (APP / "state.json").write_text(json.dumps({
        "name": "Mississippi",
        "version": DATA_VERSION,
        "bounds": [round(float(v), 4) for v in outlines.total_bounds],
        "counties": index,
    }, separators=(",", ":")) + "\n")
    size = sum(sum(c["bytes"].values()) for c in index)
    log(f"{len(index)} counties, {sum(c['parcels'] for c in index):,} parcels, {size / 1e9:.2f} GB of county files")


if __name__ == "__main__":
    main()
