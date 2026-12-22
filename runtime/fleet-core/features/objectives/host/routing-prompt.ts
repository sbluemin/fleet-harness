import type { Objective, ObjectiveMember } from "@fleet-console/protocol/features/objectives/shared/types";

/**
 * 구성원 하나의 라우팅 판단에 건넬 프롬프트.
 *
 * 모델 호스트는 목표를 모른다 — 이 문자열이 그 구성원의 일 전부다. 구역은 고정 순서이고, 비어 있는 선택 구역은 뺀다.
 * 전체는 {@link MEMBER_ROUTING_PROMPT_MAX} 자를 넘지 않으며, 넘는 부분은 맨 끝의 목표 노트만 자른다.
 */

/** `routing-assign` 항목 prompt 상한과 같다. */
export const MEMBER_ROUTING_PROMPT_MAX = 16_384;
/** `routing-assign` 한 요청의 항목 수·prompt 합계 상한과 같다. */
export const ROUTING_ASSIGN_MAX_ITEMS = 20;
export const ROUTING_ASSIGN_MAX_PROMPT_SUM = 131_072;

const oneLine = (value: string): string => value.replace(/[\r\n]+/g, " ").trim();

/** UTF-16 코드 단위로 자른다. 서로게이트 쌍 한가운데서는 한 단위 앞에서 멈춘다. */
const clip = (value: string, max: number): string => {
  if (max <= 0 || value.length === 0) return "";
  if (value.length <= max) return value;
  const split = value.charCodeAt(max - 1);
  const end = split >= 0xd800 && split <= 0xdbff ? max - 1 : max;
  return end > 0 ? value.slice(0, end) : "";
};

export function memberRoutingPrompt(objective: Objective, member: ObjectiveMember, max: number = MEMBER_ROUTING_PROMPT_MAX): string {
  const limit = Math.min(max, MEMBER_ROUTING_PROMPT_MAX);
  const sections = [`Objective: ${oneLine(objective.title)}`, `Role: ${oneLine(member.role)}`];
  const brief = member.brief ? oneLine(member.brief) : "";
  if (brief) sections.push(`Brief: ${brief}`);
  // 옛 저장값의 제안은 참고 정보로만 유지한다 — 새로 고른 모델은 launch에 저장돼 이 라우팅을 거치지 않는다.
  if (member.proposal) sections.push(`Commander's proposed model: ${oneLine(member.proposal.model)}${member.proposal.effort ? ` (effort ${oneLine(member.proposal.effort)})` : ""}`);
  const missions = objective.missions
    .filter((mission) => !mission.done && mission.member === member.id)
    .map((mission) => oneLine(mission.text))
    .filter((text) => text.length > 0);
  if (missions.length > 0) sections.push(`Assigned missions:\n${missions.join("\n")}`);
  const criteria = objective.criteria.map((criterion) => oneLine(criterion.text)).filter((text) => text.length > 0);
  if (criteria.length > 0) sections.push(`Success criteria:\n${criteria.join("\n")}`);

  const head = sections.join("\n\n");
  const note = objective.note.trim();
  // 노트를 뺀 앞부분만으로 상한을 넘는 드문 경우도 요청이 거절되지 않도록 끝을 자른다.
  if (!note || head.length >= limit) return clip(head, limit);
  const gap = "\n\n";
  const label = "Objective note:\n";
  const room = limit - head.length - gap.length - label.length;
  const body = clip(note, room);
  return body ? `${head}${gap}${label}${body}` : head;
}

/** 지휘관 라우팅에 붙는 고정 역할 한 줄. 내용이 아니라 역할 맥락이다. */
export const COMMANDER_ROUTING_ROLE = "Role: Commander — plans the lineup, delegates to members, integrates results, and stays for later rounds.";
/** 구성원이 없는 목표의 지휘관 — 이 모델이 모든 일을 한다. */
export const SOLO_COMMANDER_ROUTING_ROLE = "Role: Commander — plans and carries out the whole objective alone, with subagents on the same model, and stays for later rounds.";

/**
 * 지휘관 첫 기동의 라우팅 판단에 건넬 프롬프트.
 *
 * 그 시점에는 임무·기준·구성원이 아직 없다. 목표 제목, 브리핑(노트), 고정 역할 한 줄만 담는다.
 * 상한은 구성원 prompt 와 같고, 넘는 부분은 노트만 자른다.
 */
export function commanderRoutingPrompt(objective: Pick<Objective, "title" | "note" | "executionMode">, max: number = MEMBER_ROUTING_PROMPT_MAX): string {
  const limit = Math.min(Math.max(0, max), MEMBER_ROUTING_PROMPT_MAX);
  const title = `Objective: ${oneLine(objective.title)}`;
  const role = objective.executionMode === "solo" ? SOLO_COMMANDER_ROUTING_ROLE : COMMANDER_ROUTING_ROLE;
  const gap = "\n\n";
  const tail = `${gap}${role}`;
  const note = objective.note.trim();
  if (!note) return clip(`${title}${tail}`, limit);
  const label = "Objective note:\n";
  const fixed = title.length + gap.length + label.length + tail.length;
  if (fixed >= limit) return clip(`${title}${gap}${label}${note}${tail}`, limit);
  const body = clip(note, limit - fixed);
  return body ? `${title}${gap}${label}${body}${tail}` : `${title}${tail}`;
}
