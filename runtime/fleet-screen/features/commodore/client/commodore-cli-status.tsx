import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Translate } from "@fleet-console/i18n";

import { launchProviderFromModelId } from "../../models/client/components/launch-provider-glyphs.js";
import type { CommodoreMessageKey } from "./i18n/index.js";
import type { CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { ChatCliGateStatus } from "@fleet-console/protocol/features/commodore/shared/contracts/cli-status";
import { readCommodoreCliStatus, retryCommodore } from "./commodore-state.js";
import { commodoreCliFailure } from "./commodore-chat.js";
import { getLoginStates, openExternal, subscribeLogins } from "../../quota/client/provider-login.js";
import { CLI_AUTH_CHANGED_CHANNEL } from "@fleet-console/protocol/features/models/shared/oauth";
import { subscribeServerConsoleChannel } from "../../../core/client/src/integration/objective-records-sse.js";
import { useFleetMachines } from "../../../core/client/src/runtime/fleet.js";
import { chooseMachine } from "../../../core/client/src/runtime/machine-choice.js";
import { useMachineLabel } from "../../../core/client/src/runtime/machine-label.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { openModelsPage } from "../../models/client/models-page-nav.js";

type T = Translate<CommodoreMessageKey>;

/** 안내에 적는 머신 이름. 이 컴퓨터 하나뿐이면 적지 않는다. */
function useCliMachineName(machine: ServerStore | null): string | null {
  const label = useMachineLabel(machine);
  const many = useFleetMachines().length > 1;
  return machine && (many || machine.kind !== "home") ? label : null;
}

/** 머신 이름이 있으면 그 이름을 넣은 문장을 쓴다. */
const cliText = (t: T, key: string, machine: string | null): string => t(`commodore.cli.${key}${machine ? ".on" : ""}` as CommodoreMessageKey, machine ? { machine } : {});

/** Claude Code 설치 안내 — 「설치 방법」이 여는 공식 문서. */
const CLAUDE_CODE_INSTALL_URL = "https://docs.claude.com/en/docs/claude-code/setup";

/**
 * 채팅의 CLI 문 — 호스트에 묻고, 「다시 확인」은 같은 경로를 다시 부른다.
 * 사령관 채팅과 지휘관 채팅이 같은 상태 기계를 공유한다.
 *
 * 처음 응답 전에는 `null`이다. 그동안 보내기를 막지 않는다 — 판정을 읽지 못한 것과 CLI가 없는 것은 다르고,
 * 실제로 없으면 보낸 뒤 원인 카드가 받는다. 호스트 판정 실패도 `ready`로 접어 같은 규율을 지킨다.
 *
 * 대화의 최신 실패가 CLI 원인으로 새로 바뀌면(보내는 동안 CLI가 사라지거나 로그인이 풀린 경우) 같은 경로를 다시 읽어
 * C1 상태 줄을 세우고 보내기를 막는다 — 보낸 뒤 카드만 있고 다시 보낼 수 있던 두 원인의 차이를 없앤다.
 */
export function useCliStatusProbe(
  scopeKey: string,
  enabled: boolean,
  failure: "missing" | "signedout" | null,
  readStatus: (signal?: AbortSignal) => Promise<ChatCliGateStatus>,
) {
  const machine = useMachine();
  const [status, setStatus] = useState<ChatCliGateStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const generation = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const readRef = useRef(readStatus);
  readRef.current = readStatus;
  const check = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (!enabled || !scopeKey) return;
    const current = ++generation.current;
    const controller = new AbortController();
    abortRef.current = controller;
    setChecking(true);
    void readRef.current(controller.signal)
      .then((next) => { if (generation.current === current && !controller.signal.aborted) setStatus(next); })
      .catch(() => { if (generation.current === current && !controller.signal.aborted) setStatus("ready"); })
      .finally(() => {
        if (abortRef.current === controller) abortRef.current = null;
        if (generation.current === current) setChecking(false);
      });
  }, [scopeKey, enabled, machine]);
  // 대상이 바뀌면 이전 판정을 버리고 다시 묻는다 — 남의 상태로 새 대화를 막지 않는다.
  useEffect(() => {
    generation.current += 1;
    setStatus(null);
    setChecking(false);
    check();
    return () => {
      generation.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [check]);
  // 최신 실패가 CLI 원인으로 새로 바뀌면 다시 읽는다 — 처음 실패로 화면이 설 때는 위의 첫 읽기가 이미 맡는다.
  const previousFailure = useRef(failure);
  useEffect(() => {
    const previous = previousFailure.current;
    previousFailure.current = failure;
    if (failure !== null && failure !== previous) check();
  }, [failure, check]);
  // 로그인 카드가 성공하면 채팅이 쓰는 CLI 로그인도 그 자리에서 바뀐다 — 상태를 다시 읽어 막힌 입력을 푼다(C1-2).
  const subscribeLogin = useCallback((listener: () => void) => subscribeLogins(machine, listener), [machine]);
  const readLoginPhase = () => getLoginStates(machine).claude.phase;
  const loginPhase = useSyncExternalStore(subscribeLogin, readLoginPhase, readLoginPhase);
  const previousLoginPhase = useRef(loginPhase);
  useEffect(() => {
    const previous = previousLoginPhase.current;
    previousLoginPhase.current = loginPhase;
    if (previous !== "signed_in" && loginPhase === "signed_in") check();
  }, [loginPhase, check]);
  // 다른 창이나 터미널에서 바뀐 인증과 CLI 로그아웃도 현재 대화의 입력 가능 여부에 반영한다.
  useEffect(() => enabled && machine ? subscribeServerConsoleChannel(machine, CLI_AUTH_CHANGED_CHANNEL, check) : undefined, [enabled, machine, check]);
  return { status, checking, recheck: check };
}

export function useCommodoreCliStatus(commodoreId: string, enabled: boolean, failure: "missing" | "signedout" | null = null, model = "") {
  const server = useMachine();
  return useCliStatusProbe(`${commodoreId}:${model}`, enabled && !!commodoreId, failure, (signal) => readCommodoreCliStatus(commodoreId, signal, server));
}

type BlockedCliStatus = Exclude<ChatCliGateStatus, "ready">;

/** 막힌 상태의 입력창 — 초안은 쓰되 보내지 못한다. */
export function cliGateBlocks(status: ChatCliGateStatus | null): status is BlockedCliStatus {
  return status === "missing" || status === "signedout" || status === "agy-missing" || status === "codex-missing";
}

/**
 * C1 — 입력창 위 상태 줄. CLI가 없거나 로그인이 없으면 제목·설명·해결 단추를 세운다.
 * 단추 문구와 문장은 승인된 시안 그대로다.
 */
export function CommodoreCliGate({ t, status, checking, recheck }: {
  readonly t: T;
  readonly status: ChatCliGateStatus;
  readonly checking: boolean;
  readonly recheck: () => void;
  readonly subject?: "commodore" | "commander";
}) {
  const machine = useMachine();
  const name = useCliMachineName(machine);
  const cause = cliGateBlocks(status) ? status : null;
  if (!cause) return null;
  const body = cause === "agy-missing" || cause === "codex-missing" || name !== null
    ? cliText(t, `gate.${cause}.body`, name)
    : null;
  return (
    <div className="objectives-commodore-cli-gate" role="status">
      <span className="objectives-commodore-cli-gate-dot" aria-hidden="true" />
      <div className="objectives-commodore-cli-gate-copy">
        <b>{cliText(t, `gate.${cause}.title`, name)}</b>
        {body ? <span>{body}</span> : null}
        <div className="objectives-commodore-cli-gate-actions">
          {cause === "agy-missing" || cause === "codex-missing" ? null : cause === "missing" ? (
            <button type="button" className="objectives-btn is-small" onClick={openClaudeInstallGuide}>{t("commodore.cli.action.install")}</button>
          ) : (
            <button type="button" className="objectives-btn is-small" onClick={() => openCommodoreLoginCard(machine)}>{cliText(t, "action.login", name)}</button>
          )}
          <button type="button" className="objectives-commodore-text-button" disabled={checking} onClick={recheck}>{t("commodore.cli.action.recheck")}</button>
        </div>
      </div>
    </div>
  );
}

function resolveCliFailureCause(cause: BlockedCliStatus, model?: string): BlockedCliStatus {
  if (cause === "missing" && model && launchProviderFromModelId(model) === "antigravity") return "agy-missing";
  if (cause === "missing" && model && launchProviderFromModelId(model) === "codex") return "codex-missing";
  return cause;
}

/**
 * C2 — 보낸 뒤 CLI 원인으로 실패했을 때의 원인 카드 본체. 사령관 채팅과 지휘관 채팅이 같은 문구·단추·동작을 공유한다.
 */
export function CliFailureCard({ t, cause, model, onResend, canResend = true }: {
  readonly t: T;
  readonly cause: BlockedCliStatus;
  readonly model?: string;
  readonly onResend?: () => void;
  readonly canResend?: boolean;
}) {
  const machine = useMachine();
  const name = useCliMachineName(machine);
  const effective = resolveCliFailureCause(cause, model);
  const body = effective === "agy-missing" || effective === "codex-missing"
    ? cliText(t, `gate.${effective}.body`, name)
    : effective === "signedout" && name !== null
      ? cliText(t, "gate.signedout.body", name)
      : null;
  return (
    <div className="objectives-commodore-cli-card" role="status">
      <b>{cliText(t, `fail.${effective}.title`, name)}</b>
      {body ? <p>{body}</p> : null}
      <div className="objectives-commodore-cli-card-actions">
        {effective === "agy-missing" || effective === "codex-missing" ? null : effective === "missing" ? (
          <button type="button" className="objectives-btn is-small" onClick={openClaudeInstallGuide}>{t("commodore.cli.action.install")}</button>
        ) : (
          <button type="button" className="objectives-btn is-small" onClick={() => openCommodoreLoginCard(machine)}>{cliText(t, "action.login", name)}</button>
        )}
        {onResend && canResend ? (
          <button type="button" className="objectives-commodore-text-button" onClick={onResend}>{t("commodore.cli.action.resend")}</button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * C2 — 보낸 뒤 CLI 원인으로 실패했을 때의 원인 카드. 「오류 · …」 줄 대신 서고,
 * 「다시 보내기」는 같은 대기 말을 다시 턴에 싣는다(자동 재시도는 없다).
 */
export function CommodoreCliFailureCard({ t, commodoreId, model, entries, onFail }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly model?: string;
  readonly entries: readonly CommodoreTranscriptEntry[];
  readonly onFail: (error: unknown) => void;
}) {
  const server = useMachine();
  const cause = commodoreCliFailure(entries);
  if (!cause) return null;
  return <CliFailureCard t={t} cause={cause} {...(model ? { model } : {})} onResend={() => { void retryCommodore(commodoreId, server).catch(onFail); }} />;
}

export function openClaudeInstallGuide(): void {
  // Desktop 셸은 `window.open`을 거절한다.
  openExternal(CLAUDE_CODE_INSTALL_URL);
}

/** 그 머신이 골라진 「모델」 화면의 공급자 연결을 연다. */
export function openCommodoreLoginCard(machine: ServerStore | null): void {
  chooseMachine(machine);
  openModelsPage("providers");
}
