import { vi } from "vitest";

import * as objectivesHost from "../../features/objectives/host/index.js";
import { OBJECTIVES_LAUNCH_SOURCE } from "../../features/objectives/shared/records/launch-source.js";

interface ObjectiveRecordFixture {
  readonly commodoreId: string;
  readonly theaterId: string;
  readonly title: string;
  readonly id?: string;
}

/** 목표를 만드는 HTTP는 없다. 서버가 목표 기능에 넘긴 레코드 포트로 휴면 목표를 만든다. 서버를 띄우기 전에 부른다. */
export function captureObjectiveRecords() {
  const feature = vi.spyOn(objectivesHost, "createObjectivesFeature");
  return (input: ObjectiveRecordFixture) => feature.mock.calls.at(-1)![0].objectiveRecords.create({
    ...input, session: { harness: "claude-code" }, dormantBorn: true, launchedBy: OBJECTIVES_LAUNCH_SOURCE,
  } as never);
}
