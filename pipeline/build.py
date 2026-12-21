#!/usr/bin/env python3
"""Turn public Mississippi GIS data into offline PMTiles for one county.

    tools/venv/bin/python pipeline/build.py scott

Outputs app/public/data/<county>/{parcels,overlays,basemap}.pmtiles and meta.json.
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
from pathlib import Path

import geopandas as gpd
import pandas as pd
import pyogrio

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
WORK = ROOT / "data" / "work"
OUT = ROOT / "app" / "public" / "data"
BIN = ROOT / "tools" / "bin"

MARIS = "https://maris.mississippi.edu/MARISdata"
MARIS_GIS = "https://gis.mississippi.edu/server/rest/services"
PADUS = "https://edits.nationalmap.gov/arcgis/rest/services/PAD-US/PAD_US_4_1/MapServer/0"

EQUAL_AREA = 5070  # metres, used for every area figure
ACRE = 4046.8564224

FEDERAL = re.compile(
    r"^(U\.? ?S\.? ?A?\.?|UNITED STATES)( OF AMERICA)?( (GOVERNMENT|GOVT|FOREST SERVICE|DEPT.*))?$|FOREST SERVICE"
)
SCHOOL = re.compile(r"\bSCHOOLS?\b|\b16TH SEC")
STATE = re.compile(r"^STATE (OF MISS|HWY|HIGHWAY)|^MISS(ISSIPPI)?,? (STATE OF|STATE HWY|DEPT)")

# Anything not recognised falls through to "other", which the app treats as private.
LOCAL = re.compile(r"^(?!.*\bCHURCH\b)(.*\b(CITY|TOWN|VILLAGE) OF\b|[A-Z]+( [A-Z]+)? COUNTY(,? (MS|MISSISSIPPI))?( ?\(.*)?$)")


def fetch(url, timeout):
    # Some government servers reject urllib's default client name.
    return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "gis-data-fetch/1.0"}), timeout=timeout)


def log(msg):
    print(f"[build] {msg}", flush=True)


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
    return next(folder.rglob("*.shp"))


def arcgis(layer, dest, refresh=False, **params):
    """Download every matching feature of an ArcGIS layer as WGS84 GeoJSON."""
    if not dest.exists() or refresh:
        params = {"where": "1=1", "outFields": "*", "outSR": 4326, "f": "geojson", **params}
        features, offset = [], 0
        while True:
            # Older servers reject any paging parameter, so only send it when needed.
            q = urllib.parse.urlencode({**params, "resultOffset": offset} if offset else params)
            with fetch(f"{layer}/query?{q}", 180) as r:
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


def clean(value):
    text = "" if value is None or pd.isna(value) else str(value)
    return re.sub(r"\s+", " ", text).strip()


def owner_class(name):
    name = clean(name).upper()
    if not name:
        return "unknown"
    if FEDERAL.search(name):
        return "federal"
    if SCHOOL.search(name):
        return "school"
    if STATE.search(name):
        return "state"
    if LOCAL.search(name):
        return "local"
    return "other"


def polygons(gdf):
    """Repair geometries and keep only their polygon parts."""
    gdf = gdf.copy()
    gdf.geometry = gdf.geometry.make_valid()
    gdf = gdf.explode(index_parts=False)
    return gdf[gdf.geom_type == "Polygon"].reset_index(drop=True)


def load_parcels(county, refresh):
    name = f"MDEQ_{county.upper()}_PARCELS_24.zip"
    src = shapefile(
        download(f"{MARIS}/Parcels/County_Parcels_by_Year/MS_County_Parcels_2024/{name}", RAW / "parcels" / name, refresh)
    )
    raw = pyogrio.read_dataframe(src)
    log(f"{len(raw)} parcels, source CRS {raw.crs.name}")
    out = gpd.GeoDataFrame(
        {
            "fid": range(1, len(raw) + 1),
            "owner": raw.OWNNAME.map(clean),
            "cls": raw.OWNNAME.map(owner_class),
            # The first address line is often a second owner or "care of" name.
            "addr1": raw.MAILADD1.map(clean),
            "addr2": raw.MAILADD2.map(clean),
            "city": [
                clean(f"{clean(c)}, {clean(s)} {clean(z)}") if clean(c) else ""
                for c, s, z in zip(raw.MCITY1, raw.MSTATE1, raw.MZIP1)
            ],
            "site": raw.SITEADD.map(clean).str.replace(r"^0( |$)", "", regex=True),
            "parcel": raw.PARNO.map(clean),
            "acres": (raw.geometry.to_crs(EQUAL_AREA).area / ACRE).round(2),
            "tax_acres": raw.TAXACRES.fillna(0).round(2),
            "legal": raw.LEGLDESC.map(clean),
            "deed": raw.DEEDREF.map(clean).replace("-", ""),
            "deed_date": pd.to_datetime(raw.DEEDDATE, errors="coerce", format="mixed").dt.strftime("%Y-%m-%d").fillna(""),
            "str": [
                f"S{clean(s)} T{clean(t)} R{clean(r)}" if clean(s) and clean(t) and clean(r) else ""
                for s, t, r in zip(raw.SECTION, raw.TWSP, raw.RANGE)
            ],
            "tax_year": raw.TAXYEAR.map(clean),
        },
        geometry=raw.geometry,
        crs=raw.crs,
    )
    return out


def load_overlays(county, refresh, extent, envelope):
    """WMAs, public land and 16th Section land, clipped to the map extent."""
    name = "MS_WildlifeManagementAreas_2026.zip"
    wma = pyogrio.read_dataframe(shapefile(download(f"{MARIS}/Boundaries/{name}", RAW / "wma" / name, refresh))).to_crs(4326)
    wma["kind"] = wma.TYPE.map(lambda t: "wma_private" if t == "PRIVATE" else "wma")
    wma["name"] = wma.Name_Zoom.map(clean) + " WMA"
    wma["detail"] = wma.TYPE.map(clean).where(~wma.TYPE.isin(["WMA", "PRIVATE"]), "")
    wma["src"] = "MDWFP / MARIS 2026"

    box = {"geometry": envelope, "geometryType": "esriGeometryEnvelope", "inSR": 4326, "spatialRel": "esriSpatialRelIntersects"}
    pad = arcgis(PADUS, RAW / county / "padus.geojson", refresh, **box)
    # PAD-US tags 16th Section land "Open Access", but hunting rights there are
    # leased (Miss. Secretary of State), so it is kept out of the public layer.
    pad = pad[(pad.Mang_Name != "SLB") & (pad.Own_Type != "PVT")].copy()
    pad["kind"] = pad.Own_Type.map({"FED": "federal", "STAT": "state"}).fillna("local")
    pad["name"] = pad.Unit_Nm.map(clean)
    pad["detail"] = pad.Pub_Access.map({"OA": "open", "RA": "restricted", "XA": "closed", "UK": "unknown"}).fillna("unknown")
    pad["src"] = "USGS PAD-US 4.1"

    s16 = arcgis(f"{MARIS_GIS}/Cadastral/MS_16thSectLands_2021/MapServer/0", RAW / county / "section16.geojson", refresh, **box)
    s16["kind"], s16["name"], s16["detail"] = "section16", "16th Section school land", ""
    s16["src"] = "MARIS 2021 (2012 boundaries)"

    cols = ["kind", "name", "detail", "src", "geometry"]
    layers = pd.concat([polygons(g[cols]) for g in (pad, s16, wma)], ignore_index=True)
    layers = polygons(gpd.clip(layers, extent))
    layers.insert(0, "fid", range(1, len(layers) + 1))
    return layers


def county_boundary(county, refresh):
    name = "MS_CountyBoundaries_2015.zip"
    counties = pyogrio.read_dataframe(shapefile(download(f"{MARIS}/Boundaries/{name}", RAW / "counties" / name, refresh)))
    wanted = county.upper().replace("_", " ")
    for column in counties.columns.drop("geometry"):
        match = counties[column].astype(str).str.strip().str.upper() == wanted
        if match.sum() == 1:
            return counties.loc[match, ["geometry"]].to_crs(4326)
    sys.exit(f"no county named {wanted} in {name}")


def tippecanoe(output, layers, *options):
    args = [str(BIN / "tippecanoe"), "-o", str(output), "--force", "--quiet", "--use-attribute-for-id=fid"]
    # Neighbouring parcels must keep identical shared edges, and none may be dropped.
    args += ["--no-simplification-of-shared-nodes", "--simplify-only-low-zooms", "--no-tiny-polygon-reduction"]
    args += ["--no-feature-limit", "--no-tile-size-limit", *options]
    for layer, path in layers.items():
        args += ["-L", f"{layer}:{path}"]
    subprocess.run(args, check=True)
    log(f"{output.name}: {output.stat().st_size / 1e6:.1f} MB")


def write_geojson(gdf, name):
    path = WORK / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.unlink(missing_ok=True)
    pyogrio.write_dataframe(gdf.to_crs(4326), path, driver="GeoJSONSeq", COORDINATE_PRECISION=7)
    return path


def crosscheck(parcels, overlays):
    """How well do the tax roll and the public land layer agree?"""
    fed_map = overlays[overlays.kind == "federal"].to_crs(EQUAL_AREA).union_all()
    p = parcels.to_crs(EQUAL_AREA)
    p.geometry = p.geometry.make_valid()
    inside = p.geometry.intersection(fed_map).area / ACRE
    roll = p.cls == "federal"
    return {
        "federal_acres_tax_roll": round(float((p.area[roll] / ACRE).sum())),
        "federal_acres_in_public_layer": round(float(inside.sum())),
        "federal_acres_in_both": round(float(inside[roll].sum())),
        "other_parcels_mostly_inside_federal": int(((inside / (p.area / ACRE) > 0.5) & ~roll).sum()),
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("county")
    ap.add_argument("--refresh", action="store_true", help="re-download source data")
    ap.add_argument("--basemap-build", help="Protomaps daily build, YYYYMMDD (default: yesterday)")
    a = ap.parse_args()
    county = a.county.lower()
    out = OUT / county
    out.mkdir(parents=True, exist_ok=True)

    parcels = load_parcels(county, a.refresh)
    bounds = parcels.to_crs(4326).total_bounds
    margin = 0.08
    west, south, east, north = bounds[0] - margin, bounds[1] - margin, bounds[2] + margin, bounds[3] + margin
    envelope = f"{west:.4f},{south:.4f},{east:.4f},{north:.4f}"

    overlays = load_overlays(county, a.refresh, (west, south, east, north), envelope)
    boundary = county_boundary(county, a.refresh)

    # One label point per parcel, so names are not repeated in every tile a parcel touches.
    labels = parcels.loc[parcels.owner != "", ["fid", "owner", "acres", "geometry"]].copy()
    labels.geometry = labels.geometry.make_valid().representative_point()
    tippecanoe(
        out / "parcels.pmtiles",
        {
            "parcels": write_geojson(parcels, f"{county}-parcels.geojsonl"),
            "labels": write_geojson(labels, f"{county}-labels.geojsonl"),
        },
        "-Z12", "-z15", "-r1",
    )
    tippecanoe(
        out / "overlays.pmtiles",
        {
            "land": write_geojson(overlays, f"{county}-land.geojsonl"),
            "county": write_geojson(boundary.assign(fid=1), f"{county}-county.geojsonl"),
        },
        "-Z7", "-z14",
    )

    basemap = RAW / "basemap" / f"{county}.pmtiles"
    if not basemap.exists() or a.refresh:
        build = a.basemap_build or (datetime.date.today() - datetime.timedelta(days=1)).strftime("%Y%m%d")
        basemap.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [str(BIN / "pmtiles"), "extract", f"https://build.protomaps.com/{build}.pmtiles", str(basemap), f"--bbox={envelope}"],
            check=True,
        )
    (out / "basemap.pmtiles").write_bytes(basemap.read_bytes())

    meta = {
        "county": county,
        "name": county.replace("_", " ").title() + " County",
        "bounds": [round(float(v), 5) for v in bounds],
        "parcels": len(parcels),
        "parcels_with_owner": int((parcels.owner != "").sum()),
        "tax_year": parcels.tax_year.mode()[0],
        "crosscheck": crosscheck(parcels, overlays),
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    log(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
