import type { CommodoreRunStatus, CommodoreStateView, CommodoreWorldState } from "./types.js";
import type { CommodoreSidebarLayout } from "./sidebar-layout.js";
import type { WorldAdmiralHat } from "../../../workspace/shared/avatars.js";
import type {
  WorldDistrictStyleVariant,
  WorldVillageBiome,
  WorldVillageEmblem,
  WorldVillageLandmark,
} from "../../../the-world/shared/world-state-contract.js";

/** Browser projection. Filesystem coordinates stay on the host. */
export interface CommodoreTheaterSummary {
  readonly theaterId: string;
  readonly label: string;
  readonly status: "available" | "missing";
}
/** The latest conversation line of a commodore — the phone home row shows its time and a one-line preview. */
export interface CommodoreLastMessage {
  readonly at: number;
  readonly text: string;
  readonly from: "person" | "commodore";
}
/** Retained, person-visible replies only. The first sequence changes when the log is compacted. */
export interface CommodoreReplySummary {
  readonly firstSeq: number;
  readonly lastSeq: number;
  readonly count: number;
}
export interface ConsoleCommodoreSummary {
  readonly commodoreId: string;
  readonly alias?: string;
  readonly label: string;
  readonly theaters: readonly CommodoreTheaterSummary[];
  readonly active: boolean;
  readonly run: CommodoreRunStatus;
  readonly last?: CommodoreLastMessage;
  /** Latest commodore reply, independent of the person’s most recent message. */
  readonly lastResponse?: CommodoreLastMessage;
  readonly replies?: CommodoreReplySummary;
  /** Shared The World appearance state (e.g., gifted hat; Santa hat is never persisted). */
  readonly world?: CommodoreWorldState;
}
export interface CommodoreListResponse {
  readonly commodores: readonly ConsoleCommodoreSummary[];
  /** 좌측 목록 한 줄의 전체 순서 — 사령관과 TF id를 함께 든다. 두 목록을 이 순서로 섞어 그린다. */
  readonly order: readonly string[];
  readonly sidebarLayout?: CommodoreSidebarLayout;
}
export interface CommodoreSidebarResponse extends CommodoreListResponse { readonly createdSectionId?: string }
/** 좌측 목록 한 줄 전체의 저장 순서 — 사령관과 TF id를 함께 든다. 키 이름은 기존 저장과 호환을 위해 둔다. */
export interface CommodoreOrderInput { readonly commodoreIds: readonly string[] }
export type CommodoreOrderResponse = CommodoreListResponse;
export interface CommodoreCreateInput { readonly alias: string }
export interface CommodoreCreateResponse { readonly commodoreId: string; readonly commodore: ConsoleCommodoreSummary }
export interface CommodoreTheaterInput { readonly commodoreId: string; readonly theaterId: string }
export interface CommodoreTheaterAddInput { readonly commodoreId: string; readonly folderGrantId: string; readonly claudeTrustConsent?: boolean }
export interface CommodoreTheaterResponse { readonly commodore: ConsoleCommodoreSummary }
export interface CommodoreWorldInput {
  readonly commodoreId: string;
  readonly giftHat?: WorldAdmiralHat | null | undefined;
  readonly villageBiome?: WorldVillageBiome | null | undefined;
  readonly villageLandmark?: WorldVillageLandmark | null | undefined;
  readonly villageEmblem?: WorldVillageEmblem | null | undefined;
  /** 구역별 스타일 병합 패치(`null`은 해당 구역 키 삭제, 맵 전체 `null`은 전체 초기화). */
  readonly districtStyle?: Readonly<Record<string, WorldDistrictStyleVariant | null>> | null | undefined;
  /** 구역별 제독 메모 병합 패치(`null` 또는 빈 문자열은 해당 구역 키 삭제, 맵 전체 `null`은 전체 초기화). */
  readonly districtNote?: Readonly<Record<string, string | null>> | null | undefined;
  readonly ifUnset?: boolean | undefined;
  /** 함대 대표의 스탬프 수. 도감은 대표에만 있어, 다른 머신의 사령관에게 모자를 줄 때 그 머신이 자격을 이 수로 본다. */
  readonly leadStamps?: number | undefined;
}
export type CommodoreWorldResponse = CommodoreStateView & { readonly changed: boolean };
export const COMMODORE_ROUTES = {
  list: "/api/v1/commodore/list",
  order: "/api/v1/commodore/order",
  create: "/api/v1/commodore/create",
  addTheater: "/api/v1/commodore/theaters/add",
  removeTheater: "/api/v1/commodore/theaters/remove",
  world: "/api/v1/commodore/world",
} as const;
