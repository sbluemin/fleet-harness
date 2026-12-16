import { randomUUID } from "node:crypto";
import type { LoginStart, LoginState, LoginStatus } from "@fleet-console/protocol/features/models/shared/oauth";

export type { LoginStart, LoginState, LoginStatus };
export type LoginPage = Omit<LoginStart, "loginId">;
export interface LoginFlow {
  start(signal: AbortSignal): Promise<LoginPage>;
  wait(signal: AbortSignal): Promise<LoginStatus>;
}
interface Session {
  readonly id: string;
  readonly controller: AbortController;
  readonly started: Promise<LoginStart>;
  status: LoginStatus;
  expiresAt?: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** 진행 중인 흐름은 공급자당 하나다. CLI가 로그인 결과를 저장한다. */
export function createLoginSessions(deps: { readonly now?: () => number; readonly onSettled?: (status: LoginStatus) => void } = {}) {
  const now = deps.now ?? Date.now;
  const sessions = new Map<string, Session>();
  let disposed = false;
  function stop(session: Session, state: "cancelled" | "expired") {
    if (session.status.state !== "pending") return;
    session.status = { state };
    session.controller.abort();
    clearTimeout(session.timer);
  }
  async function run(session: Session, flow: LoginFlow) {
    const signal = session.controller.signal;
    try {
      const status = await flow.wait(signal);
      if (!signal.aborted) session.status = status;
    } catch {
      if (!signal.aborted) session.status = { state: "failed", message: "Sign-in failed. Please try again." };
    } finally {
      clearTimeout(session.timer);
      if (!disposed) deps.onSettled?.(session.status);
    }
  }
  return {
    start(provider: string, flow: LoginFlow): Promise<LoginStart> {
      if (disposed) return Promise.reject(new Error("Sign-in service closed"));
      const previous = sessions.get(provider);
      if (previous?.status.state === "pending") return previous.started;
      const controller = new AbortController();
      const session: Session = {
        id: randomUUID(), controller, status: { state: "pending" },
        started: Promise.resolve().then(async () => {
          const authorization = await flow.start(controller.signal);
          controller.signal.throwIfAborted();
          session.expiresAt = authorization.expiresAt;
          session.timer = setTimeout(() => stop(session, "expired"), Math.max(0, authorization.expiresAt - now()));
          session.timer.unref?.();
          void run(session, flow);
          return {
            loginId: session.id, userCode: authorization.userCode, verificationUri: authorization.verificationUri,
            ...(authorization.verificationUriComplete ? { verificationUriComplete: authorization.verificationUriComplete } : {}),
            ...(authorization.pasteSupported === undefined ? {} : { pasteSupported: authorization.pasteSupported }),
            expiresAt: authorization.expiresAt, interval: authorization.interval,
          };
        }).catch(() => {
          if (!controller.signal.aborted) { session.status = { state: "failed" }; controller.abort(); }
          throw new Error("Unable to start sign-in. Please try again.");
        }),
      };
      sessions.set(provider, session);
      return session.started;
    },
    status(loginId: string): LoginStatus | undefined {
      const session = [...sessions.values()].find((entry) => entry.id === loginId);
      if (session?.expiresAt !== undefined && session.expiresAt <= now()) stop(session, "expired");
      return session?.status;
    },
    cancel(loginId: string): LoginStatus | undefined {
      const session = [...sessions.values()].find((entry) => entry.id === loginId);
      if (session) stop(session, "cancelled");
      return session?.status;
    },
    cancelProvider(provider: string) {
      const session = sessions.get(provider);
      if (session) stop(session, "cancelled");
    },
    dispose() {
      disposed = true;
      for (const session of sessions.values()) stop(session, "cancelled");
      sessions.clear();
    },
  };
}
