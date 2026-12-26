import { lazy } from "react";

/** 전권 위임이나 작전 입안을 고를 때만 불러온다. */
export const LazyAdmiralComposerRing = lazy(() => import("./admiral-composer-ring.js").then((module) => ({ default: module.AdmiralComposerRing })));
