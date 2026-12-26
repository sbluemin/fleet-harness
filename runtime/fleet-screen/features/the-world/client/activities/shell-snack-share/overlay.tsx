/**
 * 7 모닥불 간식 굽기 · 16 간식 나누기 · 5 해변 도감 공용 오버레이.
 *
 * 저장 불변식:
 * - 모든 굽기·먹기·나누기는 `ctx.storage.mutate(...)`가 `{ applied: true }`를 돌려준 뒤에만
 *   성공 화면·3D 반응·효과음을 실행한다.
 * - 실패 시 자동 재전송하지 않고 사유만 안내한다.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { WorldIcon } from "../../surfaces/world-icons.js";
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
  type ActivityMutationPayload,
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
  evaluateRoastDoneness,
} from "./roast-game.js";
import type { RoastFxCommandPayload, ShareReactionCommandPayload } from "./stage.js";
import "./shell-snack-share.css";

export interface OverlayRestingMonggle {
  readonly id: string;
  readonly name: string;
  readonly baseId?: number | undefined;
  readonly quaker?: "tori" | "bori" | "dori" | null | undefined;
  readonly shape?: string | undefined;
  readonly tone?: string | undefined;
  readonly x: number;
  readonly z: number;
  readonly isCompanion?: boolean | undefined;
}

export interface OverlayMutationResult {
  readonly applied: boolean;
  readonly reason?: string | undefined;
}

export interface OverlayActionContext {
  readonly locale: string | undefined;
  readonly playerX: number;
  readonly playerZ: number;
  readonly restingMonggles: readonly OverlayRestingMonggle[];
  readonly storage: {
    readonly items: Readonly<Record<string, number>>;
    readonly records: Readonly<Record<string, number>>;
    getItemCount(id: string): number;
    getRecord(id: string): number;
    mutate(mutation: ActivityMutationPayload): Promise<OverlayMutationResult>;
  };
  sendEngineCommand(command: string, payload?: unknown): void;
  playSfx(kind: "select" | "chime" | "sparkle" | "pop" | "splash" | "echo" | "cheer"): void;
  pushToast(message: { readonly ko: string; readonly en: string }): void;
}

export interface ShellSnackOverlayPayload {
  readonly mode?: "roast" | "share" | "codex" | undefined;
  readonly targetActorId?: string | undefined;
}

export interface ShellSnackOverlayProps {
  readonly session: {
    readonly activityId: string;
    readonly spotId?: string | undefined;
    readonly payload?: unknown;
  };
  readonly ctx: OverlayActionContext;
  readonly onClose: () => void;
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

export function ShellSnackOverlay({ session, ctx, onClose }: ShellSnackOverlayProps) {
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

  // 세션 payload가 바뀌면 탭과 대상 몽글을 동기화한다.
  useEffect(() => {
    if (initial.mode) setTab(initial.mode);
    if (initial.targetActorId) setSelectedMonggleId(initial.targetActorId);
  }, [initial.mode, initial.targetActorId]);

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
    if (mutating || roasting) return;
    setErrorMsg(null);
    setRawNotice(false);
    setRoastOutcome(null);
    gaugeRef.current = 0;
    setGauge01(0);
    setRoasting(true);
    ctx.playSfx("select");
  }, [ctx, mutating, roasting]);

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

  const discoveredRecipeCount = useMemo(
    () => SNACK_RECIPES.filter((r) => ctx.storage.getRecord(r.recipeId) > 0).length,
    [ctx.storage],
  );
  const discoveredBeachCount = useMemo(
    () => BEACH_FINDS.filter((b) => ctx.storage.getRecord(b.codexId) > 0).length,
    [ctx.storage],
  );
  const totalSharedCount = ctx.storage.getRecord("snack_share:given");

  return (
    <section
      className="the-world-shell-snack-sheet"
      role="dialog"
      aria-label={isEn ? "Campfire Snacks & Sharing" : "모닥불 간식과 나누기"}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <header className="the-world-shell-snack-header">
        <div className="the-world-shell-snack-title-wrap">
          <WorldIcon
            name={tab === "share" ? "gift" : tab === "codex" ? "scroll" : "fire"}
            size={16}
            tone={tab === "share" ? "rose" : tab === "codex" ? "cerulean" : "amber"}
          />
          <div>
            <h2 className="the-world-shell-snack-title">
              {tab === "share"
                ? (isEn ? "Share Snacks" : "간식 나누기")
                : tab === "codex"
                  ? (isEn ? "Beach & Recipe Book" : "해변·간식 도감")
                  : (isEn ? "Campfire Roasting" : "모닥불 간식 굽기")}
            </h2>
            <div className="the-world-shell-snack-subtitle">
              {isEn
                ? `Recipes ${discoveredRecipeCount}/${SNACK_RECIPES.length} · Shared ${totalSharedCount}`
                : `레시피 ${discoveredRecipeCount}/${SNACK_RECIPES.length} · 나눈 간식 ${totalSharedCount}개`}
            </div>
          </div>
        </div>
        <button
          type="button"
          className="the-world-shell-snack-close"
          aria-label={isEn ? "Close" : "닫기"}
          onClick={onClose}
        >
          <WorldIcon name="close" size={14} />
        </button>
      </header>

      <nav className="the-world-shell-snack-tabs" aria-label={isEn ? "Activity tabs" : "활동 탭"}>
        <button
          type="button"
          className={`the-world-shell-snack-tab${tab === "roast" ? " is-active" : ""}`}
          onClick={() => { setTab("roast"); setErrorMsg(null); }}
        >
          <WorldIcon name="fire" size={13} tone="amber" />
          <span>{isEn ? "Roast" : "굽기"}</span>
        </button>
        <button
          type="button"
          className={`the-world-shell-snack-tab${tab === "share" ? " is-active" : ""}`}
          onClick={() => { setTab("share"); setErrorMsg(null); }}
        >
          <WorldIcon name="gift" size={13} tone="rose" />
          <span>{isEn ? "Share" : "나누기"}</span>
        </button>
        <button
          type="button"
          className={`the-world-shell-snack-tab${tab === "codex" ? " is-active" : ""}`}
          onClick={() => { setTab("codex"); setErrorMsg(null); }}
        >
          <WorldIcon name="scroll" size={13} tone="cerulean" />
          <span>{isEn ? "Codex" : "도감"}</span>
        </button>
      </nav>

      <div className="the-world-shell-snack-body">
        {errorMsg ? (
          <div className="the-world-shell-snack-banner is-error" role="alert">
            <span>{errorMsg}</span>
          </div>
        ) : null}

        {tab === "roast" ? (
          <>
            <div className="the-world-shell-snack-section">
              <div className="the-world-shell-snack-section-head">
                <span className="the-world-shell-snack-label">
                  {isEn ? "Skewer slots (optional)" : "꼬치 재료 (비우면 기본 마시멜로)"}
                </span>
                <span className="the-world-shell-snack-count">{selectedIngredients.length}/2</span>
              </div>
              <div className="the-world-shell-snack-skewer">
                {[0, 1].map((slotIdx) => {
                  const id = selectedIngredients[slotIdx];
                  const info = id ? resolveRoastIngredient(id) : null;
                  return (
                    <button
                      key={slotIdx}
                      type="button"
                      className={`the-world-shell-snack-slot${info ? " is-filled" : ""}`}
                      disabled={!info || roasting || mutating}
                      onClick={() => handleRemoveSlot(slotIdx)}
                    >
                      <span>
                        {info
                          ? pickActivityText(info.name, ctx.locale)
                          : (isEn ? `Slot ${slotIdx + 1}` : `재료 ${slotIdx + 1}`)}
                      </span>
                      {info ? <WorldIcon name="close" size={11} /> : null}
                    </button>
                  );
                })}
              </div>

              <div className="the-world-shell-snack-preview">
                <span>
                  {previewDiscovered
                    ? pickActivityText(previewSnack.name, ctx.locale)
                    : (isEn ? "??? Undiscovered Combo" : "??? 새로운 조합")}
                </span>
                <span className={`the-world-shell-snack-flavor is-tone-${FLAVOR_SPECS[previewFlavor].tone}`}>
                  {pickActivityText(FLAVOR_SPECS[previewFlavor].label, ctx.locale)}
                </span>
              </div>
            </div>

            <div className="the-world-shell-snack-section">
              <div className="the-world-shell-snack-section-head">
                <span className="the-world-shell-snack-label">
                  {isEn ? "Ingredients (shells, drift, mushrooms)" : "가진 재료 (조개 · 표류물 · 버섯)"}
                </span>
              </div>
              {heldIngredients.length === 0 ? (
                <p className="the-world-shell-snack-note">
                  {isEn
                    ? "No harbor shells or mushrooms yet — you can still roast a classic Campfire Marshmallow right away!"
                    : "아직 조개나 버섯이 없어도 괜찮아요. 빈 꼬치로 기본 모닥불 마시멜로를 바로 구울 수 있어요!"}
                </p>
              ) : (
                <div className="the-world-shell-snack-chips">
                  {heldIngredients.map((item) => {
                    const picked = selectedIngredients.filter((id) => id === item.id).length;
                    const remaining = item.count - picked;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`the-world-shell-snack-chip${picked > 0 ? " is-selected" : ""}`}
                        disabled={roasting || mutating || selectedIngredients.length >= 2 || remaining <= 0}
                        onClick={() => handleAddIngredient(item.id)}
                      >
                        <span>{pickActivityText(item.name, ctx.locale)}</span>
                        <span className="the-world-shell-snack-count">×{remaining}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="the-world-shell-snack-gauge-wrap">
              <div className="the-world-shell-snack-gauge" aria-label={isEn ? "Roasting gauge" : "굽기 타이밍 게이지"}>
                <div className="the-world-shell-snack-zone is-raw" />
                <div className="the-world-shell-snack-zone is-toasty-early" />
                <div className="the-world-shell-snack-zone is-perfect" />
                <div className="the-world-shell-snack-zone is-toasty-late" />
                <div className="the-world-shell-snack-zone is-charred" />
                <div
                  className="the-world-shell-snack-needle"
                  style={{ left: `${Math.round(gauge01 * 1000) / 10}%` }}
                />
              </div>
              <div className="the-world-shell-snack-gauge-legend">
                <span>{isEn ? "Raw" : "덜 익음"}</span>
                <span>{isEn ? "Toasty" : "노릇"}</span>
                <span>{isEn ? "Golden ×2" : "딱 알맞음 ×2"}</span>
                <span>{isEn ? "Charred" : "바삭"}</span>
              </div>
            </div>

            <div className="the-world-shell-snack-actions">
              {roasting ? (
                <button
                  type="button"
                  className="the-world-shell-snack-btn is-primary"
                  disabled={mutating}
                  onClick={() => { void handlePullSkewer(); }}
                >
                  <WorldIcon name="sparkle" size={14} />
                  <span>{isEn ? "Pull Off Fire (Space)" : "지금 꺼내기! (Space)"}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="the-world-shell-snack-btn is-primary"
                  disabled={mutating}
                  onClick={handleStartRoast}
                >
                  <WorldIcon name="fire" size={14} />
                  <span>
                    {mutating
                      ? (isEn ? "Saving…" : "저장 중…")
                      : (isEn ? "Start Roasting" : "굽기 시작")}
                  </span>
                </button>
              )}
            </div>

            {rawNotice ? (
              <div className="the-world-shell-snack-banner" role="status">
                <div className="the-world-shell-snack-banner-head">
                  <span>{pickActivityText(DONENESS_META.raw.label, ctx.locale)}</span>
                </div>
                <p className="the-world-shell-snack-note">
                  {pickActivityText(DONENESS_META.raw.summary, ctx.locale)}
                </p>
              </div>
            ) : null}

            {roastOutcome ? (
              <div className="the-world-shell-snack-banner" role="status">
                <div className="the-world-shell-snack-banner-head">
                  <span>
                    {pickActivityText(roastOutcome.snack.name, ctx.locale)} +{roastOutcome.yieldCount}
                  </span>
                  <span className={`the-world-shell-snack-flavor is-tone-${FLAVOR_SPECS[roastOutcome.flavor].tone}`}>
                    {pickActivityText(DONENESS_META[roastOutcome.doneness].label, ctx.locale)}
                  </span>
                </div>
                <p className="the-world-shell-snack-note">
                  {roastOutcome.newlyDiscovered
                    ? (isEn ? "New recipe added to your book! " : "새 레시피를 발견했어요! ")
                    : ""}
                  {pickActivityText(DONENESS_META[roastOutcome.doneness].summary, ctx.locale)}
                </p>
                <div className="the-world-shell-snack-actions">
                  <button
                    type="button"
                    className="the-world-shell-snack-btn"
                    disabled={mutating || roastOutcome.ateOne || ctx.storage.getItemCount(roastOutcome.snack.id) <= 0}
                    onClick={() => { void handleEatCookedSnack(); }}
                  >
                    <span>
                      {roastOutcome.ateOne
                        ? (isEn ? "Tasted!" : "잘 먹었어요!")
                        : (isEn ? "Take a Bite" : "한 입 먹기")}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="the-world-shell-snack-btn"
                    disabled={mutating}
                    onClick={() => { setTab("share"); setErrorMsg(null); }}
                  >
                    <WorldIcon name="gift" size={13} tone="rose" />
                    <span>{isEn ? "Share with Monggles" : "몽글에게 나누기"}</span>
                  </button>
                </div>
              </div>
            ) : null}
          </>
        ) : null}

        {tab === "share" ? (
          <>
            <div className="the-world-shell-snack-section">
              <div className="the-world-shell-snack-section-head">
                <span className="the-world-shell-snack-label">
                  {isEn ? "Resting Monggles" : "쉬고 있는 몽글"}
                </span>
                <span className="the-world-shell-snack-count">
                  {sortedRestingMonggles.length}
                </span>
              </div>

              {sortedRestingMonggles.length === 0 ? (
                <p className="the-world-shell-snack-note">
                  {isEn
                    ? "No resting Monggles right now. Busy Monggles are left undisturbed!"
                    : "지금 쉬고 있는 몽글이 없어요. 일하는 몽글은 방해하지 않고 그대로 둡니다."}
                </p>
              ) : (
                <>
                  <div className="the-world-shell-snack-chips">
                    {sortedRestingMonggles.slice(0, 8).map((monggle) => {
                      const isSelected = activeMonggle?.id === monggle.id;
                      return (
                        <button
                          key={monggle.id}
                          type="button"
                          className={`the-world-shell-snack-chip${isSelected ? " is-selected" : ""}`}
                          disabled={mutating}
                          onClick={() => {
                            setSelectedMonggleId(monggle.id);
                            setShareOutcome(null);
                            setErrorMsg(null);
                          }}
                        >
                          <span>{monggle.name}</span>
                          <span className="the-world-shell-snack-count">
                            {Math.round(monggle.dist)}m
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {activeMonggle ? (() => {
                    const profile = resolveMonggleTasteProfile(activeMonggle);
                    const known = ctx.storage.getRecord(profile.tasteRecordId) > 0;
                    const favSpec = FLAVOR_SPECS[profile.favoriteFlavor];
                    return (
                      <div className="the-world-shell-snack-monggle-card">
                        <div className="the-world-shell-snack-monggle-meta">
                          <span className="the-world-shell-snack-row-title">{activeMonggle.name}</span>
                          {known ? (
                            <span className={`the-world-shell-snack-flavor is-tone-${favSpec.tone}`}>
                              {isEn
                                ? `Loves ${favSpec.label.en}`
                                : `${favSpec.label.ko} 취향`}
                            </span>
                          ) : (
                            <span className="the-world-shell-snack-flavor">
                              {isEn ? "Taste undiscovered" : "취향 탐색 전"}
                            </span>
                          )}
                        </div>
                        <p className="the-world-shell-snack-note">
                          {known
                            ? pickActivityText(profile.title, ctx.locale)
                            : (isEn
                              ? "Share a snack to see their reaction and discover what flavor they love!"
                              : "간식을 나눠 주면 어떤 맛을 좋아하는지 반응으로 알 수 있어요!")}
                        </p>
                      </div>
                    );
                  })() : null}
                </>
              )}
            </div>

            {shareOutcome ? (
              <div className="the-world-shell-snack-banner" role="status">
                <div className="the-world-shell-snack-banner-head">
                  <span>{shareOutcome.monggleName} · {shareOutcome.snackName}</span>
                  <span
                    className={`the-world-shell-snack-flavor is-tone-${
                      shareOutcome.reaction.tier === "love"
                        ? "moss"
                        : shareOutcome.reaction.tier === "like"
                          ? "amber"
                          : "cerulean"
                    }`}
                  >
                    {pickActivityText(shareOutcome.reaction.badge, ctx.locale)}
                  </span>
                </div>
                <p className="the-world-shell-snack-quote">“{shareOutcome.reaction.speech}”</p>
              </div>
            ) : null}

            <div className="the-world-shell-snack-section">
              <div className="the-world-shell-snack-section-head">
                <span className="the-world-shell-snack-label">
                  {isEn ? "Snacks in your pouch" : "가진 간식"}
                </span>
                <span className="the-world-shell-snack-count">{heldSnacks.length}</span>
              </div>

              {heldSnacks.length === 0 ? (
                <div className="the-world-shell-snack-banner">
                  <p className="the-world-shell-snack-note">
                    {isEn
                      ? "No snacks ready yet. Sit by the plaza campfire to roast one!"
                      : "나눠 줄 간식이 아직 없어요. 광장 모닥불에서 간식을 구워 볼까요?"}
                  </p>
                  <button
                    type="button"
                    className="the-world-shell-snack-btn"
                    onClick={() => setTab("roast")}
                  >
                    <WorldIcon name="fire" size={13} tone="amber" />
                    <span>{isEn ? "Go to Roasting" : "간식 구우러 가기"}</span>
                  </button>
                </div>
              ) : (
                <div className="the-world-shell-snack-list">
                  {heldSnacks.map((snack) => {
                    const flavorSpec = FLAVOR_SPECS[snack.flavor];
                    return (
                      <div key={snack.id} className="the-world-shell-snack-row">
                        <div className="the-world-shell-snack-row-main">
                          <span className="the-world-shell-snack-row-title">
                            {pickActivityText(snack.name, ctx.locale)} ×{snack.count}
                          </span>
                          <span className="the-world-shell-snack-row-desc">
                            <span className={`the-world-shell-snack-flavor is-tone-${flavorSpec.tone}`}>
                              {pickActivityText(flavorSpec.label, ctx.locale)}
                            </span>
                          </span>
                        </div>
                        <button
                          type="button"
                          className="the-world-shell-snack-give-btn"
                          disabled={!activeMonggle || mutating}
                          onClick={() => { void handleShareSnack(snack); }}
                        >
                          {mutating
                            ? (isEn ? "…" : "…")
                            : (isEn ? "Share" : "나눠 주기")}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        ) : null}

        {tab === "codex" ? (
          <>
            <div className="the-world-shell-snack-section">
              <div className="the-world-shell-snack-section-head">
                <span className="the-world-shell-snack-label">
                  {isEn ? "Harbor Beach Finds" : "등대 항구 조개 · 표류물"}
                </span>
                <span className="the-world-shell-snack-count">
                  {discoveredBeachCount}/{BEACH_FINDS.length}
                </span>
              </div>
              <div className="the-world-shell-snack-list">
                {BEACH_FINDS.map((find) => {
                  const foundCount = ctx.storage.getRecord(find.codexId);
                  const heldCount = ctx.storage.getItemCount(find.id);
                  const discovered = foundCount > 0 || heldCount > 0;
                  const flavorSpec = FLAVOR_SPECS[find.flavor];
                  return (
                    <div
                      key={find.id}
                      className={`the-world-shell-snack-row${discovered ? "" : " is-undiscovered"}`}
                    >
                      <div className="the-world-shell-snack-row-main">
                        <span className="the-world-shell-snack-row-title">
                          {discovered
                            ? pickActivityText(find.name, ctx.locale)
                            : (isEn ? "??? Harbor Find" : "??? 등대 항구 모래밭")}
                        </span>
                        <span className="the-world-shell-snack-row-desc">
                          {discovered
                            ? pickActivityText(find.description, ctx.locale)
                            : (isEn ? "Explore the harbor cove beach to find it." : "등대 항구 모래밭을 거닐며 찾아 보세요.")}
                        </span>
                      </div>
                      {discovered ? (
                        <span className={`the-world-shell-snack-flavor is-tone-${flavorSpec.tone}`}>
                          ×{heldCount}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="the-world-shell-snack-section">
              <div className="the-world-shell-snack-section-head">
                <span className="the-world-shell-snack-label">
                  {isEn ? "Campfire Snack Recipes" : "모닥불 간식 조합 도감"}
                </span>
                <span className="the-world-shell-snack-count">
                  {discoveredRecipeCount}/{SNACK_RECIPES.length}
                </span>
              </div>
              <div className="the-world-shell-snack-list">
                {SNACK_RECIPES.map((recipe) => {
                  const cooked = ctx.storage.getRecord(recipe.recipeId);
                  const held = ctx.storage.getItemCount(recipe.id);
                  const discovered = cooked > 0 || held > 0;
                  const flavorSpec = FLAVOR_SPECS[recipe.flavor];
                  return (
                    <div
                      key={recipe.id}
                      className={`the-world-shell-snack-row${discovered ? "" : " is-undiscovered"}`}
                    >
                      <div className="the-world-shell-snack-row-main">
                        <span className="the-world-shell-snack-row-title">
                          {discovered
                            ? pickActivityText(recipe.name, ctx.locale)
                            : (isEn ? "??? Secret Recipe" : "??? 미발견 간식 조합")}
                        </span>
                        <span className="the-world-shell-snack-row-desc">
                          {discovered
                            ? pickActivityText(recipe.description, ctx.locale)
                            : pickActivityText(recipe.hint, ctx.locale)}
                        </span>
                      </div>
                      {discovered ? (
                        <span className={`the-world-shell-snack-flavor is-tone-${flavorSpec.tone}`}>
                          {pickActivityText(flavorSpec.label, ctx.locale)}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}

export { SNACK_BY_ID };
