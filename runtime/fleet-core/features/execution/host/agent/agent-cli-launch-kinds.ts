// Objective 생성 메뉴용 Agent CLI 목록: 설치(available)·로그인(signedIn) 상태를 결합해(combineAgentCliLaunchMetadata)
// 런치 종류(buildAgentCliLaunchKinds)로 옮긴다.
//
// 정책을 새로 만들지 않고 기존 SSoT만 합친다: 설치 여부는 cliCommand(바이너리) 기준 탐지 결과로 판정한다.
// available/signedIn은 불린만 노출하며 경로·버전·providerId는 싣지 않는다(Token Boundary).
// IO(탐지)는 호출자가 수행하고, 결합 함수는 환경에 의존하지 않는 deterministic 단위 테스트가 가능하다.

import type { ObjectiveLaunchKind, ObjectiveLaunchVariantGroup } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { AgentCliId } from "@fleet-console/agent-runtime/fleet";
import { catalogModelRuntime, type CatalogModelRuntime, type ProviderStatusMap } from "@fleet-console/models";

import { buildModelRoster, buildRosterFallbackGroup } from "../../../models/host/model-roster.js";

export { EFFORT_LABELS } from "../../../models/host/model-roster.js";

export interface AgentCliLaunchMetadata {
  readonly id: AgentCliId;
  readonly label: string;
  readonly available: boolean;
  readonly signedIn: boolean;
}

export interface AgentCliInstallStatus {
  // 탐지 단위인 바이너리 명령(cliCommand): claude.
  readonly id: string;
  readonly available: boolean;
}

export interface AgentRuntimeLaunchAvailability {
  /** 설치된 Antigravity CLI(`agy`) 가용 여부. 생략하면 기존 단일 Claude 종류만 반환한다. */
  readonly antigravity?: boolean;
  /** 설치된 Codex CLI(`codex`) 가용 여부. 생략하면 Codex 종류를 따로 세우지 않는다. */
  readonly codex?: boolean;
}

/** Claude 밖 런타임마다 따로 세우는 런치 종류. 순서가 메뉴 순서다. */
const SEPARATE_RUNTIMES: readonly { readonly id: "antigravity" | "codex"; readonly title: string }[] = [
  { id: "antigravity", title: "Antigravity" },
  { id: "codex", title: "Codex" },
];

export function combineAgentCliLaunchMetadata(
  metadata: readonly { readonly id: AgentCliId; readonly label: string }[],
  installStatuses: readonly AgentCliInstallStatus[],
): AgentCliLaunchMetadata[] {
  const availableByCommand = new Map(installStatuses.map((entry) => [entry.id, entry.available]));
  return metadata.map((meta) => ({
    id: meta.id,
    label: meta.label,
    available: availableByCommand.get(resolveCliCommand(meta.id)) ?? false,
    signedIn: true,
  }));
}

const LAUNCH_CLI_COMMAND = "claude";

function resolveCliCommand(_id: AgentCliId): string {
  return LAUNCH_CLI_COMMAND;
}

export function buildAgentCliLaunchKinds(
  metadata: readonly AgentCliLaunchMetadata[],
  objectiveRecordType: string,
  statuses?: ProviderStatusMap,
  runtimes?: AgentRuntimeLaunchAvailability,
): ObjectiveLaunchKind[] {
  const roster = buildModelRoster("launch", statuses);
  const splitByRuntime = runtimes?.antigravity !== undefined || runtimes?.codex !== undefined;
  const claudeGroups = splitByRuntime ? filterRosterByRuntime(roster, "claude") : roster;
  const separate = SEPARATE_RUNTIMES.flatMap((runtime) => {
    const available = runtimes?.[runtime.id];
    return available === undefined ? [] : [{ ...runtime, available, groups: filterRosterByRuntime(roster, runtime.id) }];
  });
  // 다른 런타임으로 고를 모델이 있으면, Claude 쪽이 비었다는 것은 Claude 공급자 로그인이 없다는 뜻이다.
  const otherRuntimeReady = separate.some((runtime) => runtime.available && runtime.groups.length > 0);
  const kinds: ObjectiveLaunchKind[] = metadata.map((cli) => {
    const disabledReason = resolveDisabledReason(cli);
    if (disabledReason) {
      return {
        id: cli.id,
        type: objectiveRecordType,
        title: cli.label,
        disabled: true,
        disabledReason,
      };
    }
    if (cli.id !== "claude") {
      return {
        id: cli.id,
        type: objectiveRecordType,
        title: cli.label,
      };
    }
    if (claudeGroups.length > 0) {
      return {
        id: cli.id,
        type: objectiveRecordType,
        title: cli.label,
        variants: claudeGroups,
      };
    }
    if (otherRuntimeReady) {
      return {
        id: cli.id,
        type: objectiveRecordType,
        title: cli.label,
        disabled: true,
        disabledReason: "Sign in required",
      };
    }
    return {
      id: cli.id,
      type: objectiveRecordType,
      title: cli.label,
      variants: [buildRosterFallbackGroup()],
    };
  });

  for (const runtime of separate) {
    if (!runtime.available) {
      kinds.push({ id: runtime.id, type: objectiveRecordType, title: runtime.title, disabled: true, disabledReason: "Not installed" });
    } else if (runtime.groups.length === 0) {
      kinds.push({ id: runtime.id, type: objectiveRecordType, title: runtime.title, disabled: true, disabledReason: "Sign in required" });
    } else {
      kinds.push({ id: runtime.id, type: objectiveRecordType, title: runtime.title, variants: runtime.groups });
    }
  }

  return kinds;
}

function filterRosterByRuntime(
  roster: readonly ObjectiveLaunchVariantGroup[],
  runtime: CatalogModelRuntime,
): readonly ObjectiveLaunchVariantGroup[] {
  return roster.flatMap((group) => {
    const rows = group.rows.filter((row) => catalogModelRuntime(row.launch.model ?? row.id) === runtime);
    return rows.length > 0 ? [{ ...group, rows }] : [];
  });
}

function resolveDisabledReason(cli: AgentCliLaunchMetadata): string | undefined {
  if (!cli.available) return "Not installed";
  if (!cli.signedIn) return "Sign in required";
  return undefined;
}
