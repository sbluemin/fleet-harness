/**
 * 제독 작전 무대 지연 로드(`React.lazy`) 진입점.
 *
 * 입안이나 전권 위임을 열 때만 이 모듈을 동적 import 해 일반 사용자의 첫 화면 용량 증가를 막는다.
 */
export { AdmiralStage, type StageCrewInfo, type StageSpeechBubble, type StageWaitingStatus } from "./admiral-stage.js";
export { AdmiralSeaBackdrop } from "./admiral-sea-backdrop.js";
export { AdmiralComposerRing, type AdmiralComposerRingHandle } from "./admiral-composer-ring.js";
