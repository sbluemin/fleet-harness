import type { TheaterInboxSectionDescriptor } from "../../commodore/shared/theater-inbox.js";
import type { PaneDescriptor } from "./pane.js";
import type { RailEntryDescriptor } from "./rail.js";
import type { NotificationKindDescriptor } from "../../execution/shared/notifications.js";
import type { SettingsSectionDescriptor } from "../../settings/shared/types.js";
import type { ObjectiveKindDescriptor } from "../../execution/shared/client-contract.js";
import type { SidebarTopEntryDescriptor, StageViewDescriptor, ComposerTopEntryDescriptor, PersistentComponentDescriptor, TheaterContribution } from "./surface-contracts.js";
import type { ConversationSurfaceDescriptor } from "./conversation-surfaces.js";
import type { ObjectiveClusterSource } from "../../objectives/shared/objective-clusters.js";
export interface ClientFeatureDescriptor {
  readonly id: string | null;
  readonly objectiveRecordKinds?: readonly ObjectiveKindDescriptor[];
  readonly settingsSections?: readonly SettingsSectionDescriptor[];
  readonly notificationKinds?: readonly NotificationKindDescriptor[];
  /** 오른쪽 패널과 폰의 진입점. 무엇을 여는지는 `panes`가 말한다. */
  readonly railEntries?: readonly RailEntryDescriptor[];
  /** 엔트리가 이름으로 가리키는 본문. */
  readonly panes?: readonly PaneDescriptor[];
  /** 사이드바 맨 위 「목표」 행 바로 아래의 고정 진입 항목. */
  readonly sidebarTopEntries?: readonly SidebarTopEntryDescriptor[];
  /** 좌측 내비 오른쪽 메인 스테이지를 단독으로 차지하는 기능 화면(예: 플러그인 허브). */
  readonly stageViews?: readonly StageViewDescriptor[];
  /** 사령관·목표 그룹 대화가 명시적으로 여는 컴포저 위 한 줄 오른쪽의 요약 칸(데스크톱). */
  readonly composerTopEntries?: readonly ComposerTopEntryDescriptor[];
  /**
   * Theater 하나에 딸린 플러그인의 자리 — 사이드바 Theater 머리의 표식·이름 물결·머리가 여는 Inbox 칸, 머리 바로 아래 줄, Theater 동작(우클릭) 메뉴의 항목.
   *
   * Theater 머리와 메뉴는 코어가 소유하지만, Theater 단위로 도는 플러그인의 상태(예: 그 Theater 를 운영하는 세션)는
   * 플러그인이 안다. 호스트는 자리·순서·접힘·메뉴의 키보드 이동만 소유하고 본문은 플러그인이 그린다.
   */
  readonly theaterContributions?: readonly TheaterContribution[];
  /**
   * Theater Inbox 의 섹션 — Theater 하나의 시트에서 호스트의 「Theater 설정」 곁에 서는 플러그인 소유 칸 묶음.
   * 시트 틀·주소·목록·키보드·포커스 복귀는 호스트가 소유하고, 섹션은 제목·칸·본문만 준다. id 는 `<pluginId>:<id>` 로 붙는다.
   */
  readonly theaterInboxSections?: readonly TheaterInboxSectionDescriptor[];
  /**
   * 한 실행 구조에 묶인 Objective 들 — 뿌리(조율자) 하나와 선후 관계를 가진 구성원(단계)들.
   *
   * 그룹은 사람이 정리하는 목록이고, 묶음은 플러그인이 아는 실행 구조다. 호스트는 관계·라벨·진행만 받아 뿌리의
   * 캡션에 진척도 띠(와 단계 목록), 뿌리 패널 본문에 구성원 세션으로 바꿔 보는 노드 줄(「N 노드」, N 은 members
   * 선언 순서의 자리)을 그린다. 묶음은 그리기만 한다 — 구성원이 목록 표면에 서지 않게 하는 것은 코어의 부모 `sessions`
   * 저장 관계이고, 진행의 진실은 플러그인 쪽에 남는다.
   * `get()` 은 바뀌지 않았으면 같은 참조를 돌려줘야 한다(useSyncExternalStore).
   */
  readonly objectiveRecordClusters?: ObjectiveClusterSource;
  /**
   * 콘솔이 살아 있는 동안 호스트가 계속 마운트해 두는 화면 없는 기여.
   *
   * rail 패널도 확대 표면도 열려 있을 때만 마운트되므로, 주소 동기화처럼 "열려 있지
   * 않아도 돌아야 하는" React 로직은 설 자리가 없다. 그런 로직을 어느 화면 안에 얹으면
   * 그 화면이 닫히는 순간 조용히 멈춘다.
   *
   * 호스트는 이 기여를 라우팅 위에서 마운트하므로 훅이 주소 변화에 반응할 수 있고,
   * 아무것도 그리지 않는 것이 정상이다(`null` 반환).
   */
  readonly persistentComponents?: readonly PersistentComponentDescriptor[];
  /**
   * 대화 중심 화면(실험 기능)의 가운데 칸에 서는 플러그인 대화 — Objective 대신 플러그인이 소유한 대화(예: 사령관)를
   * 세운다. 호스트는 칸의 자리·머리 pill·오른쪽 패널 앞 묶음의 탭 자리를 소유하고, 본문과 탭 본문은 플러그인이 그린다.
   * 여는 것은 `ctx.conversation.open(id)` 이다. 대화 중심 화면이 꺼져 있으면 호스트는 이 기여를 읽지 않는다.
   */
  readonly conversationSurfaces?: readonly ConversationSurfaceDescriptor[];
}
