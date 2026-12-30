import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStoreSnapshot } from "@fleet-console/ui/store";
import type { CliRuntimeItemDto } from "@fleet-console/protocol/features/models/shared/cli-runtimes";

import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { isCliRuntimeInProgress, useCliRuntimesCommands, useCliRuntimesLive, type CliRuntimeClientErrorCode } from "../../../models/client/cli-runtimes-store.js";
import { useCliAuth } from "../../../quota/client/cli-auth.js";
import { cancelLogin, getLoginStates, openExternal, resetLogin, startLogin, subscribeLogins, type LoginState } from "../../../quota/client/provider-login.js";
import { getQuotaApi, getQuotaSummarySnapshot, holdQuotaSummary, refreshAfterCliChange, subscribeQuotaApi, subscribeQuotaSummary } from "../../../quota/client/summary-store.js";
import { START_PROVIDERS, type StartProvider } from "./start-progress.js";

/**
 * AI 하나를 고르고, 없으면 설치하고, 로그인할 때까지의 진행.
 *
 * 설치와 로그인은 모델 화면과 같은 저장소와 경로를 쓴다. 여기서는 고른 공급자 하나의 지금 단계만 가려 낸다.
 */
export type StartConnectionPhase = "pick" | "install" | "login" | "connected";

/** 첫 부탁을 보낼 수 없는 상태. 구독이 없는 계정은 로그인돼 있어도 모델 호스트가 거절한다. */
const UNUSABLE: ReadonlySet<string> = new Set(["signed_out", "not_connected", "expired", "no_subscription"]);
const isInstalled = (item: CliRuntimeItemDto | undefined): boolean => item?.status === "installed" || item?.status === "update_available";

export interface StartConnection {
  readonly phase: StartConnectionPhase;
  readonly provider: StartProvider | null;
  /** 이미 설치하고 로그인해 둔 공급자. 아직 모르면 `undefined`, 없으면 `null`이다. */
  readonly ready: StartProvider | null | undefined;
  readonly runtime: CliRuntimeItemDto | undefined;
  readonly installError: CliRuntimeClientErrorCode | null;
  /** CLI에는 로그인돼 있지만 공급자가 이 계정을 받지 않는다. */
  readonly blocked: boolean;
  readonly login: LoginState;
  readonly api: ReturnType<typeof getQuotaApi>;
  readonly pick: (provider: StartProvider) => void;
  /** 이미 연결된 공급자로 바로 넘어간다. */
  readonly adopt: (provider: StartProvider) => void;
  readonly retryInstall: () => void;
  readonly recheck: () => void;
  readonly signIn: () => void;
  readonly openSignInPage: () => void;
  readonly reset: () => void;
}

const IDLE: LoginState = { phase: "idle" };

export function useStartConnection(): StartConnection {
  const server = useOptionalActiveServerStore();
  const api = useStoreSnapshot(subscribeQuotaApi, getQuotaApi);
  const logins = useStoreSnapshot(subscribeLogins, getLoginStates);
  const { data: quota } = useStoreSnapshot(subscribeQuotaSummary, getQuotaSummarySnapshot);
  useEffect(() => holdQuotaSummary(), [server]);
  const runtimes = useCliRuntimesLive();
  const { run } = useCliRuntimesCommands();
  const claude = useCliAuth("claude", api);
  const antigravity = useCliAuth("antigravity", api);
  const [provider, setProvider] = useState<StartProvider | null>(null);
  const [phase, setPhase] = useState<StartConnectionPhase>("pick");

  const runtimeOf = useCallback((id: StartProvider) => runtimes.snapshot?.runtimes.find((item) => item.id === id), [runtimes.snapshot]);
  const quotaOf = useCallback((id: StartProvider) => quota?.providers[id]?.status, [quota]);
  /** 로그인해 뒀으면 true, 아니면 false, 아직 모르면 undefined. */
  const signedIn = useCallback((id: StartProvider): boolean | undefined => {
    const status = quotaOf(id);
    // CLI가 로그인했다고 해도 공급자가 계정을 받지 않으면 첫 부탁이 실패한다. 한도 조회까지 통해야 연결된 것이다.
    const accepted = status === undefined ? undefined : !UNUSABLE.has(status);
    if (id === "codex") return accepted;
    const { auth, restricted } = id === "claude" ? claude : antigravity;
    if (restricted) return false;
    if (auth === null) return undefined;
    return auth.status === "signed_in" ? accepted : false;
  }, [antigravity, claude, quotaOf]);

  const ready = useMemo<StartProvider | null | undefined>(() => {
    let unknown = !runtimes.snapshot && !runtimes.unavailable;
    for (const id of START_PROVIDERS) {
      if (runtimes.snapshot && !isInstalled(runtimeOf(id))) continue;
      const known = signedIn(id);
      if (known === undefined) unknown = true;
      // 앞 순서를 아직 모르면 기다린다. 뒤늦게 다른 AI로 바뀌지 않는다.
      else if (known && !unknown) return id;
    }
    return unknown ? undefined : null;
  }, [runtimeOf, runtimes.snapshot, runtimes.unavailable, signedIn]);

  const runtime = provider ? runtimeOf(provider) : undefined;
  const login = provider ? logins[provider] : IDLE;
  const requestError = provider ? runtimes.requestErrors[provider] : undefined;
  const installing = provider !== null && (runtimes.pending[provider] !== undefined || (runtime !== undefined && isCliRuntimeInProgress(runtime)));
  const installError = phase !== "install" || installing ? null
    : requestError?.code ?? (runtime?.action.phase === "error" ? runtime.action.errorCode : null);

  const install = useCallback((id: StartProvider) => {
    run(id, runtimeOf(id)?.status === "unsupported" ? "update" : "install");
  }, [run, runtimeOf]);

  const pick = useCallback((id: StartProvider) => {
    setProvider(id);
    if (!isInstalled(runtimeOf(id))) {
      setPhase("install");
      install(id);
    } else setPhase(signedIn(id) ? "connected" : "login");
  }, [install, runtimeOf, signedIn]);

  const refreshClaude = claude.refresh;
  const refreshAntigravity = antigravity.refresh;
  useEffect(() => {
    if (phase !== "install" || installing || installError || !isInstalled(runtime)) return;
    // 막 설치한 CLI에 예전 로그인이 남아 있을 수 있다.
    if (provider === "claude") refreshClaude();
    if (provider === "antigravity") refreshAntigravity();
    setPhase("login");
  }, [installError, installing, phase, provider, refreshAntigravity, refreshClaude, runtime]);

  const done = provider !== null && phase === "login" && (login.phase === "signed_in" || (login.phase === "idle" && signedIn(provider) === true));
  useEffect(() => {
    if (!done || !provider) return;
    if (provider === "codex") resetLogin(provider);
    setPhase("connected");
  }, [done, provider]);

  const auth = provider === "claude" ? claude.auth : provider === "antigravity" ? antigravity.auth : null;
  const refused = provider !== null && (quotaOf(provider) === "no_subscription" || (auth?.status === "signed_in" && !auth.busy && signedIn(provider) === false));
  const blocked = phase === "login" && login.phase === "idle" && refused;

  // 로그인 페이지는 주소를 받는 대로 한 번만 연다. 주소가 없으면 CLI가 스스로 연다.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (login.phase !== "pending" || !login.url || opened.current === login.loginId) return;
    opened.current = login.loginId;
    openExternal(login.url);
  }, [login]);

  const live = useRef({ api, provider, phase });
  live.current = { api, provider, phase };
  const abandon = useCallback(() => {
    const now = live.current;
    if (now.provider && now.phase === "login" && now.api) void cancelLogin(now.api, now.provider);
  }, []);
  useEffect(() => abandon, [abandon]);

  return {
    phase, provider, ready, runtime, installError, blocked, login, api, pick,
    adopt: useCallback((id: StartProvider) => { setProvider(id); setPhase("connected"); }, []),
    retryInstall: useCallback(() => { if (provider) install(provider); }, [install, provider]),
    recheck: useCallback(() => {
      if (provider === "claude") refreshClaude();
      if (provider === "antigravity") refreshAntigravity();
      if (api) refreshAfterCliChange(api);
    }, [api, provider, refreshAntigravity, refreshClaude]),
    signIn: useCallback(() => {
      if (!api || !provider) return;
      resetLogin(provider);
      void startLogin(api, provider);
    }, [api, provider]),
    openSignInPage: useCallback(() => { if (login.phase === "pending" && login.url) openExternal(login.url); }, [login]),
    reset: useCallback(() => { abandon(); setProvider(null); setPhase("pick"); }, [abandon]),
  };
}
