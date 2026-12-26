import { useEffect, useRef } from "react";

import {
  type WorldActivityDefinition,
  type WorldActivityEngineContext,
  type WorldActivityEngineStage,
  type WorldActivityOverlayProps,
} from "../activity-contract.js";
import {
  computeTelescopeCameraSpec,
  CONSTELLATION_ACTIVITY_ID,
  CONSTELLATION_SPOT_ID,
  CONSTELLATION_SPOT_LX,
  CONSTELLATION_SPOT_LZ,
  CONSTELLATION_SPOT_RADIUS,
  CONSTELLATION_SPOT_REGION,
  CONSTELLATION_TEXT,
  syncConstellationNotesCache,
  type ConstellationSeason,
} from "./constellation-data.js";
import { ConstellationOverlay } from "./constellation-overlay.js";
import { createConstellationStage } from "./constellation-stage.js";

function createStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const mapleOrigin = ctx.getRegionPlacement(CONSTELLATION_SPOT_REGION);
  const scopeWorldX = mapleOrigin.x + CONSTELLATION_SPOT_LX;
  const scopeWorldZ = mapleOrigin.z + CONSTELLATION_SPOT_LZ;

  syncConstellationNotesCache(ctx.getStorage().notes);

  const stage = createConstellationStage({
    mapleOrigin,
    getGroundHeight: ctx.getGroundHeight,
    getSeason: ctx.getSeason,
  });

  return {
    root: stage.group,
    culling: {
      x: scopeWorldX,
      z: scopeWorldZ,
      showDistance: 120,
      hideDistance: 145,
    },
    update(frame) {
      syncConstellationNotesCache(ctx.getStorage().notes);
      stage.update(frame);
    },
    onCommand(command, payload) {
      if (command === "enter-telescope") {
        stage.setTelescopeOverlayOpen(true);
        const groundY = ctx.getGroundHeight(scopeWorldX, scopeWorldZ);
        ctx.setCameraOverride(computeTelescopeCameraSpec(mapleOrigin, groundY));
      } else if (command === "exit-telescope") {
        stage.setTelescopeOverlayOpen(false);
      } else if (command === "sync-sky" && payload && typeof payload === "object") {
        const p = payload as {
          readonly notes?: Readonly<Record<string, string>>;
          readonly season?: ConstellationSeason;
        };
        if (p.notes) {
          syncConstellationNotesCache(p.notes);
          stage.syncNotes(p.notes, p.season);
        }
      }
    },
    dispose() {
      stage.dispose();
    },
  };
}

function ConstellationActivityOverlay({ ctx, onClose }: WorldActivityOverlayProps) {
  const setCameraOverrideRef = useRef(ctx.setCameraOverride);
  setCameraOverrideRef.current = ctx.setCameraOverride;
  const sendCommandRef = useRef(ctx.sendEngineCommand);
  sendCommandRef.current = ctx.sendEngineCommand;

  useEffect(() => {
    return () => {
      sendCommandRef.current("exit-telescope");
      setCameraOverrideRef.current(null);
    };
  }, []);

  const handleClose = () => {
    sendCommandRef.current("exit-telescope");
    setCameraOverrideRef.current(null);
    onClose();
  };

  return (
    <ConstellationOverlay
      locale={ctx.locale}
      currentSeason={ctx.season}
      nightFactor={ctx.nightFactor}
      storage={ctx.storage}
      onClose={handleClose}
      onSkyChanged={(notes, season) => {
        syncConstellationNotesCache(notes);
        ctx.sendEngineCommand("sync-sky", { notes, season });
      }}
      onPlaySfx={ctx.playSfx}
      onToast={ctx.pushToast}
    />
  );
}

export const constellationActivity: WorldActivityDefinition = {
  id: CONSTELLATION_ACTIVITY_ID,
  spots: [
    {
      id: CONSTELLATION_SPOT_ID,
      regionId: CONSTELLATION_SPOT_REGION,
      lx: CONSTELLATION_SPOT_LX,
      lz: CONSTELLATION_SPOT_LZ,
      radius: CONSTELLATION_SPOT_RADIUS,
      prompt: CONSTELLATION_TEXT.prompt,
      icon: "sparkle",
      tone: "amber",
      priority: "facility",
      isAvailable(ctx) {
        syncConstellationNotesCache(ctx.storage.notes);
        return true;
      },
    },
  ],
  createStage,
  onInteract(_spot, ctx) {
    ctx.playSfx("select");
    ctx.sendEngineCommand("enter-telescope");
    ctx.openOverlay();
  },
  Overlay: ConstellationActivityOverlay,
};
