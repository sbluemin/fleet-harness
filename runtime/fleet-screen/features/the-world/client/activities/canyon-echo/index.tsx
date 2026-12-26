import "./canyon-echo.css";

import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import type {
  WorldActivityDefinition,
  WorldActivityEngineContext,
  WorldActivityEngineStage,
  WorldActivityOverlayProps,
} from "../activity-contract.js";
import { canyonDeckHeight } from "../../engine/regions/canyon/canyon-shape.js";
import { playCanyonEchoSound, type PlayCanyonEchoSoundOptions } from "./audio.js";
import {
  CANYON_ECHO_ACTIVITY_ID,
  CANYON_ECHO_SPOTS,
  countDiscoveredEchoSpots,
  getCanyonEchoSpotById,
  getCanyonEchoSpotBySlug,
  getEchoDiscoveryOp,
  isEchoSpotDiscovered,
  type CanyonEchoShoutId,
  type CanyonEchoSlug,
  type CanyonEchoSpotSpec,
} from "./data.js";
import { CanyonEchoOverlay } from "./overlay.js";
import { createCanyonEchoStage } from "./stage.js";

export * from "./data.js";
export * from "./audio.js";
export * from "./stage.js";
export * from "./overlay.js";

export interface CanyonEchoMutationStorage {
  readonly records: Readonly<Record<string, number>>;
  mutate(mutation: {
    readonly recordOps: readonly ReturnType<typeof getEchoDiscoveryOp>[];
  }): Promise<{ readonly applied: boolean; readonly reason?: string | undefined }>;
}

/**
 * Records an echo spot discovery strictly after the host confirms `{ applied: true }`.
 * Never mutates client state optimistically and never auto-retries failed requests.
 */
export async function recordCanyonEchoDiscovery(
  slug: CanyonEchoSlug,
  storage: CanyonEchoMutationStorage,
): Promise<{
  readonly isNewDiscovery: boolean;
  readonly applied: boolean;
  readonly discoveredCount: number;
}> {
  if (isEchoSpotDiscovered(storage.records, slug)) {
    return {
      isNewDiscovery: false,
      applied: true,
      discoveredCount: countDiscoveredEchoSpots(storage.records),
    };
  }
  const result = await storage.mutate({
    recordOps: [getEchoDiscoveryOp(slug)],
  });
  if (!result.applied) {
    return {
      isNewDiscovery: false,
      applied: false,
      discoveredCount: countDiscoveredEchoSpots(storage.records),
    };
  }
  return {
    isNewDiscovery: true,
    applied: true,
    discoveredCount: countDiscoveredEchoSpots(storage.records),
  };
}

interface CanyonEchoOverlayPayload {
  readonly slug?: CanyonEchoSlug;
}

function resolveEchoSlug(session: WorldActivityOverlayProps["session"]): CanyonEchoSlug {
  const payload = session.payload as CanyonEchoOverlayPayload | undefined;
  if (payload?.slug && getCanyonEchoSpotBySlug(payload.slug)) {
    return payload.slug;
  }
  const bySpot = getCanyonEchoSpotById(session.spotId);
  return bySpot ? bySpot.slug : CANYON_ECHO_SPOTS[0]!.slug;
}

function CanyonEchoActivityOverlay({ session, ctx, onClose }: WorldActivityOverlayProps): ReactElement {
  const activeSlug = resolveEchoSlug(session);
  const [isNewDiscovery, setIsNewDiscovery] = useState(false);
  const attemptedRef = useRef<string | null>(null);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    const attemptKey = `${session.spotId}:${activeSlug}`;
    if (attemptedRef.current === attemptKey) return;
    attemptedRef.current = attemptKey;

    const currentCtx = ctxRef.current;
    if (isEchoSpotDiscovered(currentCtx.storage.records, activeSlug)) {
      setIsNewDiscovery(false);
      return;
    }

    let cancelled = false;
    setIsNewDiscovery(false);
    void recordCanyonEchoDiscovery(activeSlug, currentCtx.storage).then((res) => {
      if (cancelled) return;
      if (res.applied && res.isNewDiscovery) {
        setIsNewDiscovery(true);
        const latestCtx = ctxRef.current;
        latestCtx.sendEngineCommand("syncRecords", {
          ...latestCtx.storage.records,
          [`echo:${activeSlug}`]: 1,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeSlug, session.spotId]);

  const handleShout = useCallback((slug: CanyonEchoSlug, _shoutId: CanyonEchoShoutId) => {
    ctxRef.current.sendEngineCommand("triggerEcho", { slug });
  }, []);

  return (
    <CanyonEchoOverlay
      spotSlug={activeSlug}
      spotId={session.spotId}
      records={ctx.storage.records}
      locale={ctx.locale}
      isNewDiscovery={isNewDiscovery}
      onShout={handleShout}
      onClose={onClose}
    />
  );
}

function createConnectedCanyonEchoStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const placement = ctx.getRegionPlacement("canyon");
  let lastRecords: Readonly<Record<string, number>> | null = ctx.getStorage().records;
  const stage = createCanyonEchoStage({
    groundHeight: (lx, lz) => ctx.getGroundHeight(placement.x + lx, placement.z + lz),
    deckHeight: canyonDeckHeight,
    initialRecords: lastRecords,
    regionOffset: { x: placement.x, z: placement.z },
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
    },
    dispose() {
      stage.dispose();
    },
  };
}

export function playSpotEcho(
  slug: CanyonEchoSlug,
  shoutId: CanyonEchoShoutId = "yahoo",
  options?: PlayCanyonEchoSoundOptions,
): boolean {
  const spot = getCanyonEchoSpotBySlug(slug);
  if (!spot) return false;
  return playCanyonEchoSound(spot.acousticProfile, shoutId, options);
}

export const canyonEchoActivity: WorldActivityDefinition = {
  id: CANYON_ECHO_ACTIVITY_ID,
  spots: CANYON_ECHO_SPOTS.map((spot: CanyonEchoSpotSpec) => ({
    id: spot.id,
    regionId: spot.regionId,
    lx: spot.lx,
    lz: spot.lz,
    radius: spot.radius,
    prompt: {
      ko: spot.prompt.ko.startsWith("E · ") ? spot.prompt.ko : `E · ${spot.prompt.ko}`,
      en: spot.prompt.en.startsWith("E · ") ? spot.prompt.en : `E · ${spot.prompt.en}`,
    },
    icon: spot.icon,
    tone: spot.tone,
    priority: "facility" as const,
  })),
  createStage: createConnectedCanyonEchoStage,
  onInteract(spot, ctx) {
    const echoSpot = getCanyonEchoSpotById(spot.spot.id);
    if (!echoSpot) return;
    ctx.openOverlay({ slug: echoSpot.slug });
  },
  Overlay: CanyonEchoActivityOverlay,
};
