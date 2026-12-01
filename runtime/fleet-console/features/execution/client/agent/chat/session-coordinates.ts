/**
 * 이 채팅 세션이 무엇으로 도는가 — 모델과 강도.
 *
 * 좌표는 런치 때 Objective payload에 실린 값이고, 세션이 사는 동안 바뀌지 않는다: 모델·강도는
 * 턴이 아니라 세션이 소유하며, 바꾸는 길은 이 세션을 접고 새로 여는 것뿐이다. 그래서 이 값은
 * 컨트롤이 아니라 **사실**로 그려진다.
 *
 * 좌표가 payload에 없는 세션(구세대·미지정)은 서버가 자기 기본값으로 이어 간다. 그 규칙을 여기서
 * 복제하면 진실이 두 곳에 살고, 서버가 기본을 바꾸는 날 이 표식만 조용히 거짓말한다 — 그래서
 * 모델 이름을 추측하지 않고 "기본"이라고 말한다.
 */

import { fromAntigravityModelId } from "@fleet-console/ai-gateway/model-family";
import { launchProviderFromModelId, type LaunchProviderGlyphId } from "../../../../ai-gateway/client/components/launch-provider-glyphs.js";
import { prettyModelId, rosterCoordinateWords, rosterProviderOf } from "../../../../ai-gateway/client/components/model-coordinate-picker.js";
import { canonicalModelId, findRosterRow, type ModelRoster } from "../../../../ai-gateway/shared/models.js";

/** 게이트웨이 모델 id의 Console 접두. 표시에서는 벗긴다. */
const GATEWAY_MODEL_PREFIX = "claude-gateway--";

/**
 * 표시 어휘는 런치 메뉴와 같아야 한다 — 같은 세션을 두 표면이 다른 이름으로 부르면 사용자는
 * 자기가 고른 것과 지금 도는 것을 대조하지 못한다. 서버의 `agent-cli-launch-kinds.ts`가 원본이다.
 */
const NATIVE_MODEL_LABELS: Readonly<Record<string, string>> = {
  "fable[1m]": "Fable",
  "opus[1m]": "Opus",
  "sonnet[1m]": "Sonnet",
  "haiku[1m]": "Haiku",
  fable: "Fable",
  opus: "Opus",
  sonnet: "Sonnet",
  haiku: "Haiku",
};

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: "LOW",
  medium: "MED",
  high: "HIGH",
  xhigh: "XHIGH",
  max: "MAX",
};

export interface AgentChatSessionCoordinates {
  /** 표시용 모델 이름. payload에 좌표가 없으면 `null` — 부르는 쪽이 "기본"을 말한다. */
  readonly model: string | null;
  /** 표시용 강도. 지정되지 않았으면 `null` — 부르는 쪽이 "AUTO"를 말한다. */
  readonly effort: string | null;
  /** 사다리 단 그대로의 값. CSS가 티어를 이 값으로 가른다. */
  readonly effortLevel: string;
  /** 원문 좌표 — 툴팁이 축약하지 않은 사실을 보여 준다. */
  readonly title: string | null;
  /**
   * 이 세션을 실제로 돌린 공급자. 런치가 payload에 적어 둔 값이 먼저이고, 없으면 모델 id의
   * 게이트웨이 범위에서 읽는다 — 이름만으로는 같은 자리에 선 두 모델이 어디서 온 것인지
   * 말하지 못한다. 어느 쪽으로도 읽히지 않으면 `null`이고, 표식은 중립 마름모로 돌아간다.
   */
  readonly provider: LaunchProviderGlyphId | null;
}

/** payload의 `launchModel`을 표시 이름으로 옮긴다. 알 수 없는 게이트웨이 id는 접두만 벗긴다. */
function modelLabel(model: string): string {
  const acp = fromAntigravityModelId(model);
  if (acp !== undefined) return acp;
  const named = NATIVE_MODEL_LABELS[canonicalModelId(model)] ?? NATIVE_MODEL_LABELS[model];
  if (named) return named;
  const bare = model.startsWith(GATEWAY_MODEL_PREFIX) ? model.slice(GATEWAY_MODEL_PREFIX.length) : model;
  // 게이트웨이 id는 `<provider>--<model>` 범위형이다. 각인은 한 줄이므로 모델 쪽만 남긴다.
  const separator = bare.lastIndexOf("--");
  return separator < 0 ? bare : bare.slice(separator + 2);
}

function readPayloadString(payload: Record<string, unknown> | undefined, key: string): string | null {
  const value = payload?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function readAgentChatSessionCoordinates(
  payload: Record<string, unknown> | undefined,
): AgentChatSessionCoordinates {
  const session = payload?.session && typeof payload.session === "object" && !Array.isArray(payload.session)
    ? payload.session as Record<string, unknown>
    : undefined;
  const model = readPayloadString(session, "model");
  const effort = readPayloadString(session, "effort");
  return {
    model: model === null ? null : modelLabel(model),
    effort: effort === null ? null : EFFORT_LABELS[effort] ?? effort.toUpperCase(),
    effortLevel: effort ?? "auto",
    title: model === null && effort === null ? null : [model, effort].filter(Boolean).join(" · "),
    provider: launchProviderFromModelId(model),
  };
}

export interface SpeakerSessionCoordinate {
  readonly provider: LaunchProviderGlyphId | null;
  readonly model: string;
  readonly effort: string;
  readonly title: string;
}

/**
 * 대화 원장 하단의 지휘관·구성원 아바타/이름 오른쪽에 붙는 실제 실행 모델·강도.
 * 보드 예정값이나 기본 폴백은 쓰지 않고 `ObjectiveRecord.session`만 읽는다.
 * 모델을 모르면 null(생략), 강도 사다리가 없는 모델은 강도 빈 문자열, effort가 auto(생략)면 자동 표기를 쓴다.
 */
export function readSpeakerSessionCoordinate(
  record: Record<string, unknown> | undefined,
  roster: ModelRoster | null,
  autoLabel: string,
): SpeakerSessionCoordinate | null {
  const session = record?.session && typeof record.session === "object" && !Array.isArray(record.session)
    ? record.session as Record<string, unknown>
    : undefined;
  const rawModel = typeof session?.model === "string" && session.model.trim().length > 0 && session.model.trim() !== "default"
    ? session.model.trim()
    : null;
  if (!rawModel) return null;
  const rawEffort = typeof session?.effort === "string" && session.effort.trim().length > 0 && session.effort.trim() !== "auto"
    ? session.effort.trim()
    : null;
  const row = findRosterRow(roster, rawModel);
  const words = row
    ? rosterCoordinateWords(roster, { model: rawModel, ...(rawEffort ? { effort: rawEffort } : {}) }, autoLabel)
    : {
        model: NATIVE_MODEL_LABELS[canonicalModelId(rawModel)] ?? NATIVE_MODEL_LABELS[rawModel] ?? prettyModelId(rawModel),
        effort: rawEffort ? (EFFORT_LABELS[rawEffort] ?? rawEffort.toUpperCase()) : autoLabel,
      };
  return {
    provider: rosterProviderOf(roster, rawModel),
    model: words.model,
    effort: words.effort,
    title: rawEffort ? `${rawModel} · ${rawEffort}` : rawModel,
  };
}
