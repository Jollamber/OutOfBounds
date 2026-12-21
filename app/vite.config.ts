import { defineConfig } from "vite";

export default defineConfig({
  base: "./", // relative paths, so the same build works on a website and inside the Android app
  build: { target: "es2023" },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["maplibre-gl"] },
});
