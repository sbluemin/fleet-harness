import { clampRosterEffort, canonicalModelId, isAgentEffort, rosterRowEfforts } from "@fleet-console/protocol/features/models/shared/models";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";

import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { setAdmiralCoordinates } from "../../../admiral/client/admiral-state.js";
import { setMongleLook } from "../../../commodore/client/avatars/avatar-events.js";
import { refreshCommodoreList } from "../../../commodore/client/commodore-list.js";
import { messageCommodore, retryCommodore, setCommodoreCoordinates } from "../../../commodore/client/commodore-state.js";
import { addCommodoreTheaterFromPath, createCommodore } from "../../../commodore/client/theaters-api.js";
import { launchProviderFromGroupId } from "../../../models/client/components/launch-provider-glyphs.js";
import { fetchModelRoster } from "../../../models/client/model-roster-store.js";
import type { StartProvider } from "./start-progress.js";

/** 고른 AI의 모델 목록이 아직 오지 않았다. 잠시 뒤 다시 하면 된다. */
export class StartModelUnavailableError extends Error {}

const ROSTER_ATTEMPTS = 6;
const ROSTER_RETRY_MS = 1_000;

/** 이름과 얼굴로 첫 사령관을 만든다. */
export async function createStartCommodore(name: string, base: number, server: ServerStore | null): Promise<string> {
  const { commodoreId } = await createCommodore({ alias: name }, undefined, server);
  // 얼굴을 저장하지 못해도 사령관은 있다. 다시 만들지 않고 설정에서 바꿀 수 있게 둔다.
  await setMongleLook(commodoreAvatarKey(commodoreId), base, null, server).catch(() => false);
  await refreshCommodoreList(server).catch(() => undefined);
  return commodoreId;
}

/**
 * 제독과 첫 사령관이 방금 연결한 AI로 말하게 한다. 기본 모델은 Claude라서 다른 AI만 연결한 사람은 첫 답장을 받을 수 없다.
 * 로그인 직후에는 모델 목록이 조금 늦게 오므로 잠시 다시 읽는다.
 */
export async function assignStartProvider(provider: StartProvider | null, commodoreId: string, server: ServerStore | null): Promise<void> {
  if (provider === null) return;
  if (provider === "claude") {
    // 다른 AI로 실패한 뒤 돌아왔으면 그때 정한 모델을 걷고 기본값으로 되돌린다.
    await setCommodoreCoordinates(commodoreId, null, server);
    await setAdmiralCoordinates(null);
    return;
  }
  for (let attempt = 0; attempt < ROSTER_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, ROSTER_RETRY_MS));
    const roster = await fetchModelRoster("agent", server).catch(() => []);
    const row = roster.find((group) => launchProviderFromGroupId(group.id) === provider)?.rows[0];
    if (!row) continue;
    const effort = clampRosterEffort(rosterRowEfforts(row), "high");
    const coordinates = { model: canonicalModelId(row.launch.model ?? row.id), effort: isAgentEffort(effort) ? effort : "high" } as const;
    await setCommodoreCoordinates(commodoreId, coordinates, server);
    await setAdmiralCoordinates(coordinates);
    return;
  }
  throw new StartModelUnavailableError(provider);
}

export async function addStartFolder(commodoreId: string, path: string, server: ServerStore | null): Promise<void> {
  await addCommodoreTheaterFromPath(commodoreId, path, server);
  await refreshCommodoreList(server);
}

/** 실패한 첫 부탁을 새로 고른 AI로 다시 보낸다. 글은 대화에 남아 있는 그대로다. */
export const resendStartRequest = (commodoreId: string, server: ServerStore | null) => retryCommodore(commodoreId, server);

export const sendStartRequest = (commodoreId: string, text: string, server: ServerStore | null) =>
  messageCommodore(commodoreId, text, undefined, undefined, { server });
