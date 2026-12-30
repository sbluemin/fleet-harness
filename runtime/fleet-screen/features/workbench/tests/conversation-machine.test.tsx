// @vitest-environment jsdom

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";

import { ObjectiveBodyPool } from "../../../core/client/src/chrome/pane/objective-body-pool.js";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { focusObjective, getServerConsoleState, hydrateServerObjectiveRecords } from "../../../core/client/src/integration/store.js";
import type { ObjectiveRecord } from "../../../core/client/src/integration/types.js";
import { ConversationScope } from "../../../core/client/src/runtime/conversation-machine.js";
import { bindTestStorage, createFakeScreenSlots, createFakeServerConnection } from "../../../core/client/src/runtime/fake-slots.js";
import { bindFleet } from "../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { ScreenRuntimeProvider, type ScreenRuntimeValue } from "../../../core/client/src/runtime/screen-context.js";
import { bindScreenSlotsForTest } from "../../../core/client/src/runtime/screen-runtime.js";
import { createServerStoreRegistry } from "../../../core/client/src/runtime/server-store.js";
import { AGENT_OBJECTIVE_KIND } from "../../execution/shared/objective-kind.js";
import type { ObjectiveKindDescriptor } from "../../execution/shared/client-contract.js";
import { ConversationStage } from "../client/conversation/conversation-shell.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Range.prototype.getBoundingClientRect ??= () => new DOMRect(0, 0, 0, 0);

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

const record = (id: string, commodoreId: string): ObjectiveRecord =>
  ({ id, commodoreId, theaterId: `theater-${id}`, title: id, type: "agent", ts: { createdAt: 1, updatedAt: 1 } });

function Body({ objectiveId }: { readonly objectiveId: string }) {
  return <p data-testid="body">{`${useMachine()?.id}:${objectiveId}`}</p>;
}
const KINDS: readonly ObjectiveKindDescriptor[] = [{ ...AGENT_OBJECTIVE_KIND, title: "Agent", render: ({ objectiveId }) => <Body objectiveId={objectiveId} /> }];

// 대화만 그 머신으로 옮겨 가고, 머신이 끊기면 대화 칸에만 복구 카드가 서는지를 실제 대화 칸과 본문 풀로 본다.
it("moves only the conversation to another machine and recovers a dropped machine inside the stage", () => {
  const storage = bindTestStorage();
  cleanups.push(() => storage.unbind());
  const leadConn = createFakeServerConnection({ id: "srv-lead", kind: "home", label: "Mac", status: "open" });
  const otherConn = createFakeServerConnection({ id: "srv-ssh", kind: "remote", accessPath: "ssh", label: "build-box", status: "open", autoOpenOnReopen: false });
  const fake = createFakeScreenSlots({ connections: [leadConn, otherConn] });
  cleanups.push(bindScreenSlotsForTest(fake.slots));
  const servers = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: storage.storage });
  cleanups.push(() => servers.disposeAll());
  cleanups.push(bindFleet(servers));
  const lead = servers.get("srv-lead")!;
  const other = servers.get("srv-ssh")!;
  hydrateServerObjectiveRecords(lead, [record("obj-lead", "c-lead")]);
  hydrateServerObjectiveRecords(other, [record("obj-ssh", "c-ssh")]);

  let chromeMounts = 0;
  function Chrome() {
    useEffect(() => { chromeMounts += 1; }, []);
    return null;
  }
  function Stage() {
    return (
      <ConversationStage
        state={useConsoleState()}
        insets={{ top: 0, right: 0, bottom: 0, left: 0 }}
        language="en"
        objectiveRecordKinds={KINDS}
        onClose={() => {}}
        toolContext={{ language: "en", theme: "dark", theaterId: null, commodoreId: null } as unknown as Parameters<typeof ConversationStage>[0]["toolContext"]}
      />
    );
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  cleanups.push(() => { act(() => root.unmount()); host.remove(); });
  const runtime = { slots: fake.slots, storage: storage.storage, servers } as ScreenRuntimeValue;
  act(() => root.render(
    <ScreenRuntimeProvider value={runtime}>
      <ObjectiveBodyPool releaseParkedBodies objectiveRecordKinds={KINDS} defaultConfig={() => { throw new Error("parked bodies are released"); }}>
        <Chrome />
        <ConversationScope><Stage /></ConversationScope>
      </ObjectiveBodyPool>
    </ScreenRuntimeProvider>,
  ));
  const bodies = () => [...host.querySelectorAll('[data-testid="body"]')].map((node) => node.textContent);
  const card = () => host.querySelector(".screen-status-card h1")?.textContent ?? null;

  act(() => focusObjective("obj-lead"));
  expect(bodies()).toEqual(["srv-lead:obj-lead"]);
  act(() => focusObjective("obj-ssh"));
  expect(bodies()).toEqual(["srv-ssh:obj-ssh"]);
  expect(getServerConsoleState(lead).activeObjectiveId).toBeNull();
  expect(chromeMounts).toBe(1);

  act(() => otherConn.status.set("closed"));
  expect(bodies()).toEqual([]);
  expect(card()).toBe("build-box");
  act(() => focusObjective("obj-lead"));
  expect(card()).toBeNull();
  expect(bodies()).toEqual(["srv-lead:obj-lead"]);

  // 대표가 끊기면 화면 전체가 덮인다. 대화 칸은 카드를 겹쳐 세우지 않는다.
  act(() => focusObjective("obj-ssh"));
  expect(card()).toBe("build-box");
  act(() => leadConn.status.set("closed"));
  expect(card()).toBeNull();
});
