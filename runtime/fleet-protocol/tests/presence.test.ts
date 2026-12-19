import {
  PRESENCE_DEVICE_NAME_MAX_LENGTH,
  PRESENCE_EVENTS,
  PRESENCE_NEGOTIATION_HEADER,
  PRESENCE_PROTOCOL_VERSION,
  PRESENCE_RATE_LIMITS,
  PRESENCE_TIMINGS,
  canEmitPresencePointer,
  createCursorHiddenClientPayload,
  formatPresenceAnchor,
  formatPresenceNegotiationHeader,
  formatPresenceTarget,
  isAllowedPresenceTargetAnchor,
  isSamePresenceTarget,
  parsePresenceActivityClientPayload,
  parsePresenceActivityServerPayload,
  parsePresenceAnchor,
  parsePresenceAudiencePayload,
  parsePresenceClickClientPayload,
  parsePresenceClickServerPayload,
  parsePresenceCursorClientPayload,
  parsePresenceCursorServerPayload,
  parsePresenceDevicesPayload,
  parsePresenceNegotiationHeader,
  parsePresenceTarget,
  sanitizePresenceDeviceName,
  supportsDetailedPresence,
} from "../foundation/presence/contract.js";
import {
  createPresenceCursorCoalescer,
  createPresenceDeviceListTracker,
  createPresenceRateLimiter,
  createPresenceSeqTracker,
} from "../foundation/presence/state.js";
import mobileVectors from "../foundation/presence/vectors/mobile-presence.json" with { type: "json" };

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(`Assertion failed (${label}): expected ${b}, got ${a}`);
  }
}

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

test("mobile-presence.json 12 vectors match exact apply/ignore/reject counts across socket reconnect", () => {
  const tracker = createPresenceDeviceListTracker();
  let currentSocket = -1;
  const counts = { apply: 0, ignore: 0, reject: 0 };
  const appliedRevsSocket1: number[] = [];
  const appliedRevsSocket2: number[] = [];

  assertEqual(mobileVectors.length, 12, "vector count");

  for (const vector of mobileVectors) {
    if (vector.socket !== currentSocket) {
      tracker.reset();
      currentSocket = vector.socket;
      assertEqual(tracker.supported, false, "reset clears legacy gate before first valid list");
      assertEqual(tracker.current, null, "reset clears cached device list");
    }

    const before = tracker.current;
    const result = tracker.applyFrame(vector.frame);
    assertEqual(result.status, vector.expect, `vector ${vector.case}`);
    counts[result.status] += 1;

    if (result.status === "apply") {
      assertEqual(tracker.supported, true, `supported after ${vector.case}`);
      if (vector.socket === 1) appliedRevsSocket1.push(result.data.rev);
      if (vector.socket === 2) appliedRevsSocket2.push(result.data.rev);
    } else {
      assertEqual(tracker.current, before, `last valid list preserved after ${vector.case}`);
    }
  }

  assertEqual(counts, { apply: 7, ignore: 3, reject: 2 }, "outcome counts");
  assertEqual(appliedRevsSocket1, [1, 2, 3, 4, 5], "socket 1 rev sequence");
  assertEqual(appliedRevsSocket2, [1, 2], "socket 2 rev sequence");
});

test("legacy server compatibility and negotiation header parsing", () => {
  assertEqual(PRESENCE_NEGOTIATION_HEADER, "X-Fleet-Presence", "header name");
  assertEqual(formatPresenceNegotiationHeader("ios"), "1/ios", "format ios");
  assertEqual(formatPresenceNegotiationHeader("desktop"), "1/desktop", "format desktop");

  assertEqual(parsePresenceNegotiationHeader(undefined), { status: "absent" }, "absent header");
  assertEqual(parsePresenceNegotiationHeader(""), { status: "absent" }, "empty header");
  assertEqual(parsePresenceNegotiationHeader(["1/browser"]), { status: "supported", version: 1, kind: "browser" }, "array single");
  assertEqual(parsePresenceNegotiationHeader(["1/browser", "1/ios"]), { status: "invalid" }, "duplicate header");
  assertEqual(parsePresenceNegotiationHeader("2/android"), { status: "unsupported-version", version: 2, kind: "android" }, "v2 header");
  assertEqual(parsePresenceNegotiationHeader("1/browser;key=abcd1234efgh5678"), { status: "supported", version: 1, kind: "browser", profileKey: "abcd1234efgh5678" }, "browser profileKey");
  assertEqual(formatPresenceNegotiationHeader("browser", "abcd1234efgh5678"), "1/browser;key=abcd1234efgh5678", "format browser profileKey");
  assertEqual(parsePresenceNegotiationHeader("1/browser;key=short"), { status: "invalid" }, "short profileKey rejected");
  assertEqual(parsePresenceNegotiationHeader("1/ios;key=abcd1234efgh5678"), { status: "invalid" }, "ios profileKey rejected");
  assertEqual(parsePresenceNegotiationHeader("1/desktop;key=abcd1234efgh5678"), { status: "invalid" }, "desktop profileKey rejected");
  assertEqual(parsePresenceNegotiationHeader("1/tablet"), { status: "invalid" }, "unknown kind");
  assertEqual(parsePresenceNegotiationHeader("0/browser"), { status: "invalid" }, "zero version");

  // Detailed presence is excluded for mobile and monitoring connections.
  assertEqual(supportsDetailedPresence("desktop", "full"), true, "desktop full");
  assertEqual(supportsDetailedPresence("browser", "full"), true, "browser full");
  assertEqual(supportsDetailedPresence("desktop", null), true, "local desktop");
  assertEqual(supportsDetailedPresence("browser", "monitoring"), false, "browser monitoring");
  assertEqual(supportsDetailedPresence("ios", "full"), false, "ios full stays devices-only");
  assertEqual(supportsDetailedPresence("android", "full"), false, "android full stays devices-only");
});

test("cross-surface target IDs and internal anchors stay unified and permission-checkable", () => {
  // Same objective opened from flow/commodore/commander matches by target ID, not surface.
  const objTarget = formatPresenceTarget({ kind: "objective", objectiveId: "obj-42" });
  assertEqual(objTarget, "objective:obj-42", "objective target");
  assertEqual(parsePresenceTarget(objTarget!), { kind: "objective", objectiveId: "obj-42" }, "parse objective");
  assertEqual(isSamePresenceTarget(objTarget, "objective:obj-42"), true, "same objective");

  // Conversations shared between main console and Desktop companion.
  const convTarget = formatPresenceTarget({ kind: "conversation", scope: "commander", conversationId: "c1" });
  assertEqual(convTarget, "conv:commander:c1", "commander conversation");
  assertEqual(parsePresenceTarget(convTarget!), { kind: "conversation", scope: "commander", conversationId: "c1" }, "parse conv");

  const groupTarget = formatPresenceTarget({ kind: "conversation", scope: "group", conversationId: "g9" });
  assertEqual(groupTarget, "conv:group:g9", "group conversation");
  assertEqual(isSamePresenceTarget(convTarget, groupTarget), false, "different conversation scope");

  // Browser tab includes pageEpoch so stale JPEG frames cannot match.
  const tab1 = formatPresenceTarget({ kind: "browser-tab", tabId: "tab-7", pageEpoch: 1 });
  const tab2 = formatPresenceTarget({ kind: "browser-tab", tabId: "tab-7", pageEpoch: 2 });
  assertEqual(tab1, "tab:tab-7:1", "tab epoch 1");
  assertEqual(isSamePresenceTarget(tab1, tab2), false, "epoch change invalidates match");
  assertEqual(parsePresenceTarget("tab:tab-7:01"), null, "leading zero epoch rejected");

  // Review queue and world mailbox are activity-only.
  const reviewTarget = formatPresenceTarget({ kind: "review-queue", scopeId: "main" });
  assertEqual(reviewTarget, "review:main", "review queue");
  assertEqual(isAllowedPresenceTargetAnchor(reviewTarget!, "card:c1"), false, "review queue forbids card");
  assertEqual(isAllowedPresenceTargetAnchor("mailbox:m1", "section:body"), false, "mailbox is activity-only");
  assertEqual(canEmitPresencePointer(new Set([reviewTarget!]), reviewTarget), false, "pointer blocked on review queue");

  // Single allowed (target, anchor) check enforces cross-surface semantics.
  assertEqual(isAllowedPresenceTargetAnchor(objTarget!, "section:body"), true, "objective + section");
  assertEqual(isAllowedPresenceTargetAnchor(objTarget!, "card:c8"), false, "objective forbids card");
  assertEqual(isAllowedPresenceTargetAnchor("board:b1", "card:c8"), true, "board + card");
  assertEqual(isAllowedPresenceTargetAnchor(convTarget!, "entry:m12"), true, "conversation + entry");
  assertEqual(isAllowedPresenceTargetAnchor(tab1!, "viewport"), true, "browser-tab + viewport");
  assertEqual(isAllowedPresenceTargetAnchor("world:r1", "signpost:s3"), true, "world-room + signpost");
  assertEqual(isAllowedPresenceTargetAnchor("world:r1", "viewport"), false, "world-room forbids viewport");

  // Anchors distinguish card, section, entry, signpost, and viewport.
  assertEqual(parsePresenceAnchor(formatPresenceAnchor({ kind: "card", cardId: "c8" })!), { kind: "card", cardId: "c8" }, "card anchor");
  assertEqual(parsePresenceAnchor(formatPresenceAnchor({ kind: "section", sectionId: "body" })!), { kind: "section", sectionId: "body" }, "section anchor");
  assertEqual(parsePresenceAnchor(formatPresenceAnchor({ kind: "entry", entryId: "m12" })!), { kind: "entry", entryId: "m12" }, "entry anchor");
  assertEqual(parsePresenceAnchor(formatPresenceAnchor({ kind: "signpost", signpostId: "s3" })!), { kind: "signpost", signpostId: "s3" }, "signpost anchor");
  assertEqual(parsePresenceAnchor(formatPresenceAnchor({ kind: "viewport" })!), { kind: "viewport" }, "viewport anchor");
});

test("direction-specific allowlists reject forbidden fields, out-of-range coords, and sender deviceId", () => {
  const base = { v: 1, seq: 1, surface: "flow", target: "board:b1" };
  const activity = { ...base, mode: "editing" };
  const sample = { ...base, anchor: "card:c8", point: { u: 0.42, v: 0.68 } };
  const audience = { v: 1, surface: "flow", target: base.target, enabled: true };
  const deviceId = "w1";

  assertEqual(parsePresenceActivityClientPayload({ ...activity, deviceId }).status, "reject", "forged sender");
  assertEqual(parsePresenceActivityClientPayload({ ...activity, text: "draft" }).status, "reject", "draft text");
  assertEqual(parsePresenceActivityClientPayload({ ...activity, target: "draft" }).status, "reject", "unknown target");
  assertEqual(parsePresenceActivityClientPayload({ ...base, mode: "idle" }).status, "reject", "idle must clear target");
  assertEqual(parsePresenceActivityClientPayload({ ...base, mode: "idle", target: null }).status, "apply", "clear");
  assertEqual(parsePresenceActivityServerPayload({ ...activity, deviceId }).status, "apply", "activity");

  for (const u of [1.01, Number.NaN]) {
    const cursor = { ...sample, visible: true, point: { u, v: 0.5 } };
    assertEqual(parsePresenceCursorClientPayload(cursor).status, "reject", "out-of-bounds point");
  }
  assertEqual(parsePresenceCursorClientPayload({ ...sample, visible: false }).status, "reject", "hidden point");
  const hidden = createCursorHiddenClientPayload(5, "flow", base.target);
  assertEqual(parsePresenceCursorClientPayload(hidden).status, "apply", "clear");
  assertEqual(parsePresenceCursorServerPayload({ ...hidden, deviceId }).status, "apply", "server clear");
  assertEqual(parsePresenceClickClientPayload({ ...sample, button: 0 }).status, "reject", "button");
  assertEqual(parsePresenceClickClientPayload({ ...sample, anchor: "entry:m1" }).status, "reject", "wrong anchor");
  assertEqual(parsePresenceClickServerPayload({ ...sample, deviceId }).status, "apply", "click");
  assertEqual(parsePresenceAudiencePayload(audience).status, "apply", "audience");
  assertEqual(parsePresenceAudiencePayload({ ...audience, v: 2 }).status, "ignore", "future audience version");
  assertEqual(parsePresenceDevicesPayload({
    v: 1, rev: 1, selfId: "missing",
    devices: [{ id: "m1", name: "Phone", kind: "ios", state: "online" }],
  }).status, "reject", "missing selfId");
});

test("rate limiter enforces 12/s cursor, 4/s click, 2/s activity and coalescer replaces pending moves with hide", () => {
  assertEqual(PRESENCE_RATE_LIMITS.cursor.maxPerSecond, 12, "cursor cap");
  assertEqual(PRESENCE_RATE_LIMITS.click.maxPerSecond, 4, "click cap");
  assertEqual(PRESENCE_RATE_LIMITS.activity.maxPerSecond, 2, "activity cap");
  assertEqual(PRESENCE_TIMINGS.disconnectGraceMs, 30_000, "disconnect grace");
  assertEqual(PRESENCE_TIMINGS.editingIdleResetMs, 5_000, "editing reset");

  const limiter = createPresenceRateLimiter();
  let cursorAllowed = 0;
  let clickAllowed = 0;
  let activityAllowed = 0;

  for (let i = 0; i < 40; i += 1) {
    const t = 1_000 + i * 20; // 0..780ms within one 1s window
    if (limiter.tryConsume("cursor", t)) cursorAllowed += 1;
    if (limiter.tryConsume("click", t)) clickAllowed += 1;
    if (limiter.tryConsume("activity", t)) activityAllowed += 1;
  }

  assertEqual(cursorAllowed, 12, "cursor limited to 12/s");
  assertEqual(clickAllowed, 4, "click limited to 4/s");
  assertEqual(activityAllowed, 2, "activity limited to 2/s");

  // Next second window frees quota cleanly.
  assertEqual(limiter.tryConsume("activity", 2_001), true, "activity refills after 1s");

  // Coalescer keeps only latest sample, and visible:false replaces pending move.
  const coalescer = createPresenceCursorCoalescer();
  coalescer.push({ v: 1, seq: 1, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.1, v: 0.1 }, visible: true });
  coalescer.push({ v: 1, seq: 2, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.9, v: 0.9 }, visible: true });
  coalescer.push(createCursorHiddenClientPayload(3, "flow", "board:b1"));
  const flushed = coalescer.flush();
  assert(flushed !== null && flushed.visible === false && flushed.seq === 3, "hide replaces pending move");
  assertEqual(coalescer.hasPending, false, "flush empties coalescer");
});

test("seq tracker enforces monotonic order and sanitizePresenceDeviceName caps length", () => {
  const seq = createPresenceSeqTracker();
  assertEqual(seq.accept(1), "apply", "first seq");
  assertEqual(seq.accept(1), "stale", "duplicate seq");
  assertEqual(seq.accept(3), "apply", "gap allowed forward");
  assertEqual(seq.accept(2), "stale", "out-of-order seq dropped");
  assertEqual(seq.accept(0), "invalid", "zero seq invalid");
  assertEqual(seq.next(), 4, "server next continues monotonically");

  const sanitized = sanitizePresenceDeviceName(`  My\u0007\n   ${"Device".repeat(20)}  `, "browser");
  assert(sanitized.length > 0 && sanitized.length <= PRESENCE_DEVICE_NAME_MAX_LENGTH, "sanitized name capped");
  assertEqual(sanitizePresenceDeviceName("   \u0000  ", "browser", 2), "Browser 2", "fallback name with index");
  assertEqual(PRESENCE_PROTOCOL_VERSION, 1, "protocol version");
  assertEqual(PRESENCE_EVENTS.devices, "presence:devices", "devices event name");
});

console.log(`All ${passed} presence protocol tests passed.`);
