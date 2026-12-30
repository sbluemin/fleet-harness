/**
 * Who started what the screen is doing: the person, or an agent that uses the Console (`features/console-use`).
 *
 * The browser marks every event a person makes as trusted and every event a script makes as not, so the two never need to
 * be guessed apart while an event is being handled. The actor is read when a request is made. Work that continues after a
 * wait is no longer inside its event, so a person-only action that waits first keeps the actor it began with
 * (`keepActor`). What is left is judged against the agent: while one of its actions is unsettled, an unexplained request
 * is the agent's, and Core refuses it where only the person may go.
 */
import { ACTOR_HEADER, AGENT_ACTOR, PERSON_ONLY_ERROR } from "@fleet-console/protocol/features/console-use/shared/contract";

export type Actor = "person" | "agent";
export type ActorInit = RequestInit & { readonly actor?: Actor };

/** Pressing, typing and touching. Moving the pointer or scrolling starts nothing. */
export const PERSON_EVENTS = ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "contextmenu", "touchstart", "touchend", "keydown", "keyup", "beforeinput", "input", "change", "paste", "drop"] as const;
const personEvents: ReadonlySet<string> = new Set(PERSON_EVENTS);

/** A save that waits for typing to end leaves after its action looks settled. */
const LINGER_MS = 1_000;

let dispatching = 0;
let unsettled = 0;
let last: Actor = "person";

export function currentActor(): Actor {
  if (dispatching > 0) return "agent";
  const event = typeof window === "undefined" ? undefined : window.event;
  if (event?.isTrusted && personEvents.has(event.type)) return "person";
  return unsettled > 0 ? "agent" : last;
}

/** Bind a request made later to whoever started this. Call it before the first wait. */
export function keepActor(): (init?: RequestInit) => ActorInit {
  const actor = currentActor();
  return (init) => ({ ...init, actor });
}

/** Marks the agent's requests. A request the person started goes out as it always did. */
export function withActor(input: ActorInit | undefined): RequestInit | undefined {
  const { actor = currentActor(), ...init } = input ?? {};
  if (actor === "person") return input && Object.keys(init).length ? init : undefined;
  const headers = new Headers(init.headers);
  headers.set(ACTOR_HEADER, AGENT_ACTOR);
  return { ...init, headers };
}

/** Requests of the agent that have no answer yet. An action is done when the screen has what it asked for. */
let pending = 0;
let refusals = 0;
export const pendingAgentRequests = (): number => pending;
/** How many times Core kept something for the person. The screen may have offered a control it did not mark. */
export const personOnlyRefusals = (): number => refusals;
export async function followRequest(init: RequestInit | undefined, request: Promise<Response>): Promise<Response> {
  if (new Headers(init?.headers).get(ACTOR_HEADER) !== AGENT_ACTOR) return request;
  pending += 1;
  try {
    const response = await request;
    if (response.status === 403 && (await response.clone().json().catch(() => null) as { readonly error?: unknown } | null)?.error === PERSON_ONLY_ERROR) refusals += 1;
    return response;
  } finally { pending -= 1; }
}

/** True inside `dispatch`: what the browser fires now, trusted or not, comes from the agent's event. */
export const isAgentActing = (): boolean => dispatching > 0;
/** The person pressed, typed or touched somewhere on this screen. */
export function notePerson(): void { last = "person"; }

/** One action of the agent. Everything `dispatch` runs is the agent's; `settle` when its effects have come to rest. */
export function beginAgentAction(): { dispatch<T>(run: () => T): T; settle(): void } {
  let open = true;
  unsettled += 1;
  last = "agent";
  return {
    dispatch(run) {
      dispatching += 1;
      try { return run(); } finally { dispatching -= 1; }
    },
    settle() {
      if (!open) return;
      open = false;
      setTimeout(() => { unsettled -= 1; }, LINGER_MS);
    },
  };
}
