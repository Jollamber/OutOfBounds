import { App } from "@capacitor/app";
import {
  GeolocateControl, Map as MapView, NavigationControl, ScaleControl, addProtocol, setWorkerUrl,
  type LngLat, type MapGeoJSONFeature, type Point, type VectorTileSource,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";
import { $, el, megabytes } from "./dom";
import { makeDraggable } from "./sheet";
import { landStatus, type Land, type Parcel } from "./land";
import { Packs, isPhone, openMap, type County, type Source, type State } from "./packs";
import { COLORS, HIT_LAYERS, PARCEL_ZOOM, baseLayers, buildStyle, hatch, overlayLayers, type Base, type Overlay } from "./style";
import "./style.css";

const BASES: Record<Base, string> = { satellite: "Satellite", topo: "Topo", map: "Map" };
const OVERLAYS: Record<Overlay, string> = {
  parcels: "Property lines",
  names: "Owner names",
  public: "Public land",
  wma: "Wildlife Management Areas",
  section16: "16th Section school land",
};
const SOURCES: Record<Source, string> = { county: "County maps", maris: "MARIS 2024" };
const LEGEND: [string, string, string][] = [
  ["fill", COLORS.federal, "Federal land"],
  ["fill", COLORS.state, "State land"],
  ["fill", COLORS.local, "City or county land"],
  ["line", COLORS.wma, "WMA boundary"],
  ["hatch", COLORS.wma_private, "Private land inside a WMA"],
  ["hatch", COLORS.wma_limited, "WMA zone, closed or limited"],
  ["hatch", COLORS.section16, "16th Section: leased, not public"],
];

// ---- Remembered choices -------------------------------------------------

interface Prefs { base: Base; off: Overlay[]; source: Source }
function loadPrefs(): Prefs {
  const fallback: Prefs = { base: "satellite", off: [], source: "county" };
  try {
    const saved = JSON.parse(localStorage.getItem("prefs") ?? "{}") as Partial<Prefs>;
    return {
      base: saved.base && saved.base in BASES ? saved.base : fallback.base,
      off: Array.isArray(saved.off) ? saved.off.filter((o) => o in OVERLAYS) : [],
      source: saved.source && saved.source in SOURCES ? saved.source : fallback.source,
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
const overlaysUrl = new URL("data/ms/overlays.pmtiles", document.baseURI).href;
const protocol = new Protocol();
protocol.add(openMap(overlaysUrl));
addProtocol("pmtiles", protocol.tile);

const state = (await (await fetch("data/ms/state.json")).json()) as State;
const packs = await Packs.load(state, prefs.source, new URL("data/ms/basemap.pmtiles", document.baseURI).href);
const counties = new Map(state.counties.map((c) => [c.slug, c]));

const [west, south, east, north] = state.bounds;
const map = new MapView({
  container: "map",
  style: buildStyle(state, overlaysUrl),
  bounds: state.bounds,
  fitBoundsOptions: { padding: 24 },
  maxBounds: [west - 9, south - 3, east + 9, north + 3],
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
  for (const layer of ["owner-names", "county-names"]) {
    paint(layer, "text-color", light ? "#2b2618" : "#fdf6d8");
    paint(layer, "text-halo-color", light ? "rgba(255,255,255,0.9)" : "rgba(20,24,15,0.9)");
  }
}

let reloads = 0;
function reloadCountyTiles() {
  reloads += 1;
  for (const id of ["parcels", "basemap"]) {
    map.getSource<VectorTileSource>(id)?.setTiles([`pack://${id}/{z}/{x}/{y}?${reloads}`]);
  }
}

// ---- Layers panel ---------------------------------------------------------

type Panel = "layers" | "counties";
function openPanel(which: Panel | null) {
  for (const id of ["layers", "counties"] as const) {
    $(id).hidden = id !== which;
    $(`${id}-toggle`).setAttribute("aria-expanded", String(id === which));
  }
}
const panelOpen = (id: Panel) => $(id).hidden === false;
const isWide = () => matchMedia("(min-width: 800px)").matches;

new ResizeObserver(() => document.documentElement.style.setProperty("--bar", `${$("bar").offsetHeight}px`)).observe($("bar"));

function buildLayers() {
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
  const records = el("button", { type: "button", className: "quiet records" }, el("span", { textContent: "Property records" }), el("strong", { id: "records-in-use", textContent: SOURCES[packs.source] }));
  records.addEventListener("click", () => openPanel("counties"));
  $("layers").append(
    el("h1", { textContent: state.name }),
    ...switches,
    records,
    legend,
    el("p", { className: "fine", textContent: "Lines are approximate and are not a survey." }),
  );
  for (const id of ["layers", "counties"] as const) {
    $(`${id}-toggle`).addEventListener("click", () => openPanel(panelOpen(id) ? null : id));
  }
  openPanel(isWide() ? "layers" : null);
}

// ---- Counties -------------------------------------------------------------

const progress = new Map<string, number>();
const failed = new Set<string>();
/** The tapped spot, so its details can be shown again when the records behind them change. */
let tapped: { county?: string; at: LngLat } | null = null;

/** Reload the property lines, then show the tapped spot again from the new records. */
function recordsChanged(county?: string) {
  reloadCountyTiles();
  const spot = tapped;
  if (!spot || (county && spot.county !== county)) return;
  map.once("idle", () => {
    if (tapped === spot) inspect(map.project(spot.at), spot.at);
  });
}

const shortDate = (iso: string) => new Date(`${iso}T00:00`).toLocaleDateString("en-US", { month: "short", year: "numeric" });
/** Some counties leave dates out of their records. Then all that's known is when the map was copied. */
const ownDate = ({ newest, downloaded }: NonNullable<County["own"]>) =>
  newest ? `records to ${shortDate(newest)}` : `copied ${shortDate(downloaded)}`;
function sourceName(county: County, source: Source) {
  return source === "county" && county.own ? `County map, ${ownDate(county.own)}` : "MARIS, 2024 tax roll";
}

function setSource(source: Source) {
  if (source === packs.source) return;
  prefs.source = packs.source = source;
  savePrefs();
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name="source"]')) input.checked = input.value === source;
  $("records-in-use").textContent = SOURCES[source];
  for (const county of state.counties) refreshCounty(county);
  recordsChanged();
}

async function downloadCounty(county: County) {
  if (progress.has(county.slug)) return;
  failed.delete(county.slug);
  progress.set(county.slug, 0);
  refreshCounty(county);
  try {
    await packs.download(county, (fraction) => {
      progress.set(county.slug, fraction);
      refreshCounty(county);
    });
    recordsChanged(county.slug);
  } catch (e) {
    console.error(e);
    failed.add(county.slug);
  }
  progress.delete(county.slug);
  refreshCounty(county);
  updateHint();
}

/** The download button and its states. Every copy on screen updates together. */
function downloadControl(county: County, removable = true) {
  const box = el("div", { className: "download" });
  box.dataset.county = county.slug;
  box.dataset.removable = String(removable);
  fillDownload(box, county);
  return box;
}
function fillDownload(box: HTMLElement, county: County) {
  const fraction = progress.get(county.slug);
  if (fraction !== undefined) {
    const bar = el("progress", { max: 1, value: fraction });
    bar.setAttribute("aria-label", `Downloading ${county.name} County`);
    box.replaceChildren(bar, el("span", { textContent: `${Math.floor(fraction * 100)}%` }));
    return;
  }
  const size = packs.downloadSize(county);
  const inUse = packs.inUse(county);
  const items: HTMLElement[] = [];
  if (size > 0) {
    const verb = failed.has(county.slug) ? "Try again" : inUse === packs.wanted(county) ? "Update" : "Download";
    const button = el("button", { type: "button", textContent: `${verb}, ${megabytes(size)}` });
    button.addEventListener("click", () => void downloadCounty(county));
    items.push(button);
  }
  if (inUse && box.dataset.removable === "true") {
    const button = el("button", { type: "button", className: "quiet", textContent: "Remove" });
    button.setAttribute("aria-label", `Remove ${county.name} County`);
    button.addEventListener("click", () => {
      void packs.remove(county.slug).then(() => {
        closeDetail();
        reloadCountyTiles();
        refreshCounty(county);
      });
    });
    items.push(button);
  }
  if (failed.has(county.slug)) items.push(el("span", { className: "error", textContent: "Download failed. Check your connection." }));
  box.replaceChildren(...items);
}
function refreshCounty(county: County) {
  for (const box of document.querySelectorAll<HTMLElement>(`.download[data-county="${county.slug}"]`)) fillDownload(box, county);
  for (const note of document.querySelectorAll<HTMLElement>(`.source[data-county="${county.slug}"]`)) note.textContent = sourceNote(county);
}

/** Which records a county uses, for the list of counties. */
function sourceNote(county: County) {
  const wanted = packs.wanted(county);
  const inUse = packs.inUse(county);
  if (inUse && inUse !== wanted) return `Using ${sourceName(county, inUse)}`;
  return packs.source === "county" && !county.own ? "MARIS, 2024 tax roll. No newer county map" : sourceName(county, wanted);
}

function sourcePicker() {
  const picker = el("div", { className: "segmented" });
  picker.setAttribute("role", "radiogroup");
  picker.setAttribute("aria-label", "Property records");
  for (const [id, label] of Object.entries(SOURCES) as [Source, string][]) {
    const input = el("input", { type: "radio", name: "source", value: id, checked: packs.source === id });
    input.addEventListener("change", () => setSource(id));
    picker.append(el("label", {}, input, el("span", { textContent: label })));
  }
  return picker;
}

function buildCounties() {
  const list = el("ul", { className: "counties" });
  for (const county of state.counties) {
    const go = el("button", { type: "button", className: "quiet name", textContent: county.name });
    go.addEventListener("click", () => {
      map.fitBounds(county.bounds, { padding: 30 });
      if (!isWide()) openPanel(null);
    });
    const note = el("span", { className: "source", textContent: sourceNote(county) });
    note.dataset.county = county.slug;
    list.append(el("li", {}, el("div", { className: "place" }, go, note), ...(isPhone ? [downloadControl(county)] : [])));
  }
  $("counties").append(
    el("h1", { textContent: "Property records" }),
    sourcePicker(),
    el("p", {
      className: "sub",
      textContent: `County maps are newer and cover ${state.counties.filter((c) => c.own).length} of ${state.counties.length} counties. The rest use MARIS, the statewide file from 2024.`,
    }),
    el("h1", { textContent: "Counties" }),
    el("p", {
      className: "sub",
      textContent: isPhone ? "Download a county to see its property lines and owners, even without a signal." : "Choose a county to go there.",
    }),
    list,
  );
}

// ---- Hint at the bottom of the map ------------------------------------------

let offline = false;
function updateHint() {
  $("hint").textContent =
    offline && prefs.base !== "map" ? "Can't load this base map. Switch to Map, which works offline."
    : map.getZoom() < PARCEL_ZOOM ? "Zoom in to see property lines"
    : "";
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

const sheet = makeDraggable($("detail"), isWide, () => $("bar").getBoundingClientRect().bottom + 8);

function closeDetail() {
  tapped = null;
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

/** Parcel ids carry their county's number, and those from county maps start at 500,000. */
function origin(id: number): [County | undefined, Source] {
  return [state.counties.find((c) => c.num === Math.floor(id / 1_000_000)), id % 1_000_000 >= 500_000 ? "county" : "maris"];
}
function originNote(id: number, taxYear: string) {
  const [county, source] = origin(id);
  if (source === "maris" || !county?.own) return `From the statewide ${taxYear} tax roll (MARIS). Recent sales may be missing.`;
  const { newest } = county.own;
  return `From ${county.name} County's own map, copied ${shortDate(county.own.downloaded)}${newest ? `, with records to ${shortDate(newest)}` : ""}. Recent sales may be missing.`;
}

/** Offers the other source for a spot, when there is one. */
function otherRecords(county: County) {
  if (!county.own) return [];
  const inUse = packs.inUse(county);
  if (inUse && inUse !== packs.wanted(county)) {
    const what = packs.source === "county" ? `${county.name} County's own map has newer records.` : "The MARIS 2024 records aren't downloaded for this county.";
    return [el("p", { className: "sub other", textContent: what }), downloadControl(county, false)];
  }
  const other = inUse === "county" ? "maris" : "county";
  if (!packs.has(county, other)) return [];
  const button = el("button", { type: "button", className: "quiet other", textContent: other === "maris" ? "Switch to MARIS 2024" : "Switch to the county map" });
  button.addEventListener("click", () => setSource(other));
  return [button];
}

function parcelCard(p: Parcel, id: number) {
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
    el("p", { className: "fine", textContent: originNote(id, p.tax_year) }),
  );
}

function inspect(point: Point, lngLat: LngLat) {
  const hits = map.queryRenderedFeatures(point, { layers: HIT_LAYERS });
  const of = (layer: string) => unique(hits.filter((f) => f.layer.id === layer));
  const parcelHits = of("hit-parcels");
  const parcels = parcelHits.map((f) => f.properties as Parcel);
  const land = of("hit-land").map((f) => f.properties as Land);
  const county = counties.get(of("hit-county")[0]?.properties.slug as string);
  if (!county && land.length === 0 && parcels.length === 0) {
    closeDetail();
    return;
  }

  const close = el("button", { type: "button", className: "close", textContent: "Close" });
  close.addEventListener("click", closeDetail);
  const missing = county && !packs.inUse(county);
  tapped = { county: county?.slug, at: lngLat };
  const zoomedOut = map.getZoom() < PARCEL_ZOOM;
  // Without ownership records, silence about public land isn't evidence of private land.
  const statuses = parcels.length === 0 && land.length === 0 ? [] : landStatus(land, parcels);
  const where = [`${lngLat.lat.toFixed(5)}, ${lngLat.lng.toFixed(5)}`];
  if (county) where.push(`${county.name} County`);
  $("detail").replaceChildren(
    el("header", {}, sheet.handle(), el("span", { textContent: where.join("\n") }), close),
    ...statuses.map((s) => {
      const node = el("div", { className: "status" }, el("strong", { textContent: s.title }), el("p", { textContent: s.body }));
      node.dataset.tone = s.tone;
      return node;
    }),
    ...(parcels.length > 1 ? [el("p", { className: "sub", textContent: `${parcels.length} tax records cover this spot.` })] : []),
    ...parcelHits.map((f) => parcelCard(f.properties as Parcel, Number(f.id))),
    ...(county && parcels.length > 0 ? otherRecords(county) : []),
    ...(missing && parcels.length === 0
      ? [el("p", { textContent: `Download ${county.name} County to see property lines and owners here.` }), downloadControl(county, false)]
      : zoomedOut ? [el("p", { className: "sub", textContent: "Zoom in to see who owns this spot." })]
      : parcels.length === 0 ? [el("p", { className: "sub", textContent: "No tax parcel is mapped here. It may be a road or water." })]
      : []),
  );
  $("detail").hidden = false;
  $("detail").scrollTop = 0;
  sheet.refit();
  select(parcelHits.map((f) => Number(f.id)));
}

map.on("click", (e) => {
  inspect(e.point, e.lngLat);
  if (!isWide() && !$("detail").hidden) openPanel(null);
});
map.on("mousemove", (e) => {
  map.getCanvas().style.cursor = map.queryRenderedFeatures(e.point, { layers: ["hit-parcels", "hit-land"] }).length ? "pointer" : "";
});
addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeDetail();
});
if (isPhone) {
  void App.addListener("backButton", () => {
    if (!$("detail").hidden) closeDetail();
    else if (!isWide() && (panelOpen("layers") || panelOpen("counties"))) openPanel(null);
    else void App.minimizeApp();
  });
}

buildLayers();
buildCounties();
map.once("styledata", applyVisibility);
map.once("load", updateHint);
// The credits open over the hint on a narrow screen; there they start behind their (i) button.
if (!isWide()) {
  map.once("idle", () => {
    const credits = document.querySelector(".maplibregl-ctrl-attrib");
    credits?.removeAttribute("open");
    credits?.classList.remove("maplibregl-compact-show");
  });
}
if (import.meta.env.DEV) Object.assign(window, { map });
