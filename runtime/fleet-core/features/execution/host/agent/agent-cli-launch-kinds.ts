// Objective 생성 메뉴용 Agent CLI 목록: 설치(available)·로그인(signedIn) 상태를 결합해(combineAgentCliLaunchMetadata)
// 런치 종류(buildAgentCliLaunchKinds)로 옮긴다.
//
// 정책을 새로 만들지 않고 기존 SSoT만 합친다: 설치 여부는 cliCommand(바이너리) 기준 탐지 결과로 판정한다.
// available/signedIn은 불린만 노출하며 경로·버전·providerId는 싣지 않는다(Token Boundary).
// IO(탐지)는 호출자가 수행하고, 결합 함수는 환경에 의존하지 않는 deterministic 단위 테스트가 가능하다.

import type { ObjectiveLaunchKind, ObjectiveLaunchVariantGroup } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { AgentCliId } from "@fleet-console/agent-runtime/fleet";
import type { ProviderStatusMap } from "@fleet-console/ai-gateway";

import { buildModelRoster, buildRosterFallbackGroup } from "../../../ai-gateway/host/model-roster.js";

export { EFFORT_LABELS } from "../../../ai-gateway/host/model-roster.js";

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

// claude-gateway가 실행하는 바이너리는 claude 하나이므로 설치 판정도 claude를 따른다.
const LAUNCH_CLI_COMMAND = "claude";

function resolveCliCommand(_id: AgentCliId): string {
  return LAUNCH_CLI_COMMAND;
}

export function buildAgentCliLaunchKinds(
  metadata: readonly AgentCliLaunchMetadata[],
  objectiveRecordType: string,
  statuses?: ProviderStatusMap,
): ObjectiveLaunchKind[] {
  return metadata
    .map((cli) => {
      const disabledReason = resolveDisabledReason(cli);
      return {
        id: cli.id,
        type: objectiveRecordType,
        title: cli.label,
        ...(disabledReason
          ? { disabled: true, disabledReason }
          : cli.id === "claude"
            ? {
              variants: buildClaudeLaunchVariants(statuses),
            }
            : {}),
      };
    });
}

/**
 * Claude 종류의 런치 행은 모델 로스터의 launch 투영 그대로다 — 로그인된 공급자의 카탈로그 전체가
 * 새 세션·채팅 좌표·캔버스·Objectives 보드의 선택지다. 그 카탈로그가 비면(전부 로그아웃) 최후 폴백
 * (sonnet) 한 행의 폴백 띠만 서고, 표면은 그 띠를 폴백 표식으로 그린다.
 */
function buildClaudeLaunchVariants(statuses: ProviderStatusMap | undefined): readonly ObjectiveLaunchVariantGroup[] {
  const roster = buildModelRoster("launch", statuses);
  return roster.length > 0 ? roster : [buildRosterFallbackGroup()];
}

function resolveDisabledReason(cli: AgentCliLaunchMetadata): string | undefined {
  if (!cli.available) return "Not installed";
  if (!cli.signedIn) return "Sign in required";
  return undefined;
}
