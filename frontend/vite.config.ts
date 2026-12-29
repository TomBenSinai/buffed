import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/** Writes the service worker with the list of files it has to keep on the phone. */
function serviceWorker(): Plugin {
  let out = "";
  return {
    name: "buffed-service-worker",
    apply: "build",
    configResolved: (config) => {
      out = join(config.root, config.build.outDir);
    },
    closeBundle: () => {
      const files = readdirSync(out, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && f.name !== "sw.js")
        .map((f) => join(f.parentPath, f.name))
        .sort();
      const hash = createHash("sha256");
      for (const file of files) hash.update(file.slice(out.length)).update(readFileSync(file));
      const paths = files.map((f) => f.slice(out.length)).map((f) => (f === "/index.html" ? "/" : f));
      const source = readFileSync(join(import.meta.dirname, "sw.js"), "utf8");
      writeFileSync(
        join(out, "sw.js"),
        source
          .replace("__VERSION__", hash.digest("hex").slice(0, 12))
          .replace("__FILES__", JSON.stringify(paths)),
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorker()],
  // The security policy forbids data: fonts, so never inline files.
  build: { assetsInlineLimit: 0 },
  server: { proxy: { "/api": "http://127.0.0.1:8420" } },
  test: { environment: "jsdom", restoreMocks: true, unstubGlobals: true },
});
