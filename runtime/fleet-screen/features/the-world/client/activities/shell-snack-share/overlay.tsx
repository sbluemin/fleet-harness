/**
 * 7 모닥불 간식 굽기 · 16 간식 나누기 · 5 해변 도감 공용 오버레이.
 *
 * 저장 불변식:
 * - 모든 굽기·먹기·나누기는 `ctx.storage.mutate(...)`가 `{ applied: true }`를 돌려준 뒤에만
 *   성공 화면·3D 반응·효과음을 실행한다.
 * - 실패 시 자동 재전송하지 않고 사유만 안내한다.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PlayCard, PlayRow } from "../../surfaces/acts/play-card.js";
import { KitButton, KitSeg } from "../../surfaces/kit/world-kit.js";
import { WorldIcon } from "../../surfaces/world-icons.js";
import type { ActivityLocalizedText, WorldActivityOverlayProps } from "../activity-contract.js";
import {
  BEACH_FINDS,
  FLAVOR_SPECS,
  SNACK_BY_ID,
  SNACK_RECIPES,
  buildEatSnackMutation,
  buildRoastMutation,
  buildShareSnackMutation,
  formatMutationRejection,
  listHeldRoastIngredients,
  listHeldSnacks,
  pickActivityText,
  resolveRoastIngredient,
  resolveRoastSnack,
  resolveSnackFlavor,
  type FlavorTag,
  type RoastDoneness,
  type SnackSpec,
} from "./catalog.js";
import {
  evaluateSnackReaction,
  resolveMonggleTasteProfile,
  type SnackReactionResult,
} from "./monggle-tastes.js";
import {
  DONENESS_META,
  ROAST_CYCLE_DURATION_MS,
  ROAST_ZONE_BOUNDS,
  evaluateRoastDoneness,
} from "./roast-game.js";
import type { RoastFxCommandPayload, RoastViewCommandPayload, ShareReactionCommandPayload } from "./stage.js";

export interface ShellSnackOverlayPayload {
  readonly mode?: "roast" | "share" | "codex" | undefined;
  readonly targetActorId?: string | undefined;
}

type OverlayTab = "roast" | "share" | "codex";

interface RoastOutcomeState {
  readonly snack: SnackSpec;
  readonly doneness: Exclude<RoastDoneness, "raw">;
  readonly flavor: FlavorTag;
  readonly yieldCount: number;
  readonly newlyDiscovered: boolean;
  readonly ateOne: boolean;
}

interface ShareOutcomeState {
  readonly monggleName: string;
  readonly snackName: string;
  readonly reaction: SnackReactionResult;
}

function parsePayload(raw: unknown): ShellSnackOverlayPayload {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const mode = obj.mode === "roast" || obj.mode === "share" || obj.mode === "codex" ? obj.mode : undefined;
  const targetActorId = typeof obj.targetActorId === "string" ? obj.targetActorId : undefined;
  return { mode, targetActorId };
}

export function ShellSnackOverlay({ session, ctx, onClose }: WorldActivityOverlayProps) {
  const initial = useMemo(() => parsePayload(session.payload), [session.payload]);
  const isEn = Boolean(ctx.locale?.toLowerCase().startsWith("en"));

  const [tab, setTab] = useState<OverlayTab>(initial.mode ?? "roast");
  const [selectedIngredients, setSelectedIngredients] = useState<string[]>([]);
  const [roasting, setRoasting] = useState(false);
  const [gauge01, setGauge01] = useState(0);
  const [rawNotice, setRawNotice] = useState(false);
  const [roastOutcome, setRoastOutcome] = useState<RoastOutcomeState | null>(null);
  const [shareOutcome, setShareOutcome] = useState<ShareOutcomeState | null>(null);
  const [selectedMonggleId, setSelectedMonggleId] = useState<string | null>(initial.targetActorId ?? null);
  const [mutating, setMutating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const gaugeRef = useRef(0);
  const roastStartRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const seatedAtCampfire = ctx.activeSeat?.kind === "campfire";
  const wasSeatedAtCampfireRef = useRef(seatedAtCampfire);

  // 세션 payload가 바뀌면 탭과 대상 몽글을 동기화한다.
  useEffect(() => {
    if (initial.mode) setTab(initial.mode);
    if (initial.targetActorId) setSelectedMonggleId(initial.targetActorId);
  }, [initial.mode, initial.targetActorId]);

  // 모닥불에서 일어나면 진행 중이던 굽기를 재료 손실 없이 중단하고 굽기 창을 닫는다.
  useEffect(() => {
    if (seatedAtCampfire) {
      wasSeatedAtCampfireRef.current = true;
      return;
    }
    if (wasSeatedAtCampfireRef.current && tab === "roast") {
      wasSeatedAtCampfireRef.current = false;
      setRoasting(false);
      onClose();
    }
  }, [onClose, seatedAtCampfire, tab]);

  const heldIngredients = useMemo(
    () => listHeldRoastIngredients(ctx.storage.items),
    [ctx.storage.items],
  );

  const heldSnacks = useMemo(
    () => listHeldSnacks(ctx.storage.items),
    [ctx.storage.items],
  );

  // 쉬는 몽글을 플레이어와 가까운 순서대로 정렬 (일하는 몽글은 틀에서 이미 제외됨).
  const sortedRestingMonggles = useMemo(() => {
    const withDist = ctx.restingMonggles.map((m) => ({
      ...m,
      dist: Math.hypot(m.x - ctx.playerX, m.z - ctx.playerZ),
    }));
    withDist.sort((a, b) => a.dist - b.dist);
    return withDist;
  }, [ctx.playerX, ctx.playerZ, ctx.restingMonggles]);

  // 선택된 몽글이 사라졌거나 일을 시작해 쉬는 목록에서 빠졌으면 가장 가까운 몽글로 정리한다.
  const activeMonggle = useMemo(() => {
    if (selectedMonggleId) {
      const found = sortedRestingMonggles.find((m) => m.id === selectedMonggleId);
      if (found) return found;
    }
    return sortedRestingMonggles[0] ?? null;
  }, [selectedMonggleId, sortedRestingMonggles]);

  // 보유 수량이 줄었을 때 꼬치 슬롯에서 초과 선택을 정리한다.
  useEffect(() => {
    setSelectedIngredients((prev) => {
      if (prev.length === 0) return prev;
      const used = new Map<string, number>();
      const next: string[] = [];
      for (const id of prev) {
        const have = ctx.storage.getItemCount(id);
        const already = used.get(id) ?? 0;
        if (have > already) {
          next.push(id);
          used.set(id, already + 1);
        }
      }
      return next.length === prev.length ? prev : next;
    });
  }, [ctx.storage]);

  // 굽기 타이밍 애니메이션 루프
  useEffect(() => {
    if (!roasting) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }
    roastStartRef.current = performance.now();
    const tick = (now: number) => {
      const elapsed = now - roastStartRef.current;
      // 0 -> 1 -> 0 부드러운 왕복이 아니라 0 -> 1 진행 후 1에서 살짝 탄 구간 유지(1.12배 뒤 순환)
      const phase = (elapsed % (ROAST_CYCLE_DURATION_MS * 1.12)) / ROAST_CYCLE_DURATION_MS;
      const next = phase >= 1 ? 1 : phase;
      gaugeRef.current = next;
      setGauge01(next);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [roasting]);

  // 굽는 동안 고른 간식을 불 위에 보여 준다.
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const roastingSnackId = roasting ? resolveRoastSnack(selectedIngredients, "perfect").id : null;
  useEffect(() => {
    if (!roastingSnackId) return;
    const view: RoastViewCommandPayload = { snackId: roastingSnackId };
    ctxRef.current.sendEngineCommand("roast-view", view);
    return () => ctxRef.current.sendEngineCommand("roast-view", { snackId: null } satisfies RoastViewCommandPayload);
  }, [roastingSnackId]);

  const handleAddIngredient = useCallback((id: string) => {
    if (roasting || mutating) return;
    setErrorMsg(null);
    setRawNotice(false);
    setSelectedIngredients((prev) => {
      if (prev.length >= 2) return prev;
      const already = prev.filter((item) => item === id).length;
      if (ctx.storage.getItemCount(id) <= already) return prev;
      return [...prev, id];
    });
  }, [ctx.storage, mutating, roasting]);

  const handleRemoveSlot = useCallback((slotIndex: number) => {
    if (roasting || mutating) return;
    setErrorMsg(null);
    setRawNotice(false);
    setSelectedIngredients((prev) => prev.filter((_, idx) => idx !== slotIndex));
  }, [mutating, roasting]);

  const handleStartRoast = useCallback(() => {
    if (mutating || roasting || !seatedAtCampfire) return;
    setErrorMsg(null);
    setRawNotice(false);
    setRoastOutcome(null);
    gaugeRef.current = 0;
    setGauge01(0);
    setRoasting(true);
    ctx.playSfx("select");
  }, [ctx, mutating, roasting, seatedAtCampfire]);

  const handlePullSkewer = useCallback(async () => {
    if (!roasting || mutating) return;
    setRoasting(false);
    const currentProgress = gaugeRef.current;
    const doneness: RoastDoneness = evaluateRoastDoneness(currentProgress);

    if (doneness === "raw") {
      setRawNotice(true);
      ctx.playSfx("pop");
      return;
    }

    const snack = resolveRoastSnack(selectedIngredients, doneness);
    const effectiveFlavor = resolveSnackFlavor(snack, selectedIngredients);
    const wasDiscovered = ctx.storage.getRecord(snack.recipeId) > 0;
    const mutation = buildRoastMutation(selectedIngredients, snack, doneness);

    setMutating(true);
    setErrorMsg(null);
    try {
      const result = await ctx.storage.mutate(mutation);
      if (!result.applied) {
        setErrorMsg(formatMutationRejection(result.reason, ctx.locale));
        return;
      }
      const yieldCount = doneness === "perfect" ? 2 : 1;
      setSelectedIngredients([]);
      setRoastOutcome({
        snack,
        doneness,
        flavor: effectiveFlavor,
        yieldCount,
        newlyDiscovered: !wasDiscovered,
        ateOne: false,
      });
      const fxPayload: RoastFxCommandPayload = {
        colorHex: FLAVOR_SPECS[effectiveFlavor].particleHex,
        perfect: doneness === "perfect",
        snackId: snack.id,
      };
      ctx.sendEngineCommand("roast-fx", fxPayload);
      ctx.playSfx(doneness === "perfect" ? "cheer" : "sparkle");
    } finally {
      setMutating(false);
    }
  }, [ctx, mutating, roasting, selectedIngredients]);

  const handleEatCookedSnack = useCallback(async () => {
    if (!roastOutcome || roastOutcome.ateOne || mutating) return;
    setMutating(true);
    setErrorMsg(null);
    try {
      const res = await ctx.storage.mutate(buildEatSnackMutation(roastOutcome.snack.id));
      if (!res.applied) {
        setErrorMsg(formatMutationRejection(res.reason, ctx.locale));
        return;
      }
      setRoastOutcome((prev) => (prev ? { ...prev, ateOne: true } : prev));
      const fxPayload: RoastFxCommandPayload = {
        colorHex: FLAVOR_SPECS[roastOutcome.flavor].particleHex,
        perfect: false,
        eat: true,
      };
      ctx.sendEngineCommand("roast-fx", fxPayload);
      ctx.playSfx("chime");
      ctx.pushToast({
        ko: `${roastOutcome.snack.name.ko} 한 입! 따끈하게 잘 먹었어요.`,
        en: `Enjoyed a warm bite of ${roastOutcome.snack.name.en}!`,
      });
    } finally {
      setMutating(false);
    }
  }, [ctx, mutating, roastOutcome]);

  const handleShareSnack = useCallback(async (snack: SnackSpec) => {
    if (!activeMonggle || mutating) return;
    const reaction = evaluateSnackReaction(activeMonggle, snack, ctx.locale);
    const mutation = buildShareSnackMutation(
      snack.id,
      reaction.discoveredFavorite ? reaction.profile.tasteRecordId : null,
    );

    setMutating(true);
    setErrorMsg(null);
    try {
      const res = await ctx.storage.mutate(mutation);
      if (!res.applied) {
        setErrorMsg(formatMutationRejection(res.reason, ctx.locale));
        return;
      }

      const cmdPayload: ShareReactionCommandPayload = {
        actorId: activeMonggle.id,
        actorX: activeMonggle.x,
        actorZ: activeMonggle.z,
        playerX: ctx.playerX,
        playerZ: ctx.playerZ,
        emote: reaction.emote,
        sfx: reaction.sfx,
        burstColorHex: reaction.burstColorHex,
        burstCount: reaction.burstCount,
        starSparkles: reaction.starSparkles,
        speech: reaction.speech,
        snackId: snack.id,
      };
      ctx.sendEngineCommand("share-reaction", cmdPayload);
      setShareOutcome({
        monggleName: activeMonggle.name,
        snackName: pickActivityText(snack.name, ctx.locale),
        reaction,
      });
    } finally {
      setMutating(false);
    }
  }, [activeMonggle, ctx, mutating]);

  // 굽기 중 Space 키로 꺼내기 지원
  useEffect(() => {
    if (tab !== "roast" || !roasting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === "Space" && !event.repeat) {
        event.preventDefault();
        event.stopPropagation();
        void handlePullSkewer();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handlePullSkewer, roasting, tab]);

  const previewSnack = useMemo(() => resolveRoastSnack(selectedIngredients, "perfect"), [selectedIngredients]);
  const previewDiscovered = ctx.storage.getRecord(previewSnack.recipeId) > 0 || selectedIngredients.length === 0;
  const previewFlavor = resolveSnackFlavor(previewSnack, selectedIngredients);

  const met = (recordId: string, itemId: string) => ctx.storage.getRecord(recordId) > 0 || ctx.storage.getItemCount(itemId) > 0;
  const finds = BEACH_FINDS.filter((find) => met(find.codexId, find.id));
  const discoveredRecipeCount = SNACK_RECIPES.filter((recipe) => met(recipe.recipeId, recipe.id)).length;
  const totalSharedCount = ctx.storage.getRecord("snack_share:given");

  const say = (text: ActivityLocalizedText) => pickActivityText(text, ctx.locale);
  const go = (next: OverlayTab) => { setTab(next); setErrorMsg(null); };
  const taste = activeMonggle ? resolveMonggleTasteProfile(activeMonggle) : null;
  const tasteKnown = taste !== null && ctx.storage.getRecord(taste.tasteRecordId) > 0;
  const missingFinds = BEACH_FINDS.length - finds.length;

  const line = errorMsg ? <b role="alert">{errorMsg}</b>
    : tab === "codex" ? (isEn ? `Recipes ${discoveredRecipeCount}/${SNACK_RECIPES.length}, ${totalSharedCount} snacks shared` : `간식 ${discoveredRecipeCount}/${SNACK_RECIPES.length}가지를 구웠고 ${totalSharedCount}개를 나눴어요.`)
    : tab === "share" ? (
      shareOutcome ? <span role="status"><b>{shareOutcome.monggleName}</b> {isEn ? `“${shareOutcome.reaction.speech}”` : `「${shareOutcome.reaction.speech}」`}</span>
        : !activeMonggle ? (isEn ? "No one is resting right now." : "지금 쉬고 있는 몽글이 없어요.")
        : tasteKnown ? say(taste.title)
        : isEn ? `Share a snack to learn what ${activeMonggle.name} likes.` : `나눠 주면 ${activeMonggle.name}의 입맛을 알 수 있어요.`)
    : rawNotice ? <span role="status">{say(DONENESS_META.raw.summary)}</span>
    : isEn ? "Pull it off when it turns golden. Too long and it burns." : "노릇해지면 꺼내세요. 너무 구우면 타요.";

  const action = tab === "roast" ? (roasting ? (
    <KitButton size="lg" tone="pri" keyHint="Space" disabled={mutating} onClick={() => { void handlePullSkewer(); }}>{isEn ? "Pull it off" : "지금 꺼내기"}</KitButton>
  ) : (
    <KitButton size="lg" tone="pri" icon="fire" disabled={mutating || !seatedAtCampfire} onClick={handleStartRoast}>
      {mutating ? (isEn ? "Saving" : "저장하는 중") : !seatedAtCampfire ? (isEn ? "Sit by the campfire to roast" : "모닥불에 앉으면 구울 수 있어요") : isEn ? "Roast" : "굽기"}
    </KitButton>
  )) : tab === "share" && heldSnacks.length === 0 ? (
    <KitButton size="lg" tone="pri" icon="fire" onClick={() => go("roast")}>{isEn ? "Roast a snack" : "간식 구우러 가기"}</KitButton>
  ) : null;

  return (
    <PlayCard locale={ctx.locale} icon={tab === "share" ? "gift" : "fire"} name={isEn ? "Campfire snacks" : "모닥불 간식"} line={line} onClose={onClose} action={action}>
      {roasting ? null : (
        <KitSeg value={tab} label={isEn ? "What to do" : "할 일"} onChange={go} options={[
          { value: "roast", label: isEn ? "Roast" : "굽기" }, { value: "share", label: isEn ? "Share" : "나누기" }, { value: "codex", label: isEn ? "Codex" : "도감" },
        ]} />
      )}

      {tab === "roast" ? (
        <>
          {roasting ? null : (
            <>
              <div className="twk-acts-wrap">
                <b className="twk-sp">{previewDiscovered ? say(previewSnack.name) : isEn ? "A new mix" : "새로운 조합"}</b>
                <span className="twk-sub">{say(FLAVOR_SPECS[previewFlavor].label)}</span>
              </div>
              {selectedIngredients.length > 0 || heldIngredients.length > 0 ? (
                <div className="twk-acts-wrap" role="group" aria-label={isEn ? "Ingredients, up to two" : "재료. 두 개까지"}>
                  {selectedIngredients.map((id, slot) => {
                    const info = resolveRoastIngredient(id);
                    return <KitButton key={`${slot}-${id}`} size="sm" tone="soft" on icon="close" disabled={mutating} onClick={() => handleRemoveSlot(slot)}>{info ? say(info.name) : id}</KitButton>;
                  })}
                  {heldIngredients.map((item) => {
                    const remaining = item.count - selectedIngredients.filter((id) => id === item.id).length;
                    return remaining > 0 && selectedIngredients.length < 2
                      ? <KitButton key={item.id} size="sm" tone="soft" icon="plus" disabled={mutating} onClick={() => handleAddIngredient(item.id)}>{say(item.name)} {remaining}</KitButton> : null;
                  })}
                </div>
              ) : <p className="twk-sub twk-acts-pad">{isEn ? "Shells and mushrooms you gather make other snacks." : "조개나 버섯을 주워 오면 다른 간식도 구울 수 있어요."}</p>}
            </>
          )}
          <div className="twk-acts-gauge" role="img" aria-label={isEn ? "Roasting gauge" : "굽기 눈금"}>
            <i className="is-good" style={{ left: percent(ROAST_ZONE_BOUNDS.rawEnd), width: percent(ROAST_ZONE_BOUNDS.toastyLateEnd - ROAST_ZONE_BOUNDS.rawEnd) }} />
            <i className="is-best" style={{ left: percent(ROAST_ZONE_BOUNDS.toastyEarlyEnd), width: percent(ROAST_ZONE_BOUNDS.perfectEnd - ROAST_ZONE_BOUNDS.toastyEarlyEnd) }} />
            <i className="is-over" style={{ left: percent(ROAST_ZONE_BOUNDS.toastyLateEnd), right: 0 }} />
            <i className="is-now" style={{ left: percent(gauge01) }} />
          </div>
          <p className="twk-acts-ends twk-dim"><span>{isEn ? "Raw" : "덜 익음"}</span><span>{isEn ? "Golden, two snacks" : "딱 좋음, 두 개"}</span><span>{isEn ? "Burnt" : "탐"}</span></p>
          {roastOutcome && !roasting ? (
            <div role="status">
              <PlayRow done name={`${say(roastOutcome.snack.name)} +${roastOutcome.yieldCount}`} note={say(DONENESS_META[roastOutcome.doneness].label)}
                sub={`${roastOutcome.newlyDiscovered ? (isEn ? "A new recipe! " : "새로운 간식이에요! ") : ""}${say(DONENESS_META[roastOutcome.doneness].summary)}`} />
              <div className="twk-acts-wrap">
                <KitButton size="sm" tone="soft" disabled={mutating || roastOutcome.ateOne || ctx.storage.getItemCount(roastOutcome.snack.id) <= 0} onClick={() => { void handleEatCookedSnack(); }}>
                  {roastOutcome.ateOne ? (isEn ? "Tasty!" : "잘 먹었어요!") : isEn ? "Take a bite" : "한 입 먹기"}
                </KitButton>
                <KitButton size="sm" tone="soft" icon="gift" disabled={mutating} onClick={() => go("share")}>{isEn ? "Share it" : "나누기"}</KitButton>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {tab === "share" ? (
        <>
          <div className="twk-acts-wrap" role="group" aria-label={isEn ? "Who gets it" : "받을 몽글"}>
            {sortedRestingMonggles.slice(0, 8).map((monggle) => {
              const on = activeMonggle?.id === monggle.id;
              return (
                <KitButton key={monggle.id} size="sm" tone="soft" on={on} aria-pressed={on} disabled={mutating} onClick={() => {
                  setSelectedMonggleId(monggle.id);
                  setShareOutcome(null);
                  setErrorMsg(null);
                }}>{monggle.name}</KitButton>
              );
            })}
          </div>
          {heldSnacks.length === 0 ? <p className="twk-sub twk-acts-pad">{isEn ? "You have no snacks to share yet." : "나눠 줄 간식이 아직 없어요."}</p> : heldSnacks.map((snack) => (
            <PlayRow key={snack.id} art={<WorldIcon name="gift" size={16} />} name={say(snack.name)} sub={say(FLAVOR_SPECS[snack.flavor].label)} note={isEn ? `${snack.count} left` : `${snack.count}개`}
              end={<KitButton size="sm" tone="soft" disabled={!activeMonggle || mutating} onClick={() => { void handleShareSnack(snack); }}>{isEn ? "Give" : "나눠 주기"}</KitButton>} />
          ))}
        </>
      ) : null}

      {tab === "codex" ? (
        <>
          <div className="twk-cap">{isEn ? "From the slipway" : "회수 경사로에서 주운 것"} {finds.length}/{BEACH_FINDS.length}</div>
          {finds.map((find) => (
            <PlayRow key={find.id} done name={say(find.name)} sub={say(find.description)} note={isEn ? `${ctx.storage.getItemCount(find.id)} held` : `${ctx.storage.getItemCount(find.id)}개`} />
          ))}
          {missingFinds > 0 ? <p className="twk-sub twk-acts-pad">{isEn ? `${missingFinds} more wait on the slipway south of the naval base plaza.` : `${missingFinds}가지가 해군기지 광장 남쪽 경사로에 더 있어요.`}</p> : null}
          <div className="twk-cap">{isEn ? "Snacks" : "간식"} {discoveredRecipeCount}/{SNACK_RECIPES.length}</div>
          {SNACK_RECIPES.map((recipe) => {
            const known = met(recipe.recipeId, recipe.id);
            return <PlayRow key={recipe.id} done={known} quiet={!known} name={known ? say(recipe.name) : say(recipe.hint)} sub={known ? say(recipe.description) : null} note={known ? say(FLAVOR_SPECS[recipe.flavor].label) : null} />;
          })}
        </>
      ) : null}
    </PlayCard>
  );
}

const percent = (value: number) => `${Math.round(value * 1000) / 10}%`;

export { SNACK_BY_ID };
