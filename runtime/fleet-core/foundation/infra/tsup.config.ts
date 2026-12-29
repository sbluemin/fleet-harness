import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "http/routing": "src/http/routing.ts",
    "http/catalog": "src/http/catalog.ts",
    "http/host-ports": "src/http/host-ports.ts",
    "http/mcp-transport": "src/http/mcp-transport.ts",

    "data-dir/paths": "src/data-dir/paths.ts",
    "fs-store": "src/fs-store/index.ts",
  },
  format: ["esm", "cjs"],
  dts: false,
  sourcemap: true,
  clean: true,
  target: "es2022"
});
