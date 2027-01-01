export type { ConsoleUpdateApplyFailureResponse } from "@fleet-console/protocol/lifecycle";
import type { ConsoleUpdateStatus } from "@fleet-console/protocol/features/updates/shared/contract";
import type { ConsoleFontSettings } from "@fleet-console/protocol/features/settings/shared/fonts";
import type { ConsoleMotionLevel } from "@fleet-console/protocol/features/settings/shared/motion";
import type { ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import type { ShortcutBindings } from "@fleet-console/protocol/features/settings/shared/shortcuts";
import type { CommodoreChatWidth } from "@fleet-console/protocol/features/commodore/shared/chat-width";
import type { ConsoleThemeId, UiFontSettings } from "../../../features/settings/host/settings-domain.js";

export interface ConsoleLockPayload {
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly endpoint: string;
  readonly startedAt: number;
  readonly token: string;
  readonly version: string;
  readonly owner?: ConsoleOwnerMetadata;
  /** OS boot session (`<platform>:<id>`) of the process that published the lock. Omitted when the boot id cannot be read. */
  readonly bootSession?: string;
}

export interface ConsoleOwnerMetadata {
  readonly kind: "cli" | "desktop";
  readonly id: string;
  readonly protocolVersion: number;
}

export interface ConsoleHealth {
  readonly ok: true;
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly portMode: "dynamic" | "static";
  readonly requestedPort: number | null;
  readonly effectivePort: number;
  readonly portHonored: boolean;
  readonly endpoint: string;
  readonly startedAt: number;
  readonly version: string;
  readonly channel?: "stable" | "local";
  readonly owner?: ConsoleOwnerMetadata;
  readonly workspaceCount: number;
  /** The lifecycle contract wire revision (`CONSOLE_LIFECYCLE_WIRE`). A Console that omits it predates the contract (wire 0). */
  readonly lifecycleWire?: number;
  /** The token-authenticated stop request revision (`CONSOLE_STOP_REQUEST_REVISION`). Absence predates the route. */
  readonly stopRequest?: number;
}

export interface ConsoleObserverStatus extends ConsoleUpdateStatus {
  /** 이 콘솔이 스스로를 부르는 이름. 액세스 링크의 label과 같은 값이라 양쪽에서 같게 읽힌다. */
  readonly name: string;
  readonly workspaces: number;
  readonly version: string;
  readonly channel: "stable" | "local" | "unknown";
  readonly port: number;
  readonly portMode: "dynamic" | "static";
  readonly requestedPort: number | null;
  readonly effectivePort: number;
  readonly portHonored: boolean;
}

export interface ConsoleTheaterFolderListEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "dir";
  readonly accessible: boolean;
}

export interface ConsoleTheaterFolderListResponse {
  readonly path: string;
  readonly parentPath: string | null;
  readonly roots: readonly string[];
  readonly entries: readonly ConsoleTheaterFolderListEntry[];
  readonly truncated?: true;
}

export type { ConsoleUpdateApplyAcceptedResponse, ConsoleUpdateApplyError, ConsoleUpdateProgressResponse } from "@fleet-console/protocol/features/updates/shared/contract";

// 브라우저로 나가는 General 설정 DTO. console-settings.ts의 ConsoleSettingsData에서
// 내부 격리 키(version)를 제외하고 flat으로 변환해 표면화한다.

export interface RemotePortState {
  readonly mode: "auto" | "custom";
  readonly value: number;
}

export interface RemoteAccessState {
  readonly enabled: boolean;
  readonly publicEndpointEnabled: boolean;
  readonly listenAddress: string;
  readonly advertisedHost: string;
  readonly listenPort: RemotePortState;
  readonly advertisedPort: RemotePortState;
  readonly acknowledgment: {
    readonly version: 1;
    readonly listenAddress: string;
    readonly listenPort: number;
    readonly advertisedHost: string;
    readonly advertisedPort: number;
  } | null;
}

export interface GlobalSettingsState {
  readonly consolePortMode: "dynamic" | "static";
  readonly consoleStaticPort: number | null;
  readonly language: "auto" | "en" | "ko";
  /** 원격 리스너로 들어온 요청에는 실리지 않는다 — 이 섹션은 소유자 것이다. */
  readonly remoteAccess?: RemoteAccessState;
  readonly seenFeatureTours: readonly string[];
  readonly theme: ConsoleThemeId;
  /** 사이드바에서 Objective 을 더블클릭해야 여는지 — 켜면 한 번 클릭은 선택만 한다. 기본은 꺼짐. */
  readonly sideBarDoubleClickOpen: boolean;
  /** 움직임 단계(절약·기본·부드럽게). 기본은 `default`다. */
  readonly motion: ConsoleMotionLevel;
  /** 구앱 호환용 파생 필드 — `motion === "light"`. */
  readonly lightMotion: boolean;
  /** 3D 플러시 아바타 솜결 강도(0–1.5). 기본은 1.05다. */
  readonly avatarFuzz: number;
  /** 좌측 사이드바 지휘관 3D 아바타 표시 여부. 기본은 켜짐이다. */
  readonly sidebarCommanderAvatar: boolean;
  /** 좌측 사이드바에서 지휘관 목록 숨김 여부. 기본은 꺼짐이다. */
  readonly sidebarHideCommanders: boolean;
  /** 데스크톱 사령관 대화의 폭(기본·적응형·760). 기본은 `full`이다. */
  readonly commodoreChatWidth: CommodoreChatWidth;
  /** 구앱 호환용 파생 필드 — `motion !== "smooth"`. */
  readonly lowerUnfocusedFrameRate: boolean;
  /** TaskForce 사령관 말풍선 테두리를 이름 색으로 그릴지 — 기본은 꺼짐. */
  readonly taskforceBubbleColor: boolean;
  readonly uiFont: UiFontSettings;
  readonly fonts: ConsoleFontSettings;
  /** 실험 기능과 모델 좌석 — 항상 실린다(기본은 전부 꺼짐). */
  readonly experiments: ConsoleExperimentSettings;
  /** 사용자가 바꾼 단축키만(명령 id → 조합 목록). 항상 실리며 빈 객체는 전부 기본값이다. */
  readonly shortcuts: ShortcutBindings;
  /** 보관 Objective 자동 정리 일수(1–365 정수). null 은 꺼짐이고, 구응답의 누락·허용 밖도 꺼짐으로 읽는다. */
  readonly archiveRetentionDays: number | null;
}

export interface GlobalSettingsMutationResult {
  readonly state: GlobalSettingsState;
}
