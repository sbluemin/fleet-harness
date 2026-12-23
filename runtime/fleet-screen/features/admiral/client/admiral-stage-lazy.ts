/**
 * 제독 작전 무대·입력창 눈금/금줄의 `React.lazy` 경계.
 *
 * 입안(`planning != null`)이나 전권 위임(`command === "full"`)이 열릴 때만
 * `stage/index.ts` 비동기 청크(셰이더·함선 생성기·부분 글꼴 포함)를 불러온다.
 */
import { lazy } from "react";

type StageModule = typeof import("./stage/index.js");
let loaded: StageModule | null = null;
const loadStage = () => import("./stage/index.js").then((mod) => (loaded = mod));

const LazyAdmiralStage = lazy(() => loadStage().then((mod) => ({ default: mod.AdmiralStage })));

/**
 * 무대가 뜰 때 한 번 고른다. 입안을 고르면 금줄이 같은 청크를 먼저 불러오므로 대개 바로 뜬다.
 * `lazy`는 이미 받은 청크도 한 번 비웠다 띄워, 그 틈에 친 글자가 갈 곳을 잃는다.
 */
export const admiralStageComponent = (): StageModule["AdmiralStage"] | typeof LazyAdmiralStage => loaded?.AdmiralStage ?? LazyAdmiralStage;

export const LazyAdmiralComposerRing = lazy(() => loadStage().then((mod) => ({ default: mod.AdmiralComposerRing })));
