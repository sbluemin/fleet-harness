import {
  projectUnifiedSidebar,
  type UnifiedMachineSnapshot,
} from "@fleet-console/protocol/desktop/console-section";
import { describe, expect, it } from "vitest";

import { unifiedEntryForRow } from "../client/sidebar/unified-sidebar-sections.js";

describe("unified sidebar entry lookup", () => {
  it("ties two machines that share a name and address to different window entry ids", () => {
    const layout = {
      v: 1 as const,
      seeded: true,
      sections: [] as { id: string; name: string; collapsed: boolean }[],
      membership: [],
      order: [
        { consoleId: "machine-a", commodoreId: "commodore-a" },
        { consoleId: "machine-b", commodoreId: "commodore-b" },
      ],
      unsectionedCollapsed: false,
    };
    const machine = (consoleId: string, entryId: string, commodoreId: string): UnifiedMachineSnapshot => ({
      consoleId,
      label: "Same",
      address: "host:1",
      home: false,
      kind: "remote",
      status: "ready",
      entryId,
      roster: { status: "ok", more: 0, sections: [], commodores: [{ id: commodoreId, name: "Nuri" }] },
    });
    const state = projectUnifiedSidebar(layout, [
      machine("machine-a", "entry-a", "commodore-a"),
      machine("machine-b", "entry-b", "commodore-b"),
    ]);
    const entries = [
      { id: "entry-a", label: "Same", address: "host:1", home: false },
      { id: "entry-b", label: "Same", address: "host:1", home: false },
    ] as const;
    expect(unifiedEntryForRow(entries, state.rows[0]!)?.id).toBe("entry-a");
    expect(unifiedEntryForRow(entries, state.rows[1]!)?.id).toBe("entry-b");
  });
});
