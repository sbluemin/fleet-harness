import type { HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { HttpPort } from "@fleet-console/infra/http/host-ports";
import type { ServerOriginPort } from "@fleet-console/infra/http/host-ports";
import type { ConsoleControlHost } from "../../execution/shared/control-port.js";
import type { ConsoleCaller } from "@fleet-console/protocol/features/execution/shared/control";
import type { ObjectiveRecordsHost } from "./records/ports.js";
import type { EventPort } from "@fleet-console/infra/http/host-ports";
import type { WorkspacePaths } from "../../workspace/host/path-port.js";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import type { CommodoreFeature } from "../../commodore/host/index.js";
import type { ExperimentsHost } from "../../settings/shared/experiment-ports.js";
import type {
  ObjectivePhoneHandoffPayload,
  ObjectivePhoneHandoffTarget,
  PhoneHandoffDeviceKind,
} from "@fleet-console/protocol/features/objectives/shared/phone-handoff";

export interface ObjectivePhoneHandoffPort {
  readonly listTargets: () => readonly ObjectivePhoneHandoffTarget[];
  readonly send: (
    deviceId: string,
    payload: ObjectivePhoneHandoffPayload,
  ) =>
    | { readonly ok: true; readonly deviceId: string; readonly deviceName: string; readonly kind: PhoneHandoffDeviceKind }
    | { readonly ok: false; readonly code: "target_not_found" | "target_offline" | "target_unauthorized" | "target_unsupported" | "delivery_failed" };
  readonly commodoreName: (commodoreId: string) => string | null;
}

/** 목표가 쓰는 Console 포트. 조합이 소유·호출자·정리 수명을 명시로 묶는다. */
export interface ObjectivesFeatureDeps {
  readonly composerTools?: import("../../execution/host/composer-tools.js").ComposerTools;
  readonly resolveCreation: (commodoreId: string, theaterId: string) => { readonly commodoreId: string; readonly cwd: string };
  /** 그 사령관의 등록 Theater id. 없으면 add는 넘긴 id를 검증하지 않는다(테스트 대역). */
  readonly ownedTheaterIds?: (commodoreId: string) => readonly string[];
  readonly storage?: import("./storage.js").ObjectiveBoardStorage;
  readonly paths: WorkspacePaths;
  readonly events: EventPort;
  readonly objectiveRecords: ObjectiveRecordsHost;
  readonly consoleControl?: (ConsoleControlHost | undefined);
  readonly server: ServerOriginPort;
  readonly http: HttpPort;
  readonly security: HttpSecurityPort;
  /**
   * MCP 서버 등록. `scope` 를 주면 예약 등록으로 — 그 세션에만 토큰을 내고 실행 때 다시 승인한다.
   * 없으면 기존처럼 모든 세션에 낸다.
   */
  readonly registerMcp: (name: string, tools: readonly ConsoleMcpTool[], scope?: {
    readonly admit: (caller: ConsoleCaller) => boolean;
    readonly refusal: string;
    readonly alwaysLoad?: boolean;
    readonly mainThreadOnly?: boolean;
    readonly alternate?: { readonly when: (caller: ConsoleCaller) => boolean; readonly tools: readonly ConsoleMcpTool[] };
  }) => () => void;
  readonly commodoreCommander?: CommodoreFeature["host"]["commander"];
  /** 그 사령관 세션이 지금 도는 모델·강도. 판단 모델의 첫 후보다. */
  readonly commodoreSession?: CommodoreFeature["host"]["session"];
  /** 세션이 없을 때의 판단 모델. 지휘관 모델로 폴백하지 않는다. */
  readonly commodoreCoordinates?: CommodoreFeature["host"]["coordinates"];
  /** 목표 세션에서 활성화된 전역 플러그인(`objectiveSessionPlugins` 결과). 없으면 플러그인 참조를 허용하지 않는다. */
  readonly objectivePlugins?: () => readonly { readonly id: string; readonly label?: string }[];
  readonly experiments?: ExperimentsHost;
  readonly phoneHandoff?: ObjectivePhoneHandoffPort;
}
