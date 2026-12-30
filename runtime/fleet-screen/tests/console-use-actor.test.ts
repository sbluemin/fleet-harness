// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACTOR_HEADER, AGENT_ACTOR } from "@fleet-console/protocol/features/console-use/shared/contract";
import type * as ActorModule from "../connection/actor.js";
import type { SocketLike } from "../slots/index.js";

let actor: typeof ActorModule;
const isAgents = (init: RequestInit | undefined) => new Headers(init?.headers).get(ACTOR_HEADER) === AGENT_ACTOR;
/** jsdom cannot make a trusted event, so stand in for the one the browser is handling. */
function byPerson<T>(run: () => T): T {
  actor.notePerson();
  const event = vi.spyOn(window, "event", "get").mockReturnValue({ isTrusted: true, type: "keydown" } as Event);
  try { return run(); } finally { event.mockRestore(); }
}

beforeEach(async () => { vi.useFakeTimers(); vi.resetModules(); actor = await import("../connection/actor.js"); });
afterEach(() => { vi.useRealTimers(); });

it("never takes the person's press for the agent's, while an action of the agent is still going", async () => {
  const action = actor.beginAgentAction();
  action.dispatch(() => undefined);
  expect(isAgents(byPerson(() => actor.withActor({ method: "POST" })))).toBe(false);
  // The person's work goes on after a wait, with the agent acting again in between.
  const keep = byPerson(() => actor.keepActor());
  await Promise.resolve();
  actor.beginAgentAction().dispatch(() => undefined);
  expect(isAgents(actor.withActor(keep({ method: "POST" })))).toBe(false);
});

it("never takes the agent's late request for the person's, after the person pressed something", async () => {
  const action = actor.beginAgentAction();
  const keep = action.dispatch(() => actor.keepActor());
  expect(isAgents(action.dispatch(() => actor.withActor(undefined)))).toBe(true);
  byPerson(() => undefined);
  expect(isAgents(actor.withActor({ method: "POST" }))).toBe(true);
  action.settle();
  expect(isAgents(actor.withActor({ method: "POST" }))).toBe(true);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(isAgents(actor.withActor(keep({ method: "POST" })))).toBe(true);
  // Nothing of the agent is left, and the person was the last to act.
  expect(isAgents(actor.withActor({ method: "POST" }))).toBe(false);
});

it("marks the agent's commands on the chat socket and leaves the person's alone", async () => {
  // The same module graph as `actor`, which is fresh for every test.
  const { createChatSocketSession } = await import("../features/execution/client/agent/chat/chat-store.js");
  const sent: Record<string, unknown>[] = [];
  const socket: SocketLike = { send: (data) => { sent.push(JSON.parse(data as string) as Record<string, unknown>); }, close: () => undefined, onmessage: null, onclose: null, onerror: null, readyState: 1 };
  const session = createChatSocketSession({ objectiveId: "o1", server: null, onConnection: () => undefined, onEvent: () => undefined, openSocket: async () => ({ socket, grant: {} }) });
  session.start();
  await vi.advanceTimersByTimeAsync(0);
  const answer = () => { session.send({ type: "answer", askId: "ask-1", approve: true }).catch(() => undefined); };
  const action = actor.beginAgentAction();
  action.dispatch(answer);
  byPerson(answer);
  expect(sent.map((command) => command.actor)).toEqual([AGENT_ACTOR, undefined]);
  session.dispose();
});
