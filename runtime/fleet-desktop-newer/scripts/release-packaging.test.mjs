import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BUNDLE_ID,
  REQUIRED_RELEASE_SECRETS,
  assertReleaseCodesignDetails,
  decodeCscLink,
  renderMacFeedYaml,
  selectDeveloperIdIdentity,
  validateReleaseSecrets,
} from "./pack-mac.mjs";
import { verifyReleaseAssets } from "./upload-release-assets.mjs";

const COMPLETE_SECRETS = {
  CSC_LINK: Buffer.from("fake-p12").toString("base64"),
  CSC_KEY_PASSWORD: "secret",
  APPLE_ID: "release@example.com",
  APPLE_APP_SPECIFIC_PASSWORD: "xxxx-xxxx-xxxx-xxxx",
  APPLE_TEAM_ID: "8TJ9GTYF8J",
};

test("pack-mac release preflight fails when any of the 5 secrets is missing or invalid", () => {
  assert.equal(validateReleaseSecrets(COMPLETE_SECRETS).appleTeamId, "8TJ9GTYF8J");
  for (const key of REQUIRED_RELEASE_SECRETS) {
    const partial = { ...COMPLETE_SECRETS };
    delete partial[key];
    assert.throws(() => validateReleaseSecrets(partial), new RegExp(key));
  }
  assert.throws(
    () => validateReleaseSecrets({ ...COMPLETE_SECRETS, APPLE_TEAM_ID: "bad-team" }),
    /APPLE_TEAM_ID/,
  );
});

test("pack-mac decodes CSC_LINK and enforces Developer ID signing details", () => {
  const payload = Buffer.from("pkcs12-bytes");
  assert.deepEqual(decodeCscLink(payload.toString("base64")), payload);
  assert.deepEqual(decodeCscLink(`data:application/x-pkcs12;base64,${payload.toString("base64")}`), payload);
  assert.throws(() => decodeCscLink("not!base64!at!all"));

  const identities = [
    { hash: "A".repeat(40), name: "Apple Development: Dev (8TJ9GTYF8J)" },
    { hash: "B".repeat(40), name: "Developer ID Application: Example Co (8TJ9GTYF8J)" },
  ];
  assert.equal(selectDeveloperIdIdentity(identities, "8TJ9GTYF8J").hash, "B".repeat(40));
  assert.throws(() => selectDeveloperIdIdentity(identities, "OTHERTEAM1"), /APPLE_TEAM_ID/);
  assert.throws(() => selectDeveloperIdIdentity([identities[0]], "8TJ9GTYF8J"), /Developer ID Application/);

  const validAppDetails = [
    `Identifier=${BUNDLE_ID}`,
    "CodeDirectory v=20500 size=100 flags=0x10000(runtime) hashes=1+7 location=embedded",
    "Authority=Developer ID Application: Example Co (8TJ9GTYF8J)",
    "Timestamp=Dec 25, 2026 at 18:00:00",
    "TeamIdentifier=8TJ9GTYF8J",
  ].join("\n");
  assert.doesNotThrow(() =>
    assertReleaseCodesignDetails(validAppDetails, {
      expectedIdentifier: BUNDLE_ID,
      expectedTeamId: "8TJ9GTYF8J",
      requireRuntime: true,
    }),
  );

  // Rejects adhoc, missing timestamp, missing hardened runtime, wrong team, wrong identifier.
  assert.throws(() =>
    assertReleaseCodesignDetails("Signature=adhoc\n", { expectedTeamId: "8TJ9GTYF8J" }),
  );
  assert.throws(() =>
    assertReleaseCodesignDetails(validAppDetails.replace("Timestamp=Dec 25, 2026 at 18:00:00", "Timestamp=none"), {
      expectedIdentifier: BUNDLE_ID,
      expectedTeamId: "8TJ9GTYF8J",
      requireRuntime: true,
    }),
  );
  assert.throws(() =>
    assertReleaseCodesignDetails(validAppDetails.replace("flags=0x10000(runtime)", "flags=0x0(none)"), {
      expectedIdentifier: BUNDLE_ID,
      expectedTeamId: "8TJ9GTYF8J",
      requireRuntime: true,
    }),
  );
  assert.throws(() =>
    assertReleaseCodesignDetails(validAppDetails.replace("TeamIdentifier=8TJ9GTYF8J", "TeamIdentifier=OTHERTEAM1"), {
      expectedIdentifier: BUNDLE_ID,
      expectedTeamId: "8TJ9GTYF8J",
      requireRuntime: true,
    }),
  );
});

test("upload-release-assets verifies mac and win feed version, filenames, and hashes", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fleet-upload-verify-"));
  try {
    const version = "0.94.0";
    const zipBytes = Buffer.from("zip-release-bytes");
    const dmgBytes = Buffer.from("dmg-release-bytes");
    const exeBytes = Buffer.from("exe-release-bytes");
    const zipName = `Fleet-Desktop-${version}-mac-arm64.zip`;
    const dmgName = `Fleet-Desktop-${version}-mac-arm64.dmg`;
    const exeName = `Fleet-Desktop-${version}-win-x64.exe`;

    writeFileSync(path.join(dir, zipName), zipBytes);
    writeFileSync(path.join(dir, dmgName), dmgBytes);
    writeFileSync(path.join(dir, exeName), exeBytes);

    const makeInfo = (name, bytes) => ({
      name,
      sha512: createHash("sha512").update(bytes).digest("base64"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
    });

    const macFeed = renderMacFeedYaml({
      version,
      zip: makeInfo(zipName, zipBytes),
      dmg: makeInfo(dmgName, dmgBytes),
      releaseDate: "2026-12-25T09:00:00.000Z",
    });
    writeFileSync(path.join(dir, "latest-fleet-desktop-mac.yml"), macFeed);

    const macFiles = await verifyReleaseAssets({ platform: "mac", version, dir });
    assert.deepEqual(
      macFiles.map((f) => path.basename(f)),
      [dmgName, zipName, "latest-fleet-desktop-mac.yml"],
    );

    const exeInfo = makeInfo(exeName, exeBytes);
    writeFileSync(
      path.join(dir, "latest-fleet-desktop.yml"),
      [
        `version: ${version}`,
        "files:",
        `  - url: ${exeName}`,
        `    sha512: ${exeInfo.sha512}`,
        `    sha256: ${exeInfo.sha256}`,
        `    size: ${exeInfo.size}`,
        `path: ${exeName}`,
        `sha512: ${exeInfo.sha512}`,
        "releaseDate: '2026-12-25T09:00:00.000Z'",
        "",
      ].join("\n"),
    );

    const winFiles = await verifyReleaseAssets({ platform: "win", version, dir });
    assert.deepEqual(
      winFiles.map((f) => path.basename(f)),
      [exeName, "latest-fleet-desktop.yml"],
    );

    // Rejects version mismatch.
    await assert.rejects(
      () => verifyReleaseAssets({ platform: "mac", version: "0.95.0", dir }),
      /declares version 0\.94\.0, expected 0\.95\.0/,
    );

    // Rejects tampered installer bytes (sha512 mismatch).
    writeFileSync(path.join(dir, exeName), Buffer.from("tampered-exe-bytes"));
    await assert.rejects(
      () => verifyReleaseAssets({ platform: "win", version, dir }),
      /does not match the sha512/,
    );

    // Rejects wrong filename in feed.
    writeFileSync(
      path.join(dir, "latest-fleet-desktop.yml"),
      `version: ${version}\nfiles:\n  - url: Fleet-Console-${version}-win-x64.exe\n    sha512: ${exeInfo.sha512}\n`,
    );
    await assert.rejects(
      () => verifyReleaseAssets({ platform: "win", version, dir }),
      /missing expected installer entry/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
