#!/usr/bin/env python3
"""Download the parcel layers that counties publish on their own map sites.

    tools/venv/bin/python pipeline/county_download.py              # everything missing from the cache
    tools/venv/bin/python pipeline/county_download.py scott adams  # just these
    tools/venv/bin/python pipeline/county_download.py --refresh    # fetch the current records again

The layers are listed in sources.json. Each one is saved to data/raw/county as GeoJSON
lines, with a small .json file next to it saying when it was fetched and from where.
"""

import argparse
import datetime
import gzip
import json
import ssl
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
RAW = HERE.parent / "data" / "raw" / "county"
SOURCES = json.loads((HERE / "sources.json").read_text())

# Only the fields the app can use are requested. Names differ from county to county.
FIELDS = """
    PARCEL_ID PARCEL_NUMBER PARCEL_NUM PIN PPIN
    OWNERNAME OWNER_NAME LAND_OWNER_NAME LAND_OWNER OWNERCALC NAME SECOND_OWNER IN_CARE_OF IN_CARE_OF_NAME
    ADDRESS1 ADDRESS2 ADDRESS3 ADDRESS4 ADDRESS5 MAILING_ADDRESS OWNER_ADDRESS ADDCALC
    CITY STATE ZIP ZIPCODE ZIP_CODE MAILING_CITY MAILING_STATE MAILING_ZIP
    SITUS_ADDR FULL_ADDR PHYSICAL_ADDRESS PHYSICAL ADDRESS STREET STREET_NUM PROP_STREET PROP_ADD_NUM
    SECTION SECTION_ TR_SECTION SEC TOWNSHIP TWN RANGE RND S_T_R
    TOTAL_AC DEEDED_AC APPRAISED_AC DEED_ACRE ACREAGE
    DEED_BOOK DEED_PAGE DEED_BOOK1 DEED_PAGE1 DEED_DATE SALE_DATE CHANG_DATE LAST_EDITED_DATE
    LEGAL1 LEGAL2 LEGAL3 LEGAL_DESC LEGAL_DESCRIPTION BREIF_LEGAL BRIEF_LEGAL
""".split()

# One planning district's server leaves out a link of its certificate chain, so supply it.
TLS = ssl.create_default_context()
TLS.load_verify_locations(HERE / "certs" / "godaddy-g2-intermediate.pem")


def get(url, **params):
    """Ask an ArcGIS server a question, retrying if it is busy."""
    request = urllib.request.Request(
        f"{url}?{urllib.parse.urlencode(params)}",
        headers={"User-Agent": "gis-data-fetch/1.0", "Accept-Encoding": "gzip"},
    )
    for attempt in range(6):
        try:
            with urllib.request.urlopen(request, timeout=180, context=TLS) as r:
                body = r.read()
            answer = json.loads(gzip.decompress(body) if body[:2] == b"\x1f\x8b" else body)
            if "error" not in answer:
                return answer
            problem = answer["error"]
        except (OSError, ValueError) as e:
            problem = e
        time.sleep(2 ** attempt)
    raise RuntimeError(f"{url}: {problem}")


def download(slug, refresh=False):
    lines, info = RAW / f"{slug}.geojsonl", RAW / f"{slug}.json"
    if lines.exists() and info.exists() and not refresh:
        return json.loads(info.read_text())
    layer = SOURCES[slug]
    meta = get(layer, f="json")
    oid = next(f["name"] for f in meta["fields"] if f["type"] == "esriFieldTypeOID")
    wanted = [f["name"] for f in meta["fields"] if f["name"].upper() in FIELDS and f["name"] != oid]
    everything = f"{oid}>-1"  # one county's server fails on the usual "1=1"
    expected = get(f"{layer}/query", where=everything, returnCountOnly="true", f="json")["count"]

    RAW.mkdir(parents=True, exist_ok=True)
    part = lines.with_suffix(".part")
    count, last = 0, -1
    with open(part, "w") as out:
        # Continue after the last id seen, which stays correct if the county edits meanwhile.
        while True:
            page = get(
                f"{layer}/query", where=f"{oid}>{last}", orderByFields=f"{oid} ASC", outFields=",".join([oid, *wanted]),
                outSR=4326, geometryPrecision=7, f="geojson",
            )["features"]
            if not page:
                break
            for feature in page:
                last = max(last, feature["properties"].pop(oid))
                out.write(json.dumps(feature, separators=(",", ":")) + "\n")
            count += len(page)
            time.sleep(0.2)
    if abs(count - expected) > max(20, expected * 0.001):
        raise RuntimeError(f"{slug}: expected {expected} records but received {count}")
    part.rename(lines)
    edited = (meta.get("editingInfo") or {}).get("dataLastEditDate")
    answer = {
        "slug": slug,
        "layer": layer,
        "records": count,
        "downloaded": datetime.date.today().isoformat(),
        "layer_edited": edited and datetime.datetime.fromtimestamp(edited / 1000, datetime.UTC).date().isoformat(),
        "fields": wanted,
        "terms": meta.get("copyrightText") or "",
    }
    info.write_text(json.dumps(answer, indent=1) + "\n")
    return answer


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("counties", nargs="*")
    ap.add_argument("--refresh", action="store_true")
    a = ap.parse_args()

    def one(slug):
        try:
            r = download(slug, a.refresh)
            print(f"{slug}: {r['records']} records, layer edited {r['layer_edited']}", flush=True)
        except Exception as e:
            print(f"{slug}: FAILED {e}", flush=True)
            return slug

    with ThreadPoolExecutor(4) as pool:
        failed = [s for s in pool.map(one, a.counties or SOURCES) if s]
    if failed:
        raise SystemExit(f"failed: {' '.join(failed)}")


if __name__ == "__main__":
    main()
