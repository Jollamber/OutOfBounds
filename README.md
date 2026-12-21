# OutOfBounds

An open source land ownership map for hunters, built on public data. It starts
with Scott County, Mississippi: property lines and owners, public land, Wildlife
Management Areas and 16th Section school land.

**Lines are approximate and are not a survey.** Tax records lag real sales.
Confirm boundaries, ownership and hunting rules before you go.

## 1. Build the map data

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

    tools/venv/bin/python pipeline/build.py scott

## 2. Run the app

    cd app
    npm install
    npm run dev        # then open http://localhost:5173

Needs Node 22.18 or newer.

## How it fits together

- `pipeline/build.py` downloads public GIS files and writes three PMTiles files per county.
- `app/` is a TypeScript web app using MapLibre GL JS. It reads those files directly, with no server.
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
because hunting rights on it are leased.

## Bundled assets

Noto Sans map fonts are under the [SIL Open Font License](app/public/map/fonts/OFL.txt).
Map icons are derived from [tangrams/icons](app/public/map/sprites/LICENSE.md) (MIT).
Both were packaged by [Protomaps](https://github.com/protomaps/basemaps-assets).

## License

The code is under the [GNU General Public License v3.0](LICENSE). Map data and
bundled assets keep the terms of their own sources, listed above.
