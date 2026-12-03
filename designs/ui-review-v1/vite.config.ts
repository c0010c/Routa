import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const dir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: dir,
  plugins: [react()],
  clearScreen: false,
  cacheDir: path.resolve(dir, ".vite-cache"),
  server: {
    host: "127.0.0.1",
    port: 4180,
    strictPort: false,
    fs: {
      allow: [path.resolve(dir, "../..")],
    },
  },
});
