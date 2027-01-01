import { openStageView } from "../conversation/stage-view-store.js";

export const MACHINES_STAGE_ID = "machines";

/** 가운데에 머신 관리 화면을 연다. */
export const openMachines = (): void => { openStageView(MACHINES_STAGE_ID); };
