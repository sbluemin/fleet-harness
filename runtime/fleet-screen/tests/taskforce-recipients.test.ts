import { describe, expect, it } from "vitest";
import { shouldShowTaskforceRecipients } from "../features/commodore/client/taskforce/taskforce.js";

describe("shouldShowTaskforceRecipients", () => {
  const members = ["tori", "bori", "dori", "kkoti"] as const;

  it("hides the recipient row when a commodore addresses all other members (broadcast)", () => {
    expect(shouldShowTaskforceRecipients("dori", ["tori", "bori", "kkoti"], members)).toBe(false);
    expect(shouldShowTaskforceRecipients("tori", ["bori", "dori", "kkoti"], members)).toBe(false);
    // 2-member room: addressing the sole other member is also a room-wide broadcast.
    expect(shouldShowTaskforceRecipients("tori", ["bori"], ["tori", "bori"])).toBe(false);
  });

  it("shows the recipient row when a commodore targets a subset of other members", () => {
    expect(shouldShowTaskforceRecipients("bori", ["tori", "dori"], members)).toBe(true);
    expect(shouldShowTaskforceRecipients("tori", ["kkoti"], members)).toBe(true);
  });

  it("keeps departed recipients visible when room membership shrinks", () => {
    expect(shouldShowTaskforceRecipients("tori", ["bori", "dori"], ["tori", "bori"])).toBe(true);
  });

  it("hides the recipient row when mentions are empty (to: none)", () => {
    expect(shouldShowTaskforceRecipients("tori", [], members)).toBe(false);
  });

  it("keeps the recipient row visible when the room member list is not loaded yet", () => {
    expect(shouldShowTaskforceRecipients("tori", ["bori", "dori"], undefined)).toBe(true);
    expect(shouldShowTaskforceRecipients("tori", ["bori", "dori"], [])).toBe(true);
  });
});
