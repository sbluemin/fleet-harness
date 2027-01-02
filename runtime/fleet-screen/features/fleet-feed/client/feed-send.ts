import { answerableMachines, fleetCommodores, findFleetObjective } from "../../../core/client/src/integration/fleet-read.js";
import { serverOfObjective } from "../../../core/client/src/integration/fleet-machines.js";
import { readAdmiralSnapshot, sendAdmiralMessage } from "../../admiral/client/admiral-state.js";
import { actionFailureWord } from "../../commodore/client/commodore-chat.js";
import { messageCommodore } from "../../commodore/client/commodore-state.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import { objectiveConversationActions } from "../../objectives/client/conversation-actions.js";
import { worldCommodoreActorId } from "../../the-world/shared/world-actor-identity.js";
import type { FleetFeedTarget } from "../shared/call.js";
import { feedErrorWords } from "./feed-project.js";
import { feedText } from "./i18n.js";

export interface FleetFeedDelivery {
  readonly target: FleetFeedTarget;
  readonly name: string;
  readonly ok: boolean;
  readonly error?: string;
  /** 보낸 말이 전체 채팅에 서는 줄. 접수할 때 알려 주지 않는 상대에게는 없다. */
  readonly entry?: { readonly id: string; readonly at: number };
}

/** 모두를 불렀을 때 듣는 사령관들. 연결이 끊긴 머신의 사령관은 뺀다. */
function everyone(): readonly { readonly commodoreId: string; readonly name: string }[] {
  const reach = new Set(answerableMachines());
  return fleetCommodores.get().filter(({ server }) => reach.has(server))
    .map(({ item }) => ({ commodoreId: item.commodoreId, name: item.alias || item.label || item.commodoreId.slice(0, 8) }));
}

/**
 * 저마다의 대화와 같은 길로 보낸다. 지휘관과 구성원에게는 목표의 대화와 같은 길(`/objectives/commander/message`)을 써서, 구성원에게 한 말을
 * 지휘관도 함께 안다. 한 사람에게 닿지 못해도 나머지에게는 보내고, 닿지 못한 사람을 돌려준다.
 */
export async function sendFleetFeed(targets: readonly FleetFeedTarget[], text: string, language: "en" | "ko"): Promise<readonly FleetFeedDelivery[]> {
  const words = (error: unknown): string => actionFailureWord(getCommodoreT(language), error);
  const attempt = async (target: FleetFeedTarget, name: string, run: () => Promise<FleetFeedDelivery["entry"]>): Promise<FleetFeedDelivery> => {
    try { const entry = await run(); return { target, name, ok: true, ...(entry ? { entry } : {}) }; }
    catch (error) { return { target, name, ok: false, error: words(error) }; }
  };
  const toCommodore = async (commodoreId: string): Promise<FleetFeedDelivery["entry"]> => {
    const receipt = await messageCommodore(commodoreId, text);
    return receipt && { id: `${worldCommodoreActorId(commodoreId)}:seq:${receipt.entryId.slice(1)}`, at: receipt.at };
  };
  const jobs = targets.flatMap((target): readonly (() => Promise<FleetFeedDelivery>)[] => {
    if (target.kind === "everyone") {
      return everyone().map((one) => () => attempt({ kind: "commodore", ...one }, one.name, () => toCommodore(one.commodoreId)));
    }
    if (target.kind === "commodore") return [() => attempt(target, target.name, () => toCommodore(target.commodoreId))];
    if (target.kind === "admiral") {
      const name = feedText(language)("sectionAdmiral");
      return [async () => {
        let seq: number | undefined;
        const ok = await sendAdmiralMessage(text, language, { onAccepted: (accepted) => { seq = accepted; } });
        const { error } = readAdmiralSnapshot();
        return { target, name, ok, ...(seq === undefined ? {} : { entry: { id: `admiral:seq:${seq}`, at: Date.now() } }), ...(ok ? {} : { error: feedErrorWords(error ?? "admiral_disabled", null, language) ?? "" }) };
      }];
    }
    return [() => attempt(target, target.name, async () => {
      const row = findFleetObjective(target.objectiveId);
      if (!row) throw new Error("unknown_objective");
      await objectiveConversationActions(row.item, serverOfObjective(target.objectiveId) ?? row.server)
        .send(target.memberId ? { kind: "member", objectiveId: target.memberId } : { kind: "commander" }, text);
      return undefined;
    })];
  });
  return Promise.all(jobs.map((job) => job()));
}
