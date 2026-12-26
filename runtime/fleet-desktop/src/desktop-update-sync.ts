import { randomUUID } from "node:crypto";
import http from "node:http";
import { Readable } from "node:stream";
import { API_CONTRACT_PATH, CONSOLE_UPDATE_CAPABILITY, judgeApiContract, type ApiContractInfo } from "@fleet-console/protocol/api/contract";
import { isUpdateId, isUpdateVersion } from "@fleet-console/protocol/features/updates/shared/contract";
import {
  UPDATE_MANAGER_CLAIM_MS, UPDATE_MANAGER_COMMIT_MS, UPDATE_MANAGER_FAILURES, UPDATE_MANAGER_LEASE_HEADER,
  UPDATE_MANAGER_LEASE_MS, UPDATE_MANAGER_PATH, UPDATE_MANAGER_RENEW_MS, UPDATE_MANAGER_STOP_ACK_MS,
  type UpdateManagerFailure, type UpdateManagerLease, type UpdateManagerOffer, type UpdateManagerResult,
} from "@fleet-console/protocol/features/updates/shared/manager";
import { isSshConnectionKey, managedBrowserHeaders, type ManagedBrowserConnection } from "./browser-connection.js";
import { isLoopbackConsoleOrigin } from "./console-links.js";
import { consumeDesktopSse, parseDesktopSseEvent } from "./desktop-event-stream.js";
import { HOME_REQUIRED_API_MINOR, parseApiContractInfo } from "./home-contract.js";
import { followLegacyHomeUpdate } from "./legacy-home-update.js";
import { MANAGED_PROOF_GRACE_MS } from "./managed-connections.js";
import { WSL_LIST_TIMEOUT_MS } from "./wsl-host.js";

export interface DelegatedUpdate {
  readonly kind: "delegated";
  readonly connection: ManagedBrowserConnection;
  readonly serverId: string;
  readonly fromVersion: string;
  readonly targetVersion: string;
  readonly artifact: { sha256: string; size: number } | null;
  /** 대상의 배타 잠금과 새 증명을 확보한 뒤에만 호출한다. */
  claim(): Promise<void>;
  /** 같은 잠금에서 중단 직전 한 번만 호출한다. */
  permit(): Promise<void>;
}
interface SubscriptionDeps {
  run(intent: DelegatedUpdate): Promise<void>;
  fetch?: typeof fetch;
  now?: () => number;
  onFailure?(key: string, reason: UpdateManagerFailure): void;
}
interface Subscription {
  connection: ManagedBrowserConnection;
  prove(): void;
  retain?(): boolean;
  stop(): void;
  flush?(): Promise<void>;
}
interface PendingResult {
  serverId: string;
  result: UpdateManagerResult;
}
// 인증 헤더는 증명된 루프백 소켓에만 보낸다. 전역 프록시·쿠키 저장소·리다이렉트를 사용하지 않는다.
function directManagerRequest(url: string, init: RequestInit): Promise<Response> {
  const endpoint = new URL(url);
  if (!isLoopbackConsoleOrigin(endpoint.origin) || !endpoint.pathname.startsWith(`${UPDATE_MANAGER_PATH}/`)) throw new Error("target_changed");
  return new Promise((resolve, reject) => {
    const request = http.request(endpoint, {
      agent: false, method: init.method ?? "GET", headers: Object.fromEntries(new Headers(init.headers)), signal: init.signal ?? undefined,
    }, (response) => {
      if (response.statusCode !== 200) {
        response.destroy();
        resolve(new Response(null, { status: response.statusCode ?? 503 }));
        return;
      }
      resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>));
    });
    request.once("error", reject);
    request.end(typeof init.body === "string" ? init.body : undefined);
  });
}

export async function readManagedContract(origin: string, fetcher = globalThis.fetch, headers: Readonly<Record<string, string>> = {}): Promise<ApiContractInfo> {
  if (!isLoopbackConsoleOrigin(origin)) throw new Error("target_changed");
  const response = await fetcher(`${origin}${API_CONTRACT_PATH}`, { redirect: "error", credentials: "omit", headers, signal: AbortSignal.timeout(UPDATE_MANAGER_COMMIT_MS) });
  if (response.status !== 200) { await response.body?.cancel(); throw new Error("target_changed"); }
  const info = parseApiContractInfo(await response.json());
  if (!info || !isUpdateId(info.server.id) || !isUpdateVersion(info.server.version) || judgeApiContract(info, HOME_REQUIRED_API_MINOR) !== "compatible") throw new Error("target_changed");
  return info;
}
function failure(error: unknown): UpdateManagerFailure {
  const message = error instanceof Error ? error.message : "";
  if (UPDATE_MANAGER_FAILURES.includes(message as UpdateManagerFailure)) return message as UpdateManagerFailure;
  if (message === "wsl_console_busy") return "manager_busy";
  if (/checksum/.test(message)) return "checksum_mismatch";
  if (/download/.test(message)) return "download_failed";
  if (/start/.test(message)) return "restart_failed";
  return "install_failed";
}
function same(a: ManagedBrowserConnection, b: ManagedBrowserConnection) {
  return a.origin === b.origin && a.token === b.token && a.ownerId === b.ownerId && a.accessPath === b.accessPath;
}
function offer(value: unknown, lease: UpdateManagerLease, version: string): value is UpdateManagerOffer {
  const data = value as Partial<UpdateManagerOffer> | null;
  return !!data && data.generation === lease.generation && isUpdateId(data.operationId) && data.fromVersion === version && isUpdateVersion(data.targetVersion)
    && typeof data.remainingMs === "number" && data.remainingMs > 0 && data.remainingMs <= UPDATE_MANAGER_CLAIM_MS
    && typeof data.size === "number" && Number.isSafeInteger(data.size) && data.size > 0 && typeof data.sha256 === "string" && /^[a-f0-9]{64}$/i.test(data.sha256);
}

/** 새 구독과 업데이트 실행은 이번에 증명된 연결에만 허용한다. */
export function createManagedUpdateSubscriptions(deps: SubscriptionDeps) {
  const instanceId = randomUUID();
  const fetcher = deps.fetch ?? globalThis.fetch;
  const managerRequest = deps.fetch ?? directManagerRequest;
  const now = deps.now ?? (() => performance.now());
  const subscriptions = new Map<string, Subscription>();
  const pending = new Map<string, PendingResult>();
  let stopped = false;
  let paused = false;

  function start(connection: ManagedBrowserConnection) {
    const { key, origin } = connection;
    const role = key === "home" ? "home" : isSshConnectionKey(key) ? "ssh" : "wsl";
    // Only a Console that asks for the token on every request needs it here.
    const contractHeaders: Record<string, string> = role === "ssh" ? { Authorization: `Bearer ${connection.token}` } : {};
    let retry: NodeJS.Timeout | undefined;
    let backoff = 1_000;
    let attempt: AbortController | undefined;
    const consumed = new Set<string>();
    let expiry: NodeJS.Timeout | undefined;
    let provenAt = 0;
    let retained = false;
    let proofGeneration = 0;
    function expire() {
      if (!current()) return;
      subscriptions.delete(key);
      sub.stop();
    }
    const sub: Subscription = {
      connection,
      prove() {
        retained = false;
        if (role === "home") return;
        provenAt = now();
        clearTimeout(expiry);
        expiry = setTimeout(expire, MANAGED_PROOF_GRACE_MS);
      },
      stop() { clearTimeout(expiry); clearTimeout(retry); attempt?.abort(); },
    };
    subscriptions.set(key, sub);
    const current = () => !stopped && subscriptions.get(key) === sub;
    sub.prove();
    async function connect() {
      if (!current()) return;
      const controller = attempt = new AbortController();
      const { signal } = controller;
      let lease: UpdateManagerLease | undefined;
      let renew: NodeJS.Timeout | undefined;
      let idle: NodeJS.Timeout | undefined;
      let deadline = 0;
      let reconnect = true;
      const live = () => current() && !signal.aborted && now() < deadline;
      const activity = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort(), UPDATE_MANAGER_LEASE_MS); };
      async function send(action: "lease" | "claim" | "progress" | "result", body: object, timeout = UPDATE_MANAGER_COMMIT_MS) {
        const response = await managerRequest(`${origin}${UPDATE_MANAGER_PATH}/${action}`, {
          method: "POST", redirect: "error", credentials: "omit", headers: { ...managedBrowserHeaders(connection), "Content-Type": "application/json" },
          body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
        });
        if (response.status !== 200) {
          await response.body?.cancel();
          if (action === "result" && response.status === 409) return { stale: true };
          throw new Error("handoff_aborted");
        }
        return await response.json() as Record<string, unknown>;
      }
      try {
        const info = await readManagedContract(origin, fetcher, contractHeaders);
        if (!current() || signal.aborted) return;
        const { id: serverId, version } = info.server;
        const proveServer = async (legacy: boolean) => {
          const check = await readManagedContract(origin, fetcher, contractHeaders);
          if (!current() || signal.aborted || check.server.id !== serverId || check.server.version !== version || check.capabilities.includes(CONSOLE_UPDATE_CAPABILITY) === legacy) throw new Error("target_changed");
        };
        if (!info.capabilities.includes(CONSOLE_UPDATE_CAPABILITY)) {
          if (role !== "home") { reconnect = false; return; }
          await followLegacyHomeUpdate(origin, fetcher, signal, (targetVersion) => {
            if (current() && !signal.aborted) void deps.run({ kind: "delegated", connection, serverId, fromVersion: version, targetVersion, artifact: null,
              claim: () => proveServer(true), permit: () => proveServer(true) }).catch((error) => deps.onFailure?.(key, failure(error)));
          });
          return;
        }
        const register = async () => {
          const start = now();
          const value = await send("lease", { v: 1, role, instanceId, leaseId: lease?.leaseId });
          if (!current() || signal.aborted || !isUpdateId(value.leaseId) || !isUpdateId(value.generation) || value.serverId !== serverId
            || value.expiresInMs !== UPDATE_MANAGER_LEASE_MS || (lease && (lease.leaseId !== value.leaseId || lease.generation !== value.generation || now() >= deadline))) throw new Error("target_changed");
          lease = { leaseId: value.leaseId, serverId, generation: value.generation, expiresInMs: value.expiresInMs };
          deadline = start + UPDATE_MANAGER_LEASE_MS;
          renew = setTimeout(() => { void register().catch(() => controller.abort()); }, Math.max(1, start + UPDATE_MANAGER_RENEW_MS - now()));
        };
        await register();
        const held = lease!;
        activity();
        const response = await managerRequest(`${origin}${UPDATE_MANAGER_PATH}/events`, { redirect: "error", credentials: "omit", signal,
          headers: { ...managedBrowserHeaders(connection), [UPDATE_MANAGER_LEASE_HEADER]: held.leaseId, Accept: "text/event-stream" } });
        if (!live() || response.status !== 200 || !response.body) throw new Error("manager_unavailable");
        backoff = 1_000;
        // 열린 스트림만 유예할 수 있다. 임대 갱신과 실패 보고는 계속하되 새 작업은 받지 않는다.
        if (role === "wsl") sub.retain = () => {
          if (!live()) return false;
          // 세 번째 15초 주기 조회가 끝나도록 마지막 증명부터 목록 조회 한 번만 더 기다린다.
          // 45초를 넘겨 실패가 관측되면 settle에서 빠져 이 타이머보다 먼저 종료한다.
          if (!retained) {
            clearTimeout(expiry);
            expiry = setTimeout(expire, provenAt + MANAGED_PROOF_GRACE_MS + WSL_LIST_TIMEOUT_MS - now());
          }
          retained = true;
          proofGeneration++;
          return true;
        };
        sub.flush = async () => {
          const entry = pending.get(key);
          if (!live() || !entry || entry.serverId !== serverId) return;
          if (entry.result.step === "completed" && entry.result.generation === held.generation) return;
          const result = await send("result", { ...entry.result, leaseId: held.leaseId });
          if ((result.ok === true || result.stale === true) && pending.get(key) === entry) pending.delete(key);
        };
        void sub.flush().catch(() => controller.abort());
        async function execute(data: UpdateManagerOffer) {
          // 재증명되더라도 유예 전의 늦은 승인 응답으로 작업을 계속하지 않는다.
          const proof = proofGeneration;
          const authorized = () => proof === proofGeneration && live();
          const { operationId, generation, targetVersion, size, sha256 } = data;
          const binding = { operationId, generation, claimId: randomUUID(), leaseId: held.leaseId };
          const claimDeadline = now() + data.remainingMs;
          let claimed = false;
          let permitted = false;
          const advance = async (step: "downloading" | "stopping", seq: number) => {
            const budget = step === "stopping" ? UPDATE_MANAGER_STOP_ACK_MS : UPDATE_MANAGER_COMMIT_MS;
            const start = now();
            const ack = await send("progress", { ...binding, step, seq }, budget);
            if (!authorized() || now() - start >= budget || ack.ok !== true || ack.operationId !== operationId || ack.generation !== generation || ack.seq !== seq) throw new Error("handoff_aborted");
          };
          let reason: UpdateManagerFailure | undefined;
          try {
            if (retained) throw new Error("handoff_aborted");
            await deps.run({ kind: "delegated", connection, serverId, fromVersion: version, targetVersion, artifact: { size, sha256 },
              async claim() {
                await proveServer(false);
                if (!authorized() || claimed || now() >= claimDeadline) throw new Error("handoff_aborted");
                const decision = await send("claim", binding);
                if (!authorized() || decision.decision !== "commit" || decision.operationId !== operationId || decision.generation !== generation) throw new Error("handoff_aborted");
                claimed = true;
                await advance("downloading", 1);
              },
              async permit() {
                await proveServer(false);
                if (!authorized() || !claimed || permitted) throw new Error("handoff_aborted");
                await advance("stopping", 2);
                permitted = true;
              },
            });
            if (!permitted) throw new Error("handoff_aborted");
          } catch (error) {
            reason = failure(error);
            deps.onFailure?.(key, reason);
          }
          const result: UpdateManagerResult = { ...binding, step: reason ? "failed" : "completed", ...(reason ? { reason } : {}) };
          if (!permitted) {
            if (live()) await send("result", result).catch(() => controller.abort());
            return;
          }
          // 새 토큰으로 재증명한 구독만 결과를 전달한다. 이전 임대로 실행을 재개하지 않는다.
          pending.set(key, { serverId, result });
          const next = subscriptions.get(key);
          await next?.flush?.().catch(() => next.stop());
        }
        await consumeDesktopSse(response.body, signal, 8192, (frame) => {
          const event = parseDesktopSseEvent(frame);
          if (!live() || event?.event !== "offer" || !offer(event.payload, held, version)) return;
          const id = `${held.generation}:${event.payload.operationId}`;
          if (consumed.has(id)) return;
          consumed.add(id);
          if (consumed.size > 128) consumed.delete(consumed.values().next().value!);
          void execute(event.payload).catch(() => controller.abort());
        }, activity);
      } catch { /* 이 대상만 재연결한다. 구 계약이나 전역 설치로 강등하지 않는다. */ }
      finally {
        controller.abort();
        clearTimeout(renew); clearTimeout(idle);
        // 이미 열린 WSL 스트림이 끊기면 다음 증명에서만 다시 시작한다.
        if (current() && sub.retain) {
          subscriptions.delete(key);
          sub.stop();
        }
        delete sub.retain;
        delete sub.flush;
        const held = lease as UpdateManagerLease | undefined;
        if (held) void managerRequest(`${origin}${UPDATE_MANAGER_PATH}/lease`, {
          method: "DELETE", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(UPDATE_MANAGER_COMMIT_MS),
          headers: { ...managedBrowserHeaders(connection), "Content-Type": "application/json" }, body: JSON.stringify({ leaseId: held.leaseId }),
        }).then((response) => response.body?.cancel()).catch(() => undefined);
        if (current() && reconnect) {
          retry = setTimeout(() => { void connect(); }, backoff);
          backoff = Math.min(UPDATE_MANAGER_LEASE_MS, backoff * 2);
        }
      }
    }
    void connect();
  }
  function sync(proven: readonly ManagedBrowserConnection[], retainedWsl: readonly ManagedBrowserConnection[] = []) {
    if (stopped || paused) return;
    const wanted = new Map(proven.filter((c) => isLoopbackConsoleOrigin(c.origin) && (c.key === "home" ? c.accessPath === "loopback" : c.accessPath === "wsl" && c.key.startsWith("wsl:") || c.accessPath === "ssh" && isSshConnectionKey(c.key))).map((c) => [c.key, c]));
    for (const [key, sub] of subscriptions) {
      const next = wanted.get(key);
      if (next && same(sub.connection, next)) { sub.prove(); continue; }
      if (!next && retainedWsl.some((c) => c.key === key && same(sub.connection, c)) && sub.retain?.()) continue;
      subscriptions.delete(key); sub.stop();
    }
    for (const [key, connection] of wanted) if (!subscriptions.has(key)) start(connection);
  }
  return {
    sync,
    // 종료 준비 실패 시에도 기존 연결·임대·승인은 복원하지 않는다. 새 관찰로만 다시 구독한다.
    pause() { sync([]); paused = true; },
    resume() { paused = false; },
    stop() { sync([]); stopped = true; },
  };
}
