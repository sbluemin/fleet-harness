import "./stele-story.css";

import { useEffect, useRef, useState, type ReactElement } from "react";
import type {
  WorldActivityDefinition,
  WorldActivityEngineContext,
  WorldActivityEngineStage,
  WorldActivityOverlayProps,
} from "../activity-contract.js";
import {
  STELE_CHAPTERS,
  STELE_CHAPTER_BY_SLUG,
  STELE_CHAPTER_BY_SPOT_ID,
  STELE_STORY_ACTIVITY_ID,
  countDiscoveredSteles,
  getSteleDiscoveryOp,
  isSteleDiscovered,
  type SteleChapterSpec,
  type SteleSlug,
} from "./data.js";
import { playSteleResonance } from "./audio.js";
import { createSteleStoryStage } from "./stage.js";
import { SteleStoryOverlay } from "./overlay.js";

export * from "./data.js";
export * from "./audio.js";
export * from "./stage.js";
export * from "./overlay.js";

export interface SteleDiscoveryCommitResult {
  readonly status: "already_discovered" | "saved" | "rejected";
  readonly isCompleteNow: boolean;
}

/**
 * 비석 문양 발견을 공용 저장소(`mutate`)로 1회 요청하고, `applied: true`로 확정된 뒤에만
 * 새 발견 상태와 공명음을 반영한다(낙관적 반영·자동 재전송 금지).
 */
export async function commitSteleDiscovery(
  slug: SteleSlug,
  chapterIndex: number,
  storage: {
    readonly records: Readonly<Record<string, number>>;
    mutate(mutation: { readonly recordOps: readonly [ReturnType<typeof getSteleDiscoveryOp>] }): Promise<{
      readonly applied: boolean;
    }>;
  },
  callbacks?: {
    readonly onConfirmed?: (isCompleteNow: boolean) => void;
    readonly audio?: Parameters<typeof playSteleResonance>[3];
  },
): Promise<SteleDiscoveryCommitResult> {
  if (isSteleDiscovered(storage.records, slug)) {
    playSteleResonance(chapterIndex, false, false, callbacks?.audio);
    return { status: "already_discovered", isCompleteNow: false };
  }

  const prevCount = countDiscoveredSteles(storage.records);
  const result = await storage.mutate({
    recordOps: [getSteleDiscoveryOp(slug)],
  });

  if (!result.applied) {
    return { status: "rejected", isCompleteNow: false };
  }

  const isCompleteNow = prevCount + 1 >= STELE_CHAPTERS.length;
  playSteleResonance(chapterIndex, true, isCompleteNow, callbacks?.audio);
  callbacks?.onConfirmed?.(isCompleteNow);
  return { status: "saved", isCompleteNow };
}

interface SteleOverlayPayload {
  readonly slug?: SteleSlug;
}

function resolveSlugFromSession(session: WorldActivityOverlayProps["session"]): SteleSlug {
  const payload = session.payload as SteleOverlayPayload | undefined;
  if (payload?.slug && Object.hasOwn(STELE_CHAPTER_BY_SLUG, payload.slug)) {
    return payload.slug;
  }
  const bySpot = STELE_CHAPTER_BY_SPOT_ID[session.spotId];
  return bySpot ? bySpot.slug : STELE_CHAPTERS[0]!.slug;
}

function SteleStoryActivityOverlay({ session, ctx, onClose }: WorldActivityOverlayProps): ReactElement {
  const activeSlug = resolveSlugFromSession(session);
  const chapter = STELE_CHAPTER_BY_SLUG[activeSlug];
  const locale: "ko" | "en" = ctx.locale === "en" ? "en" : "ko";

  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [isNewDiscovery, setIsNewDiscovery] = useState(false);
  const attemptedKeyRef = useRef<string | null>(null);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    const attemptKey = `${session.spotId}:${activeSlug}`;
    if (attemptedKeyRef.current === attemptKey) return;
    attemptedKeyRef.current = attemptKey;

    const currentCtx = ctxRef.current;
    if (isSteleDiscovered(currentCtx.storage.records, activeSlug)) {
      setSaving(false);
      setSaveFailed(false);
      setIsNewDiscovery(false);
      playSteleResonance(chapter.index, false, false);
      currentCtx.sendEngineCommand("pulse", { slug: activeSlug, records: currentCtx.storage.records });
      return;
    }

    let cancelled = false;
    setSaving(true);
    setSaveFailed(false);
    setIsNewDiscovery(false);

    void commitSteleDiscovery(activeSlug, chapter.index, currentCtx.storage, {
      onConfirmed: () => {
        const latestCtx = ctxRef.current;
        latestCtx.sendEngineCommand("pulse", {
          slug: activeSlug,
          records: { ...latestCtx.storage.records, [chapter.recordId]: 1 },
        });
      },
    }).then((res) => {
      if (cancelled) return;
      setSaving(false);
      if (res.status === "saved") {
        setIsNewDiscovery(true);
        setSaveFailed(false);
      } else if (res.status === "rejected") {
        setSaveFailed(true);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeSlug, chapter.index, chapter.recordId, session.spotId]);

  return (
    <SteleStoryOverlay
      locale={locale}
      activeSlug={activeSlug}
      isNewDiscovery={isNewDiscovery}
      saving={saving}
      saveFailed={saveFailed}
      records={ctx.storage.records}
      onClose={onClose}
      onReplayResonance={(index) => {
        playSteleResonance(index, false, false);
      }}
    />
  );
}

function createConnectedSteleStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const placement = ctx.getRegionPlacement("forest");
  let lastRecords: Readonly<Record<string, number>> | null = ctx.getStorage().records;
  const stage = createSteleStoryStage({
    groundHeight: (worldX, worldZ) => ctx.getGroundHeight(worldX, worldZ),
    initialRecords: lastRecords,
    regionOffset: { x: placement.x, z: placement.z },
    isReducedMotion: () => ctx.isReducedMotion(),
  });

  return {
    root: stage.root,
    culling: stage.culling,
    update(frame) {
      const currentRecords = ctx.getStorage().records;
      if (currentRecords !== lastRecords) {
        lastRecords = currentRecords;
        stage.syncRecords(currentRecords);
      }
      stage.update({
        dt: frame.dt,
        elapsed: frame.elapsed,
        night: frame.night,
        cameraX: frame.cameraX,
        cameraZ: frame.cameraZ,
        reducedMotion: ctx.isReducedMotion(),
      });
    },
    onCommand(command, payload) {
      stage.onCommand(command, payload);
      if (command === "pulse" && payload && typeof payload === "object") {
        const slug = (payload as { readonly slug?: SteleSlug }).slug;
        const chapter = slug ? STELE_CHAPTER_BY_SLUG[slug] : undefined;
        if (chapter) {
          const wx = placement.x + chapter.stoneX;
          const wz = placement.z + chapter.stoneZ;
          const wy = ctx.getGroundHeight(wx, wz) + (chapter.isGuardian ? 4.2 : chapter.stoneScale * 0.65);
          ctx.spawnBurst(wx, wy, wz, 0xf5c869, 10);
        }
      }
    },
    dispose() {
      stage.dispose();
    },
  };
}

export const steleStoryActivity: WorldActivityDefinition = {
  id: STELE_STORY_ACTIVITY_ID,
  spots: STELE_CHAPTERS.map((chapter: SteleChapterSpec) => ({
    id: chapter.spotId,
    regionId: "forest" as const,
    lx: chapter.lx,
    lz: chapter.lz,
    radius: chapter.radius,
    prompt: chapter.prompt,
    icon: chapter.icon,
    tone: chapter.tone,
    priority: "facility" as const,
  })),
  createStage: createConnectedSteleStage,
  onInteract(spot, ctx) {
    const chapter = STELE_CHAPTER_BY_SPOT_ID[spot.spot.id];
    if (!chapter) return;
    ctx.openOverlay({ slug: chapter.slug });
  },
  Overlay: SteleStoryActivityOverlay,
};
