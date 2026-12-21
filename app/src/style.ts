import { layers as protomapsLayers, namedFlavor } from "@protomaps/basemaps";
import type { State } from "./packs";
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";

export type Base = "satellite" | "topo" | "map";
export type Overlay = "parcels" | "names" | "public" | "wma" | "section16";

export const COLORS = {
  federal: "#3fae5a",
  state: "#3d8fe0",
  local: "#2bb5a8",
  section16: "#b06be0",
  wma: "#f2b51d",
  wma_private: "#e5484d",
  wma_limited: "#d6409f",
  selected: "#ff6a1a",
} as const;

/** Which layers belong to which base map or overlay switch. */
export const baseLayers: Record<Base, string[]> = { satellite: [], topo: [], map: [] };
export const overlayLayers: Record<Overlay, string[]> = { parcels: [], names: [], public: [], wma: [], section16: [] };

/** Invisible layers that stay on so a tap can report land whose overlay is switched off. */
export const HIT_LAYERS = ["hit-parcels", "hit-land", "hit-county"];
/** Property lines start at this zoom. */
export const PARCEL_ZOOM = 13;

const NOTHING: ExpressionSpecification = ["==", ["id"], -1];
const kindIs = (...kinds: string[]): ExpressionSpecification => ["in", ["get", "kind"], ["literal", kinds]];
const kindColor: ExpressionSpecification = [
  "match", ["get", "kind"],
  "federal", COLORS.federal,
  "state", COLORS.state,
  "local", COLORS.local,
  "section16", COLORS.section16,
  "wma_private", COLORS.wma_private,
  "wma_limited", COLORS.wma_limited,
  COLORS.wma,
];

export function buildStyle(state: State, overlaysUrl: string): StyleSpecification {
  const here = (path: string) => new URL(path, document.baseURI).href;

  const osm = protomapsLayers("basemap", namedFlavor("light"), { lang: "en" }).filter(
    (l) => l.id !== "address_label" && l.id !== "pois",
  ) as LayerSpecification[];
  const osmGround = osm.filter((l) => l.type !== "symbol");
  const osmLabels = osm.filter((l) => l.type === "symbol");
  baseLayers.map = osm.map((l) => l.id);

  // Roads and place names drawn over the aerial imagery.
  const hybridRoads: LayerSpecification[] = [
    {
      id: "sat-roads",
      type: "line",
      source: "basemap",
      "source-layer": "roads",
      filter: ["in", ["get", "kind"], ["literal", ["highway", "major_road", "minor_road"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["match", ["get", "kind"], "highway", "#ffd97a", "major_road", "#fff2c9", "#ffffff"],
        "line-opacity": ["match", ["get", "kind"], "minor_road", 0.45, 0.75],
        "line-width": [
          "interpolate", ["exponential", 1.5], ["zoom"],
          9, ["match", ["get", "kind"], "highway", 1.6, "major_road", 0.8, 0],
          13, ["match", ["get", "kind"], "highway", 3, "major_road", 2, 1],
          17, ["match", ["get", "kind"], "highway", 8, "major_road", 6, 3.5],
        ],
      },
    },
    {
      id: "sat-trails",
      type: "line",
      source: "basemap",
      "source-layer": "roads",
      minzoom: 12,
      filter: ["in", ["get", "kind"], ["literal", ["path", "other"]]],
      paint: { "line-color": "#ffffff", "line-opacity": 0.6, "line-width": 1.2, "line-dasharray": [3, 2] },
    },
  ];
  const hybridLabels = osmLabels
    .filter((l) => l.id !== "roads_oneway")
    .map((l) => ({
      ...l,
      id: `sat-${l.id}`,
      paint: { ...l.paint, "text-color": "#ffffff", "text-halo-color": "rgba(12,16,10,0.85)", "text-halo-width": 1.5 },
    })) as LayerSpecification[];

  baseLayers.satellite = ["usgs-imagery", "naip", ...hybridRoads.map((l) => l.id), ...hybridLabels.map((l) => l.id)];
  baseLayers.topo = ["usgs-topo"];
  overlayLayers.public = ["public-fill", "public-line"];
  overlayLayers.section16 = ["section16-fill", "section16-line"];
  overlayLayers.wma = ["wma-fill", "wma-casing", "wma-line", "wma-private-fill", "wma-private-line", "wma-limited-fill", "wma-limited-line"];
  overlayLayers.parcels = ["parcel-casing", "parcel-line"];
  overlayLayers.names = ["owner-names"];

  const fade = (low: number, high: number): ExpressionSpecification => ["interpolate", ["linear"], ["zoom"], 10, low, 15, high];

  return {
    version: 8,
    glyphs: here("map/fonts/").replace(/\/$/, "") + "/{fontstack}/{range}.pbf",
    sprite: here("map/sprites/light"),
    sources: {
      "usgs-imagery": {
        type: "raster",
        tiles: ["https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}"],
        tileSize: 256,
        maxzoom: 16,
        attribution: "Imagery: USDA, USGS The National Map",
      },
      naip: {
        type: "raster",
        tiles: [
          "https://gis.mississippi.edu/server/rest/services/Raster/MS_NAIP_2025/MapServer/export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=jpg&f=image",
        ],
        tileSize: 512,
        minzoom: 14,
        maxzoom: 18,
        attribution: "NAIP 2025: USDA, MARIS",
      },
      "usgs-topo": {
        type: "raster",
        tiles: ["https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}"],
        tileSize: 256,
        maxzoom: 16,
        attribution: "Topo: USGS The National Map",
      },
      basemap: {
        type: "vector",
        tiles: ["pack://basemap/{z}/{x}/{y}"],
        sparse: true, // see Packs.tile
        maxzoom: 15,
        bounds: state.bounds,
        attribution: '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>, <a href="https://protomaps.com">Protomaps</a>',
      },
      parcels: {
        type: "vector", tiles: ["pack://parcels/{z}/{x}/{y}"], minzoom: PARCEL_ZOOM, maxzoom: 15, bounds: state.bounds,
        attribution: "Parcels: county tax assessors, MDEQ, MARIS",
      },
      overlays: { type: "vector", url: `pmtiles://${overlaysUrl}`, attribution: "Land: USGS PAD-US 4.1, MDWFP, MARIS" },
      // One point per county. Naming the outlines instead repeats the name in every tile they cross.
      "county-labels": {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: state.counties.map((c) => ({
            type: "Feature", properties: { name: c.name }, geometry: { type: "Point", coordinates: c.label },
          })),
        },
      },
    },
    layers: [
      { id: "usgs-imagery", type: "raster", source: "usgs-imagery" },
      { id: "naip", type: "raster", source: "naip", minzoom: 14.5 },
      { id: "usgs-topo", type: "raster", source: "usgs-topo" },
      ...osmGround,
      ...hybridRoads,

      {
        id: "public-fill", type: "fill", source: "overlays", "source-layer": "land",
        filter: kindIs("federal", "state", "local"),
        paint: { "fill-color": kindColor, "fill-opacity": fade(0.42, 0.24) },
      },
      {
        id: "section16-fill", type: "fill", source: "overlays", "source-layer": "land",
        filter: kindIs("section16"),
        paint: { "fill-pattern": "hatch-section16", "fill-opacity": 0.85 },
      },
      {
        id: "wma-fill", type: "fill", source: "overlays", "source-layer": "land",
        filter: kindIs("wma"),
        paint: { "fill-color": COLORS.wma, "fill-opacity": fade(0.22, 0.1) },
      },
      {
        id: "wma-limited-fill", type: "fill", source: "overlays", "source-layer": "land",
        filter: kindIs("wma_limited"),
        paint: { "fill-pattern": "hatch-wma_limited", "fill-opacity": 0.9 },
      },
      {
        id: "wma-private-fill", type: "fill", source: "overlays", "source-layer": "land",
        filter: kindIs("wma_private"),
        paint: { "fill-pattern": "hatch-wma_private", "fill-opacity": 0.85 },
      },
      {
        id: "public-line", type: "line", source: "overlays", "source-layer": "land",
        filter: kindIs("federal", "state", "local"),
        paint: { "line-color": kindColor, "line-width": fade(0.8, 2.2) },
      },
      {
        id: "section16-line", type: "line", source: "overlays", "source-layer": "land",
        filter: kindIs("section16"),
        paint: { "line-color": COLORS.section16, "line-width": fade(0.8, 2.2) },
      },
      {
        id: "parcel-casing", type: "line", source: "parcels", "source-layer": "parcels", minzoom: 14,
        paint: { "line-color": "#14180f", "line-opacity": 0.45, "line-width": ["interpolate", ["linear"], ["zoom"], 14, 2, 18, 5] },
      },
      {
        id: "parcel-line", type: "line", source: "parcels", "source-layer": "parcels", minzoom: PARCEL_ZOOM,
        paint: {
          "line-color": "#fdf6d8",
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0.55, 14, 0.95],
          "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.5, 14, 0.9, 18, 2.4],
        },
      },
      {
        id: "wma-casing", type: "line", source: "overlays", "source-layer": "land",
        filter: kindIs("wma"),
        paint: { "line-color": "#14180f", "line-opacity": 0.5, "line-width": fade(2.4, 6) },
      },
      {
        id: "wma-line", type: "line", source: "overlays", "source-layer": "land",
        filter: kindIs("wma"),
        paint: { "line-color": COLORS.wma, "line-width": fade(1.2, 3.4) },
      },
      {
        id: "wma-private-line", type: "line", source: "overlays", "source-layer": "land",
        filter: kindIs("wma_private"),
        paint: { "line-color": COLORS.wma_private, "line-width": fade(0.8, 2.4) },
      },
      {
        id: "wma-limited-line", type: "line", source: "overlays", "source-layer": "land",
        filter: kindIs("wma_limited"),
        paint: { "line-color": COLORS.wma_limited, "line-width": fade(0.8, 2.4) },
      },
      {
        id: "county-line", type: "line", source: "overlays", "source-layer": "county",
        paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.7, 10, 2.5], "line-dasharray": [4, 2, 1, 2] },
      },
      { id: "selected-fill", type: "fill", source: "parcels", "source-layer": "parcels", filter: NOTHING, paint: { "fill-color": COLORS.selected, "fill-opacity": 0.16 } },
      { id: "selected-line", type: "line", source: "parcels", "source-layer": "parcels", filter: NOTHING, paint: { "line-color": COLORS.selected, "line-width": 4 } },

      { id: "hit-parcels", type: "fill", source: "parcels", "source-layer": "parcels", paint: { "fill-color": "#000", "fill-opacity": 0 } },
      { id: "hit-county", type: "fill", source: "overlays", "source-layer": "county", paint: { "fill-color": "#000", "fill-opacity": 0 } },
      { id: "hit-land", type: "fill", source: "overlays", "source-layer": "land", paint: { "fill-color": "#000", "fill-opacity": 0 } },

      ...osmLabels,
      ...hybridLabels,
      {
        id: "county-names", type: "symbol", source: "county-labels", minzoom: 7, maxzoom: 10,
        layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Medium"], "text-size": 12, "text-letter-spacing": 0.05 },
        paint: { "text-color": "#ffffff", "text-halo-color": "rgba(20,24,15,0.85)", "text-halo-width": 1.5 },
      },
      {
        id: "owner-names", type: "symbol", source: "parcels", "source-layer": "labels", minzoom: 14,
        // Name big tracts first, then smaller ones as you zoom in.
        filter: [">=", ["get", "acres"], ["step", ["zoom"], 60, 15, 12, 16, 2, 17, 0]],
        layout: {
          "text-field": ["get", "owner"],
          "text-font": ["Noto Sans Medium"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 14, 10.5, 18, 14],
          "text-max-width": 8,
          "text-padding": 6,
          "symbol-sort-key": ["-", 0, ["get", "acres"]],
        },
        paint: { "text-color": "#fdf6d8", "text-halo-color": "rgba(20,24,15,0.9)", "text-halo-width": 1.6 },
      },
    ],
  };
}

/** Diagonal hatching marks land that looks public but isn't. */
export function hatch(color: string): ImageData {
  const size = 16;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const c = canvas.getContext("2d")!;
  c.strokeStyle = color;
  c.lineWidth = 3;
  for (const offset of [-size, 0, size]) {
    c.beginPath();
    c.moveTo(offset - 2, size + 2);
    c.lineTo(offset + size + 2, -2);
    c.stroke();
  }
  return c.getImageData(0, 0, size, size);
}
