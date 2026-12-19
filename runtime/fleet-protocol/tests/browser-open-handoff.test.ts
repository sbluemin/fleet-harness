import {
  buildFleetBrowserDeepLink,
  DESKTOP_BROWSER_OPEN_EVENT,
  DESKTOP_BROWSER_OPEN_PATH,
  FLEET_BROWSER_DEEP_LINK_BASE,
  isFleetBrowserOpenTarget,
  parseFleetBrowserDeepLink,
} from "../desktop/browser-surface.js";

function assertEqual(actual: unknown, expected: unknown, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

const COMMODORE_ID = "11111111-2222-3333-4444-555555555555";
const OBJECTIVE_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

// 1. Building deep links keeps only valid UUIDs and never embeds origins/tokens.
assertEqual(buildFleetBrowserDeepLink(), FLEET_BROWSER_DEEP_LINK_BASE, "empty deep link");
assertEqual(
  buildFleetBrowserDeepLink({ commodoreId: "not-a-uuid", objectiveId: null }),
  FLEET_BROWSER_DEEP_LINK_BASE,
  "invalid uuid omitted",
);
assertEqual(
  buildFleetBrowserDeepLink({ commodoreId: COMMODORE_ID }),
  `fleet://browser?commodoreId=${COMMODORE_ID}`,
  "commodore only",
);
assertEqual(
  buildFleetBrowserDeepLink({ commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID }),
  `fleet://browser?commodoreId=${COMMODORE_ID}&objectiveId=${OBJECTIVE_ID}`,
  "commodore and objective",
);

// 2. Parsing accepts valid links (with case-insensitive scheme/host) and rejects malformed/suspicious links.
assertEqual(parseFleetBrowserDeepLink("fleet://browser"), {}, "bare fleet://browser");
assertEqual(
  parseFleetBrowserDeepLink(`FLEET://BROWSER?commodoreId=${COMMODORE_ID}&objectiveId=${OBJECTIVE_ID}`),
  { commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID },
  "uppercase scheme/host",
);
assertEqual(
  parseFleetBrowserDeepLink(`fleet://browser?commodoreId=${COMMODORE_ID}`),
  { commodoreId: COMMODORE_ID },
  "commodore query",
);

const rejectedLinks = [
  "",
  "https://example.com/browser",
  "fleet://join?code=abc123",
  "fleet://browser/extra",
  "fleet://browser/",
  "fleet://user:pass@browser",
  "fleet://browser:8080",
  "fleet://browser#frag",
  `fleet://browser?commodoreId=${COMMODORE_ID}&token=secret`,
  `fleet://browser?commodoreId=${COMMODORE_ID}&origin=https://evil.example`,
  `fleet://browser?commodoreId=${COMMODORE_ID}&commodoreId=${COMMODORE_ID}`,
  "fleet://browser?commodoreId=not-a-uuid",
  `fleet://browser?objectiveId=${OBJECTIVE_ID}\n`,
  `fleet://browser?commodoreId=${"a".repeat(600)}`,
];
for (const link of rejectedLinks) {
  assertEqual(parseFleetBrowserDeepLink(link), null, `expected rejection for: ${JSON.stringify(link)}`);
}

// 3. Target type guard enforces strict UUID fields and rejects unknown keys.
assertEqual(isFleetBrowserOpenTarget({}), true, "empty target");
assertEqual(isFleetBrowserOpenTarget({ commodoreId: COMMODORE_ID }), true, "commodore target");
assertEqual(isFleetBrowserOpenTarget({ commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID }), true, "full target");
assertEqual(isFleetBrowserOpenTarget(null), false, "null target");
assertEqual(isFleetBrowserOpenTarget([]), false, "array target");
assertEqual(isFleetBrowserOpenTarget({ commodoreId: "bad" }), false, "invalid uuid target");
assertEqual(
  isFleetBrowserOpenTarget({ commodoreId: COMMODORE_ID, origin: "http://127.0.0.1:4123" }),
  false,
  "unknown key target",
);

assertEqual(DESKTOP_BROWSER_OPEN_PATH, "/api/v1/browser/open-desktop", "open path");
assertEqual(DESKTOP_BROWSER_OPEN_EVENT, "desktop:browser:open-handoff", "open event");
console.log("browser-open-handoff.test.ts passed");
