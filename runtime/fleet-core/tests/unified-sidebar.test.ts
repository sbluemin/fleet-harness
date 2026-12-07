import { describe, expect, it } from "vitest";

import { COMMODORE_ALIAS_MAX_LENGTH } from "@fleet-console/protocol/features/commodore/shared/alias";
import { sanitizeConsoleSettingsData } from "../features/settings/host/settings-domain.js";
import {
  UNIFIED_CREATE_ALIAS_MAX,
  UNIFIED_SIDEBAR_HOME,
  applyUnifiedSidebarCommand,
  isUnifiedSidebarLayout,
  projectUnifiedSidebar,
  reconcileUnifiedSidebar,
  seedUnifiedSidebar,
  withoutUnifiedConsole,
  type UnifiedMachineSnapshot,
} from "@fleet-console/protocol/desktop/console-section";

const ids = () => {
  let n = 0;
  return () => `section-${n += 1}`;
};

describe("unified sidebar contract", () => {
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

  it("matches the commodore alias length cap", () => {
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
  });
});
