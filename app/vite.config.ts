import { createReadStream, statSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Connect, type Plugin } from "vite";

const PACKS = join(import.meta.dirname, "../data/packs");

/** Serves the county files, which are too big to copy into every build. */
const servePacks: Connect.NextHandleFunction = (req, res, next) => {
  const [, own, name] = /^\/packs\/(county\/)?([a-z-]+\.pmtiles)(?:\?.*)?$/.exec(req.url ?? "") ?? [];
  if (!name) return next();
  const path = join(PACKS, own ? "ms-county" : "ms", name);
  const size = statSync(path, { throwIfNoEntry: false })?.size;
  if (size === undefined) {
    res.statusCode = 404;
    return res.end();
  }
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start >= size || end < start) {
    res.writeHead(416, { "Content-Range": `bytes */${size}` });
    return res.end();
  }
  res.writeHead(range ? 206 : 200, {
    "Accept-Ranges": "bytes",
    "Content-Length": end - start + 1,
    "Content-Type": "application/octet-stream",
    ...(range && { "Content-Range": `bytes ${start}-${end}/${size}` }),
  });
  createReadStream(path, { start, end }).pipe(res);
};
const packs: Plugin = {
  name: "county-packs",
  configureServer: (server) => void server.middlewares.use(servePacks),
  configurePreviewServer: (server) => void server.middlewares.use(servePacks),
};

export default defineConfig({
  base: "./", // relative paths, so the same build works on a website and inside the Android app
  build: { target: "es2023", chunkSizeWarningLimit: 1500 },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["maplibre-gl"] },
  plugins: [packs],
});
