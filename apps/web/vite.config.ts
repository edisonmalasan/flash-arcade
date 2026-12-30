import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "flash-arcade-shell",
      apply: "build",
      enforce: "post",
      generateBundle(_, bundle) {
        // First visits load the entry point before a worker controls the page.
        // Include Vite's versioned shell files in the worker, leaving artwork on demand.
        const assets = Object.keys(bundle)
          .filter((name) => /^assets\/.*\.(js|css|woff2)$/.test(name))
          .map((name) => "/" + name);
        const worker = readFileSync(new URL("./public/sw.js", import.meta.url), "utf8");
        this.emitFile({
          type: "asset",
          fileName: "sw.js",
          source: `self.shellAssets = ${JSON.stringify(assets)};\n${worker}`,
        });
      },
    },
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:4000",
        changeOrigin: true,
      },
    },
  },
});
