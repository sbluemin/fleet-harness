import {
  MAX_ACTIVITY_ITEM_TYPES,
  applyWorldActivityMutation,
  isValidWorldActivityId,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { describe, expect, it } from "vitest";

import { BeachVisitTracker, planBeachVisit } from "./beach-visit.js";
import {
  ALL_SNACK_SPECS,
  BEACH_FINDS,
  KNOWN_MUSHROOMS,
  SNACK_RECIPES,
  buildBeachPickupMutation,
  buildRoastMutation,
  buildShareSnackMutation,
  listHeldSnacks,
  resolveRoastSnack,
  resolveSnackFlavor,
} from "./catalog.js";
import { evaluateSnackReaction, resolveMonggleTasteProfile } from "./monggle-tastes.js";
import { evaluateRoastDoneness } from "./roast-game.js";

describe("shell-snack-share contracts", () => {
  it("roasts a new snack with the last ingredient at the 64-item-type cap by consuming before adding", () => {
    const items: Record<string, number> = { "shell:scallop": 1 };
    for (let i = 1; i < MAX_ACTIVITY_ITEM_TYPES; i += 1) {
      items[`misc:filler_${i}`] = 1;
    }
    expect(Object.keys(items)).toHaveLength(MAX_ACTIVITY_ITEM_TYPES);

    const snack = resolveRoastSnack(["shell:scallop"], "perfect");
    const mutation = buildRoastMutation(["shell:scallop"], snack, "perfect");

    // 음수(재료 소비)가 양수(간식 획득)보다 먼저 와야 64종 상한에서 새 간식을 구울 수 있다.
    expect(mutation.itemDeltas?.[0]?.delta).toBeLessThan(0);
    expect(mutation.itemDeltas?.[1]?.delta).toBeGreaterThan(0);

    const outcome = applyWorldActivityMutation(items, {}, {}, mutation);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.items["shell:scallop"]).toBeUndefined();
      expect(outcome.items[snack.id]).toBe(2);
      expect(outcome.records[snack.recipeId]).toBe(1);
    }

    // 재료 소비 없이 새 종류(기본 마시멜로)를 더하면 64종 상한에서 거부된다.
    const freeSnack = resolveRoastSnack([], "toasty");
    const freeOutcome = applyWorldActivityMutation(
      items,
      {},
      {},
      buildRoastMutation([], freeSnack, "toasty"),
    );
    expect(freeOutcome).toEqual({ ok: false, reason: "item_type_cap" });
  });

  it("uses valid prefix:name IDs across beach finds, recipes, mushrooms, and supports unknown mushroom:* slugs", () => {
    for (const find of BEACH_FINDS) {
      expect(isValidWorldActivityId(find.id)).toBe(true);
      expect(isValidWorldActivityId(find.codexId)).toBe(true);
      const res = applyWorldActivityMutation({}, {}, {}, buildBeachPickupMutation(find));
      expect(res.ok).toBe(true);
    }
    for (const recipe of ALL_SNACK_SPECS) {
      expect(isValidWorldActivityId(recipe.id)).toBe(true);
      expect(isValidWorldActivityId(recipe.recipeId)).toBe(true);
    }
    for (const mushroom of KNOWN_MUSHROOMS) {
      expect(isValidWorldActivityId(mushroom.id)).toBe(true);
    }

    // 모르는 버섯 ID도 공통 버섯 간식 / 바다숲 모둠꼬치로 구워진다.
    expect(resolveRoastSnack(["mushroom:unknown_cap"], "toasty").id).toBe("snack:mushroom_skewer");
    expect(resolveRoastSnack(["shell:conch", "mushroom:unknown_cap"], "perfect").id).toBe("snack:surf_and_forest");
    expect(resolveRoastSnack(["mushroom:moonlight"], "perfect").id).toBe("snack:starlight_mushroom");
    expect(resolveRoastSnack([], "perfect").id).toBe("snack:marshmallow");
    expect(resolveRoastSnack(["shell:scallop"], "charred").id).toBe("snack:charred_crunch");

    // 주홍·호박·제비꽃 버섯 구이는 저장 ID에 맛 계열을 보존해 나누기 반응까지 일치한다.
    const scarletSnack = resolveRoastSnack(["mushroom:scarlet"], "perfect");
    expect(scarletSnack.id).toBe("snack:mushroom_skewer:smoky");
    expect(resolveSnackFlavor(scarletSnack, ["mushroom:scarlet"])).toBe("smoky");
    const scarletOutcome = applyWorldActivityMutation(
      { "mushroom:scarlet": 1 },
      {},
      {},
      buildRoastMutation(["mushroom:scarlet"], scarletSnack, "perfect"),
    );
    expect(scarletOutcome.ok).toBe(true);
    if (scarletOutcome.ok) {
      const held = listHeldSnacks(scarletOutcome.items);
      expect(held).toHaveLength(1);
      expect(held[0]?.flavor).toBe("smoky");
      const kongReaction = evaluateSnackReaction({ id: "commodore:k", name: "콩이", baseId: 4 }, held[0]!, "ko");
      expect(kongReaction.tier).toBe("love");
    }

    expect(evaluateRoastDoneness(0.1)).toBe("raw");
    expect(evaluateRoastDoneness(0.65)).toBe("perfect");
    expect(evaluateRoastDoneness(0.95)).toBe("charred");
  });

  it("varies harbor beach spawns across visits and gives distinct reactions across Monggles", () => {
    const v1 = planBeachVisit(1).map((s) => `${s.slot.slotId}:${s.find.id}`);
    const v2 = planBeachVisit(2).map((s) => `${s.slot.slotId}:${s.find.id}`);
    expect(v1).toHaveLength(6);
    expect(v1).not.toEqual(v2);

    const tracker = new BeachVisitTracker(5);
    expect(tracker.updatePlayerDistanceFromHarbor(40)).toBe(false);
    expect(tracker.updatePlayerDistanceFromHarbor(200)).toBe(false);
    expect(tracker.updatePlayerDistanceFromHarbor(40)).toBe(true);
    expect(tracker.getVisitSeed()).toBe(6);

    const sweetSnack = SNACK_RECIPES.find((r) => r.id === "snack:marshmallow")!;
    const roseMonggle = evaluateSnackReaction({ id: "commodore:a", name: "방울이", tone: "rose" }, sweetSnack, "ko");
    const tealMonggle = evaluateSnackReaction({ id: "commodore:b", name: "구름이", tone: "teal" }, sweetSnack, "ko");
    const mossMonggle = evaluateSnackReaction({ id: "commodore:c", name: "토리", tone: "moss" }, sweetSnack, "ko");

    expect(roseMonggle.tier).toBe("love");
    expect(tealMonggle.tier).toBe("like");
    expect(mossMonggle.tier).toBe("curious");
    expect(new Set([roseMonggle.emote, tealMonggle.emote, mossMonggle.emote]).size).toBe(3);

    for (let baseId = 1; baseId <= 18; baseId += 1) {
      const profile = resolveMonggleTasteProfile({ id: `actor:${baseId}`, name: `M${baseId}`, baseId });
      expect(isValidWorldActivityId(profile.tasteRecordId)).toBe(true);
    }

    const shareRes = applyWorldActivityMutation(
      { "snack:marshmallow": 1 },
      {},
      {},
      buildShareSnackMutation("snack:marshmallow", roseMonggle.profile.tasteRecordId),
    );
    expect(shareRes.ok).toBe(true);
  });
});
