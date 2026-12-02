import path from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const previewDir = path.dirname(fileURLToPath(import.meta.url));

/** Development-only Vite config for launching the Fleet Browser chrome preview workbench. */
export default defineConfig({
  root: previewDir,
  plugins: [react()],
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  server: {
    host: "127.0.0.1",
    port: 4179,
    strictPort: false,
  },
});
