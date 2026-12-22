/**
 * County map files. On a phone they are downloaded and kept for offline use; on
 * the web they are read straight from the server. Either way the map asks for
 * tiles through the "pack" protocol and doesn't care where they come from.
 */
import { Capacitor } from "@capacitor/core";
import { FileTransfer } from "@capacitor/file-transfer";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { AJAXError, addProtocol } from "maplibre-gl";
import { PMTiles } from "pmtiles";
import { LocalSource } from "./local-source";

/** Where property records come from: the county's own map, or the statewide MARIS file. */
export type Source = "county" | "maris";
/** One downloadable file. Both sources share the same roads and place names. */
export type Part = Source | "basemap";

export interface County {
  /** 1 to 82, and the millions digits of every parcel id in the county. */
  num: number;
  slug: string;
  name: string;
  bounds: [number, number, number, number];
  label: [number, number];
  parcels: number;
  bytes: { parcels: number; basemap: number };
  /** The county's own map, for counties that publish one newer than the statewide file. */
  own?: { parcels: number; bytes: number; newest: string; downloaded: string };
}
export interface State {
  name: string;
  /** Release of the statewide records and basemaps. */
  version: string;
  /** Release of the counties' own records. */
  countyVersion: string;
  bounds: [number, number, number, number];
  counties: County[];
}

const PARTS: Part[] = ["county", "maris", "basemap"];
const RELEASES = "https://github.com/Jollamber/OutOfBounds/releases/download";
const FOLDER = "packs";
const INDEX = `${FOLDER}/installed.json`;
/** The statewide basemap inside the app covers these zooms; county files carry on from there. */
const OVERVIEW_ZOOM = 11;

export const isPhone = Capacitor.isNativePlatform();
export const openMap = (url: string) => new PMTiles(new LocalSource(url));
const otherSource = (source: Source): Source => (source === "county" ? "maris" : "county");

function tileBounds(z: number, x: number, y: number) {
  const n = 2 ** z;
  const lng = (i: number) => (i / n) * 360 - 180;
  const lat = (i: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * i) / n))) * 180) / Math.PI;
  return [lng(x), lat(y + 1), lng(x + 1), lat(y)];
}

const fileName = (slug: string, part: Part) => `${slug}-${part === "basemap" ? "basemap" : "parcels"}.pmtiles`;
/** Statewide and county releases use the same file names, so each version gets its own folder. */
const storedAt = (slug: string, part: Part, version: string) => `${FOLDER}/${part === "county" ? `county-${version}` : version}/${fileName(slug, part)}`;

type Versions = Partial<Record<Part, string>>;

/** Version 0.1 kept one version per county and only had statewide records. */
function readIndex(saved: Record<string, string | Versions>): Record<string, Versions> {
  return Object.fromEntries(Object.entries(saved).map(([slug, v]) => [slug, typeof v === "string" ? { maris: v, basemap: v } : v]));
}

export class Packs {
  readonly state: State;
  /** The source to use wherever there is a choice. */
  source: Source;
  private readonly open = new Map<string, Partial<Record<Part, PMTiles>>>();
  private readonly versions = new Map<string, Versions>();
  private readonly overview: PMTiles;

  private constructor(state: State, source: Source, overviewUrl: string) {
    this.state = state;
    this.source = source;
    this.overview = openMap(overviewUrl);
    addProtocol("pack", async ({ url }) => {
      const [layer, z, x, y] = url.replace("pack://", "").split("?")[0].split("/");
      return { data: await this.tile(layer as "parcels" | "basemap", Number(z), Number(x), Number(y)) };
    });
  }

  static async load(state: State, source: Source, overviewUrl: string) {
    const packs = new Packs(state, source, overviewUrl);
    if (isPhone) await packs.readInstalled();
    else {
      for (const c of state.counties) {
        for (const part of PARTS) {
          if (part === "county" && !c.own) continue;
          packs.openFrom(c.slug, part, new URL(`packs/${part === "county" ? "county/" : ""}${fileName(c.slug, part)}`, document.baseURI).href);
        }
      }
    }
    return packs;
  }

  /** The source this county should use: the chosen one, if the county has it. */
  wanted(c: County): Source {
    return c.own ? this.source : "maris";
  }

  /** The source this county's records come from right now, or null if none are on this device. */
  inUse(c: County): Source | null {
    const wanted = this.wanted(c);
    return this.has(c, wanted) ? wanted : this.has(c, otherSource(wanted)) ? otherSource(wanted) : null;
  }

  has(c: County, part: Part) {
    return this.open.get(c.slug)?.[part] !== undefined;
  }

  /** Files still to fetch for this county to show the wanted source in its current version. */
  private needed(c: County): Part[] {
    if (!isPhone) return [];
    const have = this.versions.get(c.slug) ?? {};
    return [this.wanted(c), "basemap" as const].filter((part) => have[part] !== this.versionOf(part));
  }

  private versionOf(part: Part) {
    return part === "county" ? this.state.countyVersion : this.state.version;
  }

  private size(c: County, part: Part) {
    return part === "county" ? (c.own?.bytes ?? 0) : c.bytes[part === "maris" ? "parcels" : "basemap"];
  }

  /** Bytes left to download; zero when this county is ready and current. */
  downloadSize(c: County) {
    return this.needed(c).reduce((sum, part) => sum + this.size(c, part), 0);
  }

  private openFrom(slug: string, part: Part, url: string) {
    this.open.set(slug, { ...this.open.get(slug), [part]: openMap(url) });
  }

  private async tile(layer: "parcels" | "basemap", z: number, x: number, y: number): Promise<ArrayBuffer> {
    if (layer === "basemap" && z <= OVERVIEW_ZOOM) return (await this.overview.getZxy(z, x, y))?.data ?? new ArrayBuffer(0);
    const [west, south, east, north] = tileBounds(z, x, y);
    const near = this.state.counties.filter(({ slug, bounds: [w, s, e, n] }) => this.open.has(slug) && !(e < west || w > east || n < south || s > north));
    // Tiles on a county line are complete in both counties' files, so the first match will do. Trying the
    // chosen source in every county first keeps one county's fallback from covering its neighbour's records.
    for (const part of layer === "basemap" ? (["basemap"] as const) : [this.source, otherSource(this.source)]) {
      for (const { slug } of near) {
        const found = await this.open.get(slug)?.[part]?.getZxy(z, x, y);
        if (found) return found.data;
      }
    }
    // "Not found", rather than a blank, makes the map stretch a coarser tile to fit (the source is "sparse").
    if (layer === "basemap" && !near.some(({ slug }) => this.open.get(slug)?.basemap)) throw new AJAXError(404, "County not downloaded", `${layer}/${z}/${x}/${y}`, new Blob());
    return new ArrayBuffer(0);
  }

  // ---- Phone storage ---------------------------------------------------

  private async readInstalled() {
    let index: Record<string, Versions> = {};
    try {
      const file = await Filesystem.readFile({ path: INDEX, directory: Directory.Data, encoding: Encoding.UTF8 });
      index = readIndex(JSON.parse(file.data as string) as Record<string, string | Versions>);
    } catch {
      return; // nothing downloaded yet
    }
    for (const c of this.state.counties) {
      for (const part of PARTS) {
        const version = index[c.slug]?.[part];
        if (version) await this.openInstalled(c.slug, part, version);
      }
    }
  }

  private async openInstalled(slug: string, part: Part, version: string) {
    const { uri } = await Filesystem.getUri({ path: storedAt(slug, part, version), directory: Directory.Data });
    this.versions.set(slug, { ...this.versions.get(slug), [part]: version });
    this.openFrom(slug, part, Capacitor.convertFileSrc(uri));
  }

  private async saveIndex() {
    await Filesystem.writeFile({
      path: INDEX, directory: Directory.Data, encoding: Encoding.UTF8, recursive: true,
      data: JSON.stringify(Object.fromEntries(this.versions)),
    });
  }

  async download(county: County, onProgress: (fraction: number) => void) {
    const total = this.downloadSize(county);
    let done = 0;
    for (const part of this.needed(county)) {
      const version = this.versionOf(part);
      const before = this.versions.get(county.slug)?.[part];
      const path = storedAt(county.slug, part, version);
      const url = `${RELEASES}/data-ms-${part === "county" ? "county-" : ""}${version}/${fileName(county.slug, part)}`;
      const expected = this.size(county, part);
      await Filesystem.mkdir({ path: path.slice(0, path.lastIndexOf("/")), directory: Directory.Data, recursive: true }).catch(() => undefined);
      const { uri } = await Filesystem.getUri({ path, directory: Directory.Data });
      const listener = await FileTransfer.addListener("progress", (p) => {
        if (p.url === url) onProgress(Math.min(1, (done + p.bytes) / total));
      });
      try {
        await FileTransfer.downloadFile({ url, path: uri, progress: true });
        const { size } = await Filesystem.stat({ path, directory: Directory.Data });
        if (size !== expected) throw new Error(`${url} is ${size} bytes, expected ${expected}`);
      } catch (e) {
        await this.deleteFile(path); // never keep half a file
        throw e;
      } finally {
        await listener.remove();
      }
      done += expected;
      await this.openInstalled(county.slug, part, version);
      await this.saveIndex();
      if (before) await this.deleteFile(storedAt(county.slug, part, before));
    }
  }

  /** Removes everything stored for a county, from both sources. */
  async remove(slug: string) {
    const versions = this.versions.get(slug) ?? {};
    this.open.delete(slug);
    this.versions.delete(slug);
    await this.saveIndex();
    for (const part of PARTS) {
      const version = versions[part];
      if (version) await this.deleteFile(storedAt(slug, part, version));
    }
  }

  private async deleteFile(path: string) {
    await Filesystem.deleteFile({ path, directory: Directory.Data }).catch(() => undefined);
  }
}
