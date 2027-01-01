import { exec } from "node:child_process";

const checks = [
  "check:core-boundary",
  "check:package-boundary",
  "check:old-shell-node-floor",
  "check:composer-attachments",
  "check:windows-hidden-spawn",
  "check:rules-of-hooks",
];

for (const check of checks) {
  exec(`pnpm run ${check}`, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) {
      process.exitCode = 1;
      console.error(`FAIL ${check} (${error.signal ?? error.code})`);
      console.error((stdout + stderr).trim() || error.message);
    } else {
      console.log(`PASS ${check}`);
    }
  });
}
