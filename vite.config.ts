import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;
const tauriCore = fileURLToPath(new URL("./src/tauriCore.ts", import.meta.url));

// Sends the app's `@tauri-apps/api/core` imports through src/tauriCore.ts, which times every
// command for the diagnostics log; the wrapper itself still gets the real module.
const timedInvoke = {
  name: "gitilla-timed-invoke",
  enforce: "pre" as const,
  resolveId(source: string, importer?: string) {
    if (source !== "@tauri-apps/api/core" || !importer || importer.includes("node_modules") || importer.replace(/\\/g, "/") === tauriCore.replace(/\\/g, "/")) return null;
    return tauriCore;
  },
};

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [timedInvoke, react()],
  build: { rollupOptions: { input: ["index.html", "tour.html"] } },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
