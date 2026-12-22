/**
 * 제독 작전 무대 지연 로드(`React.lazy`) 진입점.
 *
 * 입안이나 전권 위임을 열 때만 이 모듈을 동적 import 해 일반 사용자의 첫 화면 용량 증가를 막는다.
 */
export { AdmiralStage, type AdmiralStagePhase, type AdmiralStageProps, type StageCrewInfo, type StageSpeechBubble, type StageWaitingStatus } from "./admiral-stage.js";
export { AdmiralStageLaunchButton, type AdmiralStageLaunchButtonProps } from "./admiral-stage-launch-button.js";
export { AdmiralSeaBackdrop, type AdmiralSeaBackdropProps, type SeaBackdropShip } from "./admiral-sea-backdrop.js";
export { AdmiralComposerRing, type AdmiralComposerRingHandle, type AdmiralComposerRingProps } from "./admiral-composer-ring.js";
export { type ComposerRingMode } from "./composer-ring.js";
export { stageText, type StageCopyKey } from "./stage-copy.js";
export { AdmiralStage as default } from "./admiral-stage.js";
