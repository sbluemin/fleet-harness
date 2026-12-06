// Build in memory: exercise the same HTML and emitted static/dynamic chunks as production.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const configFile = fileURLToPath(new URL("../vite.screen.config.ts", import.meta.url));
const options = { configFile, logLevel: "silent", build: { write: false } };
await build(options);
console.log("PASS: production detached browser graph");

for (const [source, forbidden, symbol, dynamic] of [
  ["foundation/remote-stream/decoder.ts", "connection/ticketed-socket.ts", "openTicketedSocket", true],
  ["foundation/ui/popup-layer.tsx", "foundation/ui/store.ts", "focusFloatingWindow", false],
]) {
  const specifier = JSON.stringify(fileURLToPath(new URL(`../../fleet-screen/${forbidden}`, import.meta.url)));
  let injected = false;
  await assert.rejects(build({
    ...options,
    plugins: [{
      name: "test-detached-dependency",
      enforce: "pre",
      transform(code, id) {
        if (!id.replaceAll("\\", "/").endsWith(`/fleet-screen/${source}`)) return;
        injected = true;
        return code + "\n" + (dynamic
          ? `void import(${specifier}).then(m => { globalThis.__boundaryProbe = m.${symbol}; });`
          : `import { ${symbol} as probe } from ${specifier}; globalThis.__boundaryProbe = probe;`);
      },
    }],
  }), error => injected && error.plugin === "verify-single-react-copy"
    && error.message.includes("Detached browser-window.html must not bundle fleet-screen JS")
    && error.message.includes(`/fleet-screen/${forbidden}`));
  console.log(`PASS: rejected ${dynamic ? "dynamic" : "static"} dependency ${source} → ${forbidden}`);
}
