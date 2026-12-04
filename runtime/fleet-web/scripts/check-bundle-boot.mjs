import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveModuleEntryScripts, runBundleBootCli } from "../../../scripts/check-bundle-boot.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_WEB_DIST_DIR = path.resolve(SCRIPT_DIR, "..", "dist");
export { resolveModuleEntryScripts };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBundleBootCli(process.argv.slice(2), { defaultDistDir: DEFAULT_WEB_DIST_DIR })
    .then(() => {
      process.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
    })
    .catch((error) => {
      const message = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
      console.error(`Bundle boot smoke failed:\n${message}`);
      process.exit(1);
    });
}
