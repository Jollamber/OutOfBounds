import {
  GeolocateControl, Map as MapView, NavigationControl, ScaleControl, addProtocol, setWorkerUrl,
  type MapGeoJSONFeature, type Point,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";
import { landStatus, type Land, type Parcel } from "./land";
import { COLORS, HIT_LAYERS, baseLayers, buildStyle, hatch, overlayLayers, type Base, type Overlay } from "./style";
import "./style.css";

const COUNTY = "scott";
const PARCEL_ZOOM = 12;

interface Meta {
  name: string;
  bounds: [number, number, number, number];
}

const BASES: Record<Base, string> = { satellite: "Satellite", topo: "Topo", map: "Map" };
const OVERLAYS: Record<Overlay, string> = {
  parcels: "Property lines",
  names: "Owner names",
  public: "Public land",
  wma: "Wildlife Management Areas",
  section16: "16th Section school land",
};
const LEGEND: [string, string, string][] = [
  ["fill", COLORS.federal, "Federal land"],
  ["fill", COLORS.state, "State land"],
  ["fill", COLORS.local, "City or county land"],
  ["line", COLORS.wma, "WMA boundary"],
  ["hatch", COLORS.wma_private, "Private land inside a WMA"],
  ["hatch", COLORS.section16, "16th Section: leased, not public"],
];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) {
  const node: HTMLElement = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node as HTMLElementTagNameMap[K];
}

// ---- Remembered choices -------------------------------------------------

interface Prefs { base: Base; off: Overlay[] }
function loadPrefs(): Prefs {
  const fallback: Prefs = { base: "satellite", off: [] };
  try {
    const saved = JSON.parse(localStorage.getItem("prefs") ?? "{}") as Partial<Prefs>;
    return {
      base: saved.base && saved.base in BASES ? saved.base : fallback.base,
      off: Array.isArray(saved.off) ? saved.off.filter((o) => o in OVERLAYS) : [],
    };
  } catch {
    return fallback;
  }
}
const prefs = loadPrefs();
function savePrefs() {
  try {
    localStorage.setItem("prefs", JSON.stringify(prefs));
  } catch {
    /* private window: choices just aren't remembered */
  }
}

// ---- Map ----------------------------------------------------------------

setWorkerUrl(workerUrl);
addProtocol("pmtiles", new Protocol().tile);

const meta = (await (await fetch(`data/${COUNTY}/meta.json`)).json()) as Meta;
const [west, south, east, north] = meta.bounds;
const map = new MapView({
  container: "map",
  style: buildStyle(COUNTY),
  bounds: meta.bounds,
  fitBoundsOptions: { padding: 24 },
  maxBounds: [west - 0.6, south - 0.5, east + 0.6, north + 0.5],
  hash: true,
  maxZoom: 19,
  attributionControl: { compact: true },
});
map.addControl(new NavigationControl({ visualizePitch: true }), "bottom-right");
map.addControl(new GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true }), "bottom-right");
map.addControl(new ScaleControl({ unit: "imperial" }), "bottom-left");
map.setMissingStyleImageResolver((id) => {
  const kind = id.replace("hatch-", "");
  if (id.startsWith("hatch-") && kind in COLORS && !map.hasImage(id)) {
    map.addImage(id, hatch(COLORS[kind as keyof typeof COLORS]), { pixelRatio: 2 });
  }
});

function show(ids: string[], visible: boolean) {
  const layout = map.setLayoutProperty.bind(map) as (layer: string, property: string, value: string) => void;
  for (const id of ids) layout(id, "visibility", visible ? "visible" : "none");
}
function applyVisibility() {
  for (const base of Object.keys(BASES) as Base[]) show(baseLayers[base], base === prefs.base);
  for (const overlay of Object.keys(OVERLAYS) as Overlay[]) show(overlayLayers[overlay], !prefs.off.includes(overlay));
  // Cream lines read well on imagery but vanish on the pale maps.
  const light = prefs.base !== "satellite";
  // The library's own typing for this call is too large for the compiler to expand.
  const paint = map.setPaintProperty.bind(map) as (layer: string, property: string, value: string | number) => void;
  paint("parcel-line", "line-color", light ? "#4a4334" : "#fdf6d8");
  paint("parcel-casing", "line-opacity", light ? 0 : 0.45);
  paint("county-line", "line-color", light ? "#22291f" : "#ffffff");
  paint("owner-names", "text-color", light ? "#2b2618" : "#fdf6d8");
  paint("owner-names", "text-halo-color", light ? "rgba(255,255,255,0.9)" : "rgba(20,24,15,0.9)");
}

// ---- Controls -----------------------------------------------------------

function buildControls() {
  for (const [id, label] of Object.entries(BASES) as [Base, string][]) {
    const input = el("input", { type: "radio", name: "base", value: id, checked: prefs.base === id });
    input.addEventListener("change", () => {
      prefs.base = id;
      savePrefs();
      applyVisibility();
      updateHint();
    });
    $("bases").append(el("label", {}, input, el("span", { textContent: label })));
  }

  const switches = (Object.entries(OVERLAYS) as [Overlay, string][]).map(([id, label]) => {
    const input = el("input", { type: "checkbox", checked: !prefs.off.includes(id) });
    input.addEventListener("change", () => {
      prefs.off = input.checked ? prefs.off.filter((o) => o !== id) : [...prefs.off, id];
      savePrefs();
      applyVisibility();
    });
    return el("label", { className: "switch" }, el("span", { textContent: label }), input);
  });
  const legend = el("ul", { className: "legend" });
  for (const [shape, color, label] of LEGEND) {
    const swatch = el("i", { className: shape });
    swatch.style.setProperty("--c", color);
    legend.append(el("li", {}, swatch, label));
  }
  $("layers").append(
    el("h1", { textContent: meta.name }),
    el("p", { className: "sub", textContent: "Mississippi" }),
    ...switches,
    legend,
    el("p", { className: "fine", textContent: "Lines are approximate and are not a survey." }),
  );

  const toggle = $<HTMLButtonElement>("layers-toggle");
  const setOpen = (open: boolean) => {
    $("layers").hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  };
  toggle.addEventListener("click", () => setOpen($("layers").hidden !== false));
  setOpen(matchMedia("(min-width: 800px)").matches);
}

let offline = false;
function updateHint() {
  const text =
    offline && prefs.base !== "map" ? "Can't load this base map. Switch to Map, which works offline."
    : map.getZoom() < PARCEL_ZOOM ? "Zoom in to see property lines"
    : "";
  $("hint").textContent = text;
}
map.on("zoomend", updateHint);
map.on("error", (e) => {
  const source = (e as { sourceId?: string }).sourceId;
  // NAIP only sharpens the USGS imagery beneath it, so its failures are harmless.
  if (source === "usgs-imagery" || source === "usgs-topo") {
    offline = true;
    updateHint();
  } else if (source !== "naip") {
    console.error(e.error);
  }
});
addEventListener("online", () => {
  offline = false;
  updateHint();
});

// ---- Selecting land -----------------------------------------------------

/** Features repeat across tile edges; the pipeline gives each one a stable id. */
function unique(features: MapGeoJSONFeature[]) {
  return [...new Map(features.map((f) => [f.id, f])).values()];
}

function select(ids: number[]) {
  for (const layer of ["selected-fill", "selected-line"]) map.setFilter(layer, ["in", ["id"], ["literal", ids]]);
}

function closeDetail() {
  $("detail").hidden = true;
  select([]);
}

function row(label: string, value: string) {
  return value ? [el("dt", { textContent: label }), el("dd", { textContent: value })] : [];
}

const usDate = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return `${Number(m)}/${Number(d)}/${y}`;
};

function parcelCard(p: Parcel) {
  const acres = p.acres.toLocaleString("en-US", { maximumFractionDigits: p.acres < 10 ? 2 : 1 });
  const gap = p.tax_acres > 0 && Math.abs(p.tax_acres - p.acres) / Math.max(p.tax_acres, p.acres) > 0.1;
  return el(
    "article", { className: "parcel" },
    el("h2", { textContent: p.owner || "Owner not listed" }),
    el("p", { className: "acres", textContent: `${acres} acres` }),
    el(
      "dl", {},
      ...row("Tax roll acres", gap ? `${p.tax_acres.toLocaleString("en-US")} (differs from the mapped area)` : ""),
      ...row("Mail to", [p.addr1, p.addr2, p.city].filter(Boolean).join("\n")),
      ...row("Location", p.site),
      ...row("Section", p.str),
      ...row("Parcel", p.parcel),
      ...row("Deed", [p.deed, p.deed_date && usDate(p.deed_date)].filter(Boolean).join(", ")),
      ...row("Legal", p.legal),
    ),
    el("p", { className: "fine", textContent: `${p.tax_year} tax roll. Recent sales may be missing.` }),
  );
}

function inspect(point: Point, lngLat: { lng: number; lat: number }) {
  const hits = map.queryRenderedFeatures(point, { layers: HIT_LAYERS });
  const parcelHits = unique(hits.filter((f) => f.layer.id === "hit-parcels"));
  const parcels = parcelHits.map((f) => f.properties as Parcel);
  const land = unique(hits.filter((f) => f.layer.id === "hit-land")).map((f) => f.properties as Land);
  const zoomedOut = map.getZoom() < PARCEL_ZOOM;
  if (parcels.length === 0 && land.length === 0) {
    closeDetail();
    return;
  }

  const close = el("button", { type: "button", className: "close", textContent: "Close" });
  close.addEventListener("click", closeDetail);
  const statuses = zoomedOut && land.length === 0 ? [] : landStatus(land, parcels);
  $("detail").replaceChildren(
    el("header", {}, el("span", { textContent: `${lngLat.lat.toFixed(5)}, ${lngLat.lng.toFixed(5)}` }), close),
    ...statuses.map((s) => {
      const node = el("div", { className: "status" }, el("strong", { textContent: s.title }), el("p", { textContent: s.body }));
      node.dataset.tone = s.tone;
      return node;
    }),
    ...(parcels.length > 1 ? [el("p", { className: "sub", textContent: `${parcels.length} tax records cover this spot.` })] : []),
    ...parcels.map(parcelCard),
    ...(zoomedOut ? [el("p", { className: "sub", textContent: "Zoom in to see who owns this spot." })] : []),
  );
  $("detail").hidden = false;
  $("detail").scrollTop = 0;
  select(parcelHits.map((f) => Number(f.id)));
}

map.on("click", (e) => inspect(e.point, e.lngLat));
map.on("mousemove", (e) => {
  map.getCanvas().style.cursor = map.queryRenderedFeatures(e.point, { layers: HIT_LAYERS }).length ? "pointer" : "";
});
addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeDetail();
});

buildControls();
map.once("styledata", applyVisibility);
map.once("load", updateHint);
if (import.meta.env.DEV) Object.assign(window, { map });
