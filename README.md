# OutOfBounds

An open source land ownership map for hunters in Mississippi, built on public
data. It shows property lines and owners in all 82 counties, public land,
Wildlife Management Areas and 16th Section school land, and it works without a
signal. It runs on Android and in a desktop browser.

**Lines are approximate and are not a survey.** Tax records lag real sales.
Confirm boundaries, ownership and hunting rules before you go.

## Install on Android

1. Download the APK from the [latest release](https://github.com/Jollamber/OutOfBounds/releases/latest)
   and open it. Android will ask you to allow installs from your browser.
2. In the app, open **Counties** and download the ones you need, usually 5 to 25 MB each.

Downloaded counties work offline with the **Map** base. Satellite and Topo need a
connection. Needs Android 8 or newer.

## Run it on a desktop

### 1. Build the map data

Map data isn't stored in this repository, so build it before the first run.

Needs Python 3, git, make, a C++ compiler, and the SQLite and zlib headers.
Everything installs inside this folder.

    python3 -m venv tools/venv
    tools/venv/bin/pip install -r pipeline/requirements.txt
    git clone --depth 1 --branch 2.79.0 https://github.com/felt/tippecanoe.git tools/src/tippecanoe
    make -C tools/src/tippecanoe -j
    mkdir -p tools/bin && cp tools/src/tippecanoe/tippecanoe tools/bin/

Put the `pmtiles` program from https://github.com/protomaps/go-pmtiles/releases
(v1.31.2) in `tools/bin/`, then:

    tools/venv/bin/python pipeline/build.py              # all 82 counties
    tools/venv/bin/python pipeline/build.py scott leake  # or just a few

The whole state needs about 10 GB of disk and, once the sources are downloaded,
a few minutes. Checks for each county are written to `data/work/report.json`.

### 2. Run the app

    cd app
    npm install
    npm run dev        # then open http://localhost:5173

Needs Node 22.18 or newer.

## Build the APK

Needs JDK 21 or newer and the Android SDK (platform 37). Build the map data first, then:

    cd app
    npm install
    npm run apk

A release build is unsigned unless `.signing/keystore.properties` exists, with
`storeFile`, `storePassword`, `keyAlias` and `keyPassword`. Only an APK signed
with the same key can update an installed copy.

## How it fits together

- `pipeline/build.py` downloads public GIS files and writes PMTiles: small statewide files that ship
  inside the app, and two larger files per county.
- `pipeline/owners.py` sorts tax roll names into federal, state, school, tribal and so on. A name it
  doesn't recognise is treated as private. Test it with `tools/venv/bin/python -m unittest discover -s pipeline`.
- `app/` is a TypeScript web app using MapLibre GL JS. Capacitor wraps the same code as an Android app.
- County files are published as a separate `data-ms-…` release, which the Android app downloads from.
- `app/src/land.ts` decides what to tell you about a spot, including when sources disagree. Test it with `npm test`.

## Data sources

| Layer | Source |
|---|---|
| Parcels, 2024 tax year | County tax assessors, MDEQ, MARIS |
| Wildlife Management Areas, 2026 | MDWFP, MARIS |
| Public land | USGS PAD-US 4.1 |
| 16th Section land (2012 boundaries) | Mississippi Forestry Commission, MARIS |
| Imagery | USGS The National Map; NAIP 2025 from MARIS |
| Topo | USGS The National Map |
| Roads and place names | OpenStreetMap contributors (ODbL), Protomaps |

PAD-US lists 16th Section land as open access. The pipeline overrides that,
because hunting rights on it are leased. Private inholdings, refuges and limited
zones inside a WMA are drawn differently from the parts open to general hunting.

The federal map leaves out most Army Corps of Engineers land, such as the
shores of Sardis, Enid, Grenada and Arkabutla lakes and the Tennessee-Tombigbee
Waterway. Outside a WMA, those spots aren't colored as public. Tapping one shows the government
owner from the tax roll and says access isn't confirmed.

## Bundled assets

Noto Sans map fonts are under the [SIL Open Font License](app/public/map/fonts/OFL.txt).
Map icons are derived from [tangrams/icons](app/public/map/sprites/LICENSE.md) (MIT).
Both were packaged by [Protomaps](https://github.com/protomaps/basemaps-assets).

## License

The code is under the [GNU General Public License v3.0](LICENSE). Map data and
bundled assets keep the terms of their own sources, listed above.
