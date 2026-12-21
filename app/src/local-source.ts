import type { RangeResponse, Source } from "pmtiles";

/**
 * Reads part of a map file. The stock reader falls short in two ways here:
 * - Capacitor's server on Android starts a range in the right place but keeps
 *   sending to the end of the file, so this takes what it asked for and hangs up.
 * - Chromium's cache can fail one of several identical range requests made at
 *   once, which leaves a hole in the map, so this stays out of the cache.
 */
export class LocalSource implements Source {
  constructor(private readonly url: string) {}

  getKey() {
    return this.url;
  }

  async getBytes(offset: number, length: number, signal?: AbortSignal): Promise<RangeResponse> {
    const response = await fetch(this.url, { signal, cache: "no-store", headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
    if (response.status !== 206 || !response.body) throw new Error(`Can't read ${this.url} (${response.status})`);
    const bytes = new Uint8Array(length);
    const reader = response.body.getReader();
    let filled = 0;
    while (filled < length) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes.set(value.subarray(0, length - filled), filled);
      filled += Math.min(value.length, length - filled);
    }
    await reader.cancel();
    // The first read of a small file asks for more than there is.
    return { data: bytes.buffer.slice(0, filled) };
  }
}
