/** 전체 채팅에서 부를 수 있는 상대. */
export type FleetFeedTarget =
  | { readonly kind: "everyone" }
  | { readonly kind: "admiral" }
  | { readonly kind: "commodore"; readonly commodoreId: string; readonly name: string }
  /** 지휘관이면 `memberId`가 없다. */
  | { readonly kind: "crew"; readonly objectiveId: string; readonly memberId?: string | undefined; readonly name: string };

export const fleetFeedTargetKey = (target: FleetFeedTarget): string => target.kind === "commodore" ? `commodore:${target.commodoreId}`
  : target.kind === "crew" ? `crew:${target.memberId ?? target.objectiveId}` : target.kind;

/** 모두를 부르는 말. 목록에서 고르지 않고 손으로 쓴 것도 알아듣는다. */
const EVERYONE = ["모두", "전체", "everyone", "all"] as const;

const squash = (text: string): string => text.toLowerCase().replace(/\s+/g, "");

/** 글머리에 손으로 쓴 `@이름`을 받는 이로 읽는다. 아는 이름이 아니면 글로 남긴다. */
export function readTypedCalls(
  text: string,
  people: readonly { readonly name: string; readonly target: FleetFeedTarget }[],
): { readonly targets: readonly FleetFeedTarget[]; readonly body: string } {
  const names = [
    ...people.map(({ name, target }) => ({ name, target })),
    ...EVERYONE.map((name) => ({ name, target: { kind: "everyone" } as const })),
  ].filter(({ name }) => name.trim()).sort((a, b) => b.name.length - a.name.length);
  const targets: FleetFeedTarget[] = [];
  let rest = text.trimStart();
  for (;;) {
    if (!rest.startsWith("@")) break;
    const after = rest.slice(1);
    const lower = after.toLowerCase();
    const hit = names.flatMap(({ name, target }) => [name.toLowerCase(), squash(name)].map((token) => ({ token, target })))
      .find(({ token }) => lower.startsWith(token) && (after.length === token.length || /[\s,]/.test(after[token.length]!)));
    if (!hit) break;
    targets.push(hit.target);
    rest = after.slice(hit.token.length).replace(/^[\s,]+/, "");
  }
  return { targets, body: rest.trim() };
}

/** 모두를 불렀으면 사령관을 따로 부른 것은 겹친다. 같은 사람은 한 번만 부른다. */
export function uniqueTargets(targets: readonly FleetFeedTarget[]): readonly FleetFeedTarget[] {
  const everyone = targets.some(({ kind }) => kind === "everyone");
  const seen = new Set<string>();
  return targets.filter((target) => {
    if (everyone && target.kind === "commodore") return false;
    const key = fleetFeedTargetKey(target);
    return seen.has(key) ? false : (seen.add(key), true);
  });
}
