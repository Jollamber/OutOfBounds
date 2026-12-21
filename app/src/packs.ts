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

export type Layer = "parcels" | "basemap";
export interface County {
  slug: string;
  name: string;
  bounds: [number, number, number, number];
  label: [number, number];
  parcels: number;
  bytes: Record<Layer, number>;
}
export interface State {
  name: string;
  version: string;
  bounds: [number, number, number, number];
  counties: County[];
}

const LAYERS: Layer[] = ["parcels", "basemap"];
const RELEASES = "https://github.com/Jollamber/OutOfBounds/releases/download";
const FOLDER = "packs";
const INDEX = `${FOLDER}/installed.json`;
/** The statewide basemap inside the app covers these zooms; county files carry on from there. */
const OVERVIEW_ZOOM = 11;

export const isPhone = Capacitor.isNativePlatform();
export const openMap = (url: string) => new PMTiles(new LocalSource(url));
export const packSize = (c: County) => LAYERS.reduce((sum, layer) => sum + c.bytes[layer], 0);

type Archives = Record<Layer, PMTiles>;

function tileBounds(z: number, x: number, y: number) {
  const n = 2 ** z;
  const lng = (i: number) => (i / n) * 360 - 180;
  const lat = (i: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * i) / n))) * 180) / Math.PI;
  return [lng(x), lat(y + 1), lng(x + 1), lat(y)];
}

export class Packs {
  readonly state: State;
  private readonly open = new Map<string, Archives>();
  private readonly versions = new Map<string, string>();
  private readonly overview: PMTiles;

  private constructor(state: State, overviewUrl: string) {
    this.state = state;
    this.overview = openMap(overviewUrl);
    addProtocol("pack", async ({ url }) => {
      const [layer, z, x, y] = url.replace("pack://", "").split("?")[0].split("/");
      return { data: await this.tile(layer as Layer, Number(z), Number(x), Number(y)) };
    });
  }

  static async load(state: State, overviewUrl: string) {
    const packs = new Packs(state, overviewUrl);
    if (isPhone) await packs.readInstalled();
    else for (const c of state.counties) packs.openFrom(c.slug, (layer) => new URL(`packs/${c.slug}-${layer}.pmtiles`, document.baseURI).href);
    return packs;
  }

  has(slug: string) {
    return this.open.has(slug);
  }

  /** Installed, but from an older data release than this app knows about. */
  isOutdated(slug: string) {
    return this.has(slug) && isPhone && this.versions.get(slug) !== this.state.version;
  }

  private openFrom(slug: string, url: (layer: Layer) => string) {
    this.open.set(slug, { parcels: openMap(url("parcels")), basemap: openMap(url("basemap")) });
  }

  private async tile(layer: Layer, z: number, x: number, y: number): Promise<ArrayBuffer> {
    if (layer === "basemap" && z <= OVERVIEW_ZOOM) return (await this.overview.getZxy(z, x, y))?.data ?? new ArrayBuffer(0);
    const [west, south, east, north] = tileBounds(z, x, y);
    let covered = false;
    for (const county of this.state.counties) {
      const [w, s, e, n] = county.bounds;
      if (e < west || w > east || n < south || s > north) continue;
      const archives = this.open.get(county.slug);
      if (!archives) continue;
      covered = true;
      // Tiles on a county line are complete in both counties' files, so the first match will do.
      const found = await archives[layer].getZxy(z, x, y);
      if (found) return found.data;
    }
    // "Not found", rather than a blank, makes the map stretch a coarser tile to fit (the source is "sparse").
    if (layer === "basemap" && !covered) throw new AJAXError(404, "County not downloaded", `${layer}/${z}/${x}/${y}`, new Blob());
    return new ArrayBuffer(0);
  }

  // ---- Phone storage ---------------------------------------------------

  private async readInstalled() {
    let index: Record<string, string> = {};
    try {
      const file = await Filesystem.readFile({ path: INDEX, directory: Directory.Data, encoding: Encoding.UTF8 });
      index = JSON.parse(file.data as string) as Record<string, string>;
    } catch {
      return; // nothing downloaded yet
    }
    for (const [slug, version] of Object.entries(index)) {
      if (this.state.counties.some((c) => c.slug === slug)) await this.openInstalled(slug, version);
    }
  }

  private async openInstalled(slug: string, version: string) {
    const urls = {} as Record<Layer, string>;
    for (const layer of LAYERS) {
      const { uri } = await Filesystem.getUri({ path: `${FOLDER}/${version}/${slug}-${layer}.pmtiles`, directory: Directory.Data });
      urls[layer] = Capacitor.convertFileSrc(uri);
    }
    this.versions.set(slug, version);
    this.openFrom(slug, (layer) => urls[layer]);
  }

  private async saveIndex() {
    await Filesystem.writeFile({
      path: INDEX, directory: Directory.Data, encoding: Encoding.UTF8, recursive: true,
      data: JSON.stringify(Object.fromEntries(this.versions)),
    });
  }

  async download(county: County, onProgress: (fraction: number) => void) {
    const version = this.state.version;
    const old = this.versions.get(county.slug);
    const total = packSize(county);
    let done = 0;
    const paths = LAYERS.map((layer) => `${FOLDER}/${version}/${county.slug}-${layer}.pmtiles`);
    await Filesystem.mkdir({ path: `${FOLDER}/${version}`, directory: Directory.Data, recursive: true }).catch(() => undefined);
    try {
      for (const [i, layer] of LAYERS.entries()) {
        const url = `${RELEASES}/data-ms-${version}/${county.slug}-${layer}.pmtiles`;
        const { uri } = await Filesystem.getUri({ path: paths[i], directory: Directory.Data });
        const listener = await FileTransfer.addListener("progress", (p) => {
          if (p.url === url) onProgress(Math.min(1, (done + p.bytes) / total));
        });
        try {
          await FileTransfer.downloadFile({ url, path: uri, progress: true });
        } finally {
          await listener.remove();
        }
        const { size } = await Filesystem.stat({ path: paths[i], directory: Directory.Data });
        if (size !== county.bytes[layer]) throw new Error(`${layer} file is ${size} bytes, expected ${county.bytes[layer]}`);
        done += size;
      }
    } catch (e) {
      // Never leave half a county behind, unless it is the copy already in use.
      if (old !== version) await this.deleteFiles(county.slug, version);
      throw e;
    }
    await this.openInstalled(county.slug, version);
    await this.saveIndex();
    if (old && old !== version) await this.deleteFiles(county.slug, old);
  }

  async remove(slug: string) {
    const version = this.versions.get(slug);
    this.open.delete(slug);
    this.versions.delete(slug);
    await this.saveIndex();
    if (version) await this.deleteFiles(slug, version);
  }

  private async deleteFiles(slug: string, version: string) {
    for (const layer of LAYERS) {
      await Filesystem.deleteFile({ path: `${FOLDER}/${version}/${slug}-${layer}.pmtiles`, directory: Directory.Data }).catch(() => undefined);
    }
  }
}

