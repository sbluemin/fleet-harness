/**
 * 제독 작전 무대·바다 배경·입력창 눈금/금줄의 `React.lazy` 경계.
 *
 * 입안(`planning != null`)이나 전권 위임(`command === "full"`)이 열릴 때만
 * `stage/index.ts` 비동기 청크(셰이더·함선 생성기·부분 글꼴 포함)를 불러온다.
 */
import { lazy } from "react";

export const LazyAdmiralStage = lazy(() =>
  import("./stage/index.js").then((mod) => ({ default: mod.AdmiralStage })),
);

export const LazyAdmiralSeaBackdrop = lazy(() =>
  import("./stage/index.js").then((mod) => ({ default: mod.AdmiralSeaBackdrop })),
);

export const LazyAdmiralComposerRing = lazy(() =>
  import("./stage/index.js").then((mod) => ({ default: mod.AdmiralComposerRing })),
);

export const LazyAdmiralStageLaunchButton = lazy(() =>
  import("./stage/index.js").then((mod) => ({ default: mod.AdmiralStageLaunchButton })),
);
