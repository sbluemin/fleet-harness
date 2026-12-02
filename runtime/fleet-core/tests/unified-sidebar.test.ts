import { describe, expect, it } from "vitest";
import { createSidebarMotionJournal } from "../features/workspace/host/sidebar-motion.js";

import { COMMODORE_ALIAS_MAX_LENGTH } from "@fleet-console/protocol/features/commodore/shared/alias";
import { sanitizeConsoleSettingsData } from "../features/settings/host/settings-domain.js";
import {
  UNIFIED_CREATE_ALIAS_MAX,
  UNIFIED_SIDEBAR_HOME,
  applyUnifiedSidebarCommand,
  isConsoleSectionState,
  isUnifiedSidebarLayout,
  parseConsoleSectionCommand,
  projectUnifiedSidebar,
  reconcileUnifiedSidebar,
  seedUnifiedSidebar,
  withoutUnifiedConsole,
  type UnifiedMachineSnapshot,
} from "@fleet-console/protocol/desktop/console-section";
import { unifiedEntryForRow } from "../../fleet-screen/features/workspace/client/sidebar/unified-sidebar-sections.js";

const ids = () => {
  let n = 0;
  return () => `section-${n += 1}`;
};

describe("unified sidebar contract", () => {
  it("replays short turns between reads and releases stream subscribers", () => {
    const journal = createSidebarMotionJournal();
    let wakes = 0;
    const unsubscribe = journal.subscribe(() => { wakes++; });
    journal.append({ kind: "commodore", id: "owner", live: true, state: "running", activity: "think" });
    journal.append({ kind: "commodore", id: "owner", live: false, state: "idle", activity: null });
    journal.append({ kind: "commodore", id: "owner", live: false, state: "idle", activity: null });
    const replay = journal.read(0);
    expect(replay.motions.map((motion) => [motion.revision, motion.live, motion.state])).toEqual([[1, true, "running"], [2, false, "idle"]]);
    expect(journal.read(replay.next).motions).toEqual([]);
    expect(wakes).toBe(2);
    unsubscribe();
    journal.append({ kind: "commodore", id: "owner", live: true, state: "running", activity: "read" });
    expect(wakes).toBe(2);
    expect(journal.read(999).reset).toBe(true);
  });
  it("seeds by section name without rewriting a machine's own section ids", () => {
    const layout = seedUnifiedSidebar({
      sections: [
        { id: "home-fleet", name: "플릿", collapsed: false },
        { id: "home-meta", name: "메타", collapsed: true },
      ],
      membership: { "commodore-home": "home-fleet" },
      order: ["commodore-home", "commodore-loose"],
      unsectionedCollapsed: false,
    }, [{
      consoleId: "machine-mac",
      sections: [{ id: "remote-fleet", name: "플릿", collapsed: true }, { id: "remote-win", name: "윈도우" }],
      commodores: [
        { id: "commodore-remote", section: "remote-fleet" },
        { id: "commodore-window", section: "remote-win" },
        { id: "commodore-none" },
      ],
    }], ids());

    expect(layout.seeded).toBe(true);
    expect(layout.sections.map((section) => [section.name, section.collapsed])).toEqual([
      ["플릿", false],
      ["메타", true],
      ["윈도우", false],
    ]);
    expect(layout.sections.map((section) => section.id)).not.toEqual(expect.arrayContaining(["home-fleet", "remote-fleet", "remote-win"]));
    const fleet = layout.sections[0]!.id;
    const win = layout.sections[2]!.id;
    expect(layout.membership).toEqual([
      { consoleId: UNIFIED_SIDEBAR_HOME, commodoreId: "commodore-home", sectionId: fleet },
      { consoleId: "machine-mac", commodoreId: "commodore-remote", sectionId: fleet },
      { consoleId: "machine-mac", commodoreId: "commodore-window", sectionId: win },
    ]);
    expect(layout.order.map((row) => row.commodoreId)).toEqual(["commodore-home", "commodore-loose", "commodore-remote", "commodore-window", "commodore-none"]);
    expect(layout.order.find((row) => row.commodoreId === "commodore-loose")?.consoleId).toBe(UNIFIED_SIDEBAR_HOME);
  });

  it("keeps a disconnected machine and drops only a forgotten one", () => {
    const seeded = seedUnifiedSidebar({
      sections: [{ id: "home-fleet", name: "플릿", collapsed: false }],
      membership: {},
      order: ["commodore-home"],
      unsectionedCollapsed: false,
    }, [{ consoleId: "machine-mac", sections: [], commodores: [{ id: "commodore-remote" }] }], ids());
    expect(seeded.order).toHaveLength(2);
    expect(withoutUnifiedConsole(seeded, UNIFIED_SIDEBAR_HOME)).toEqual(seeded);
    const forgotten = withoutUnifiedConsole(seeded, "machine-mac");
    expect(forgotten.order.map((row) => row.commodoreId)).toEqual(["commodore-home"]);
    expect(forgotten.membership).toEqual([]);
    expect(forgotten.sections.map((section) => section.name)).toEqual(["플릿"]);
  });

  it("accepts additive commands and still rejects a mixed command", () => {
    expect(parseConsoleSectionCommand(JSON.stringify({ request: "state" }))).toEqual({ request: "state" });
    expect(parseConsoleSectionCommand(JSON.stringify({
      unified: { op: "move", row: { consoleId: "machine-mac", commodoreId: "commodore-remote" }, sectionId: null },
    }))).toEqual({ unified: { op: "move", row: { consoleId: "machine-mac", commodoreId: "commodore-remote" }, sectionId: null } });
    expect(parseConsoleSectionCommand(JSON.stringify({
      createCommodore: { consoleId: UNIFIED_SIDEBAR_HOME, alias: "새 사령관", request: "req-1" },
    }))).toEqual({ createCommodore: { consoleId: UNIFIED_SIDEBAR_HOME, alias: "새 사령관", request: "req-1" } });
    expect(parseConsoleSectionCommand(JSON.stringify({
      createCommodore: { consoleId: UNIFIED_SIDEBAR_HOME, alias: "새 사령관", request: "req-2", look: { base: 4, tone: "amber" } },
    }))).toEqual({ createCommodore: { consoleId: UNIFIED_SIDEBAR_HOME, alias: "새 사령관", request: "req-2", look: { base: 4, tone: "amber" } } });
    expect(parseConsoleSectionCommand(JSON.stringify({ createCommodore: { consoleId: "machine-mac", alias: "x".repeat(41), request: "req-1" } }))).toBeNull();
    expect(parseConsoleSectionCommand(JSON.stringify({ createCommodore: { consoleId: "machine-mac", alias: "Nuri", request: "req-1", look: { base: -1, tone: null } } }))).toBeNull();
    expect(parseConsoleSectionCommand(JSON.stringify({ unified: { op: "state" }, request: "state" }))).toBeNull();
    const sidebar = { console: "machine-mac", nonce: "read-1", operation: "runtime" };
    expect(parseConsoleSectionCommand(JSON.stringify({ sidebar }))).toEqual({ sidebar });
    expect(parseConsoleSectionCommand(JSON.stringify({ sidebar, request: "state" }))).toBeNull();
    expect(parseConsoleSectionCommand(JSON.stringify({ sidebar: { ...sidebar, operation: "join" } }))).toBeNull();
    expect(UNIFIED_CREATE_ALIAS_MAX).toBe(COMMODORE_ALIAS_MAX_LENGTH);
  });

  it("stores unified placement beside, not inside, commodoreSidebar", () => {
    const unifiedSidebar = {
      v: 1 as const,
      seeded: true,
      sections: [{ id: "section-1", name: "플릿", collapsed: false }],
      membership: [{ consoleId: "machine-mac", commodoreId: "commodore-remote", sectionId: "section-1" }],
      order: [{ consoleId: "machine-mac", commodoreId: "commodore-remote" }],
      unsectionedCollapsed: false,
    };
    const commodoreSidebar = { sections: [{ id: "11111111-1111-4111-8111-111111111111", name: "로컬", collapsed: false }], membership: {}, unsectionedCollapsed: false };
    expect(isUnifiedSidebarLayout(unifiedSidebar)).toBe(true);
    const saved = sanitizeConsoleSettingsData({ version: 1, commodoreSidebar, unifiedSidebar });
    expect(saved.unifiedSidebar).toEqual(unifiedSidebar);
    expect(saved.commodoreSidebar).toEqual(commodoreSidebar);
    const dropped = sanitizeConsoleSettingsData({ version: 1, commodoreSidebar, unifiedSidebar: { v: 1, seeded: false } });
    expect(dropped.unifiedSidebar).toBeUndefined();
    expect(dropped.commodoreSidebar).toEqual(commodoreSidebar);
  });

  it("keeps an unavailable machine's rows and admits a newly seen commodore by section name", () => {
    const layout = seedUnifiedSidebar({
      sections: [{ id: "home-fleet", name: "플릿", collapsed: false }],
      membership: { "commodore-home": "home-fleet" },
      order: ["commodore-home"],
      unsectionedCollapsed: false,
    }, [], ids());
    const home: UnifiedMachineSnapshot = {
      consoleId: UNIFIED_SIDEBAR_HOME, label: "Home", address: "127.0.0.1:1", home: true, kind: "local", status: "ready",
      roster: { status: "ok", more: 0, sections: [{ id: "home-fleet", name: "플릿" }], commodores: [{ id: "commodore-home", name: "Home", section: "home-fleet" }] },
    };
    const offline: UnifiedMachineSnapshot = {
      consoleId: "machine-mac", label: "Mac", address: "mac:1", home: false, kind: "remote", status: "unreachable",
      roster: { status: "unavailable", more: 0, sections: [], commodores: [{ id: "commodore-kept", name: "Kept" }] },
    };
    const placed = applyUnifiedSidebarCommand(layout, { op: "move", row: { consoleId: "machine-mac", commodoreId: "commodore-kept" }, sectionId: layout.sections[0]!.id }, ids());
    expect(placed?.order.map((row) => row.commodoreId)).toEqual(["commodore-home", "commodore-kept"]);
    const kept = reconcileUnifiedSidebar(placed!, [home, offline], ids());
    expect(kept.order.map((row) => row.commodoreId)).toEqual(["commodore-home", "commodore-kept"]);
    const truncated: UnifiedMachineSnapshot = {
      ...offline, status: "ready",
      roster: { status: "ok", more: 1, sections: [], commodores: [{ id: "commodore-partial", name: "Partial" }] },
    };
    const held = reconcileUnifiedSidebar(kept, [home, truncated], ids());
    expect(held.order.map((row) => row.commodoreId)).toEqual(["commodore-home", "commodore-kept", "commodore-partial"]);
    expect(held.membership.find((row) => row.commodoreId === "commodore-kept")?.sectionId).toBe(layout.sections[0]!.id);
    expect(held.membership.find((row) => row.commodoreId === "commodore-partial")).toBeUndefined();
    const back: UnifiedMachineSnapshot = {
      ...offline, status: "ready",
      roster: { status: "ok", more: 0, sections: [{ id: "remote-fleet", name: "플릿" }, { id: "remote-new", name: "새 칸" }], commodores: [{ id: "commodore-kept", name: "Kept", section: "remote-fleet" }, { id: "commodore-new", name: "New", section: "remote-new" }, { id: "commodore-loose", name: "Loose" }] },
    };
    let extra = 100;
    const next = reconcileUnifiedSidebar(held, [home, back], () => `section-${extra++}`);
    expect(next.order.map((row) => row.commodoreId)).toEqual(["commodore-home", "commodore-kept", "commodore-new", "commodore-loose"]);
    const fleet = next.sections.find((section) => section.name === "플릿")!.id;
    const added = next.sections.find((section) => section.name === "새 칸")!.id;
    expect(next.membership.find((row) => row.commodoreId === "commodore-new")?.sectionId).toBe(added);
    expect(next.membership.find((row) => row.commodoreId === "commodore-kept")?.sectionId).toBe(fleet);
    expect(next.membership.find((row) => row.commodoreId === "commodore-loose")).toBeUndefined();
  });

  it("ties two machines that share a name and address to different window entry ids", () => {
    const layout = {
      v: 1 as const, seeded: true, sections: [] as { id: string; name: string; collapsed: boolean }[], membership: [],
      order: [{ consoleId: "machine-a", commodoreId: "commodore-a" }, { consoleId: "machine-b", commodoreId: "commodore-b" }],
      unsectionedCollapsed: false,
    };
    const machine = (consoleId: string, entryId: string, commodoreId: string): UnifiedMachineSnapshot => ({
      consoleId, label: "Same", address: "host:1", home: false, kind: "remote", status: "ready", entryId,
      roster: { status: "ok", more: 0, sections: [], commodores: [{ id: commodoreId, name: "Nuri" }] },
    });
    const state = projectUnifiedSidebar(layout, [machine("machine-a", "entry-a", "commodore-a"), machine("machine-b", "entry-b", "commodore-b")]);
    expect(state.rows.map((row) => row.entryId)).toEqual(["entry-a", "entry-b"]);
    expect(JSON.stringify(state.layout)).not.toContain("entry-");
    const entries = [
      { id: "entry-a", label: "Same", address: "host:1", home: false },
      { id: "entry-b", label: "Same", address: "host:1", home: false },
    ] as const;
    expect(unifiedEntryForRow(entries, state.rows[0]!)?.id).toBe("entry-a");
    expect(unifiedEntryForRow(entries, state.rows[1]!)?.id).toBe("entry-b");
  });
});

describe("console section state", () => {
  /** A start refused because Desktop could not judge the slot keeps the failure every page knows and adds a flag. */
  it("carries an undecided start refusal as an additive flag on the known failure", () => {
    const state = (managed: Record<string, unknown>) => ({
      v: 1, expanded: true,
      entries: [{ id: "managed:wsl:one", kind: "local", label: "Ubuntu", address: "wsl", version: null, active: false, home: false, status: null, path: "wsl", lifecycle: "stopped", managed }],
    });
    expect(isConsoleSectionState(state({ failure: "other-owner", unverified: true }))).toBe(true);
    expect(isConsoleSectionState(state({ failure: "other-owner" }))).toBe(true);
    expect(isConsoleSectionState(state({ failure: "other-owner", unverified: false }))).toBe(false);
    // A new failure value would make a page from before it drop the whole section, so none travels.
    expect(isConsoleSectionState(state({ failure: "unverified" }))).toBe(false);
  });
});
