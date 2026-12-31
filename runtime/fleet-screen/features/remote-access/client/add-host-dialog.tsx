import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";

import type { ServerAddResult, ServerSetupCandidate, ServerSetupFailure, ServerSetupJob, ServerSetupPlace, ServerSetupStep } from "../../../slots/index.js";
import { useT, type CoreMessageKey } from "../../../core/client/src/i18n/index.js";
import { describeServerAddResult } from "../../../core/client/src/runtime/server-add-result.js";
import { useOptionalScreenRuntime } from "../../../core/client/src/runtime/screen-context.js";
import { useFleets } from "../../../core/client/src/runtime/fleets.js";
import { MobileSheet } from "../../../core/client/src/chrome/mobile/mobile-sheet.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { useMobileOverlayBack } from "../../settings/client/mobile-overlay-back.js";
import { requestCommodoreCreate } from "../../commodore/client/commodore-create-modal.js";
import { getFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { addRemoteHost } from "./remote-hosts.js";
import { awaitsDataChoice, SetupDataActions, SetupDataChoice, SetupMoveProgress, useOpenForDataChoice } from "./setup-data-choice.js";
import "./add-host-dialog.css";

type AddHostError =
  | { readonly kind: "empty" }
  | { readonly kind: "notAddress" }
  /** 넣은 것이 이 창의 것이 아니다. 맞는 창으로 옮기는 단추가 함께 선다. */
  | { readonly kind: "wrongDialog" }
  | { readonly kind: "slot"; readonly result: Extract<ServerAddResult, { readonly ok: false }>; readonly submitted: string }
  | { readonly kind: "slotGeneric" }
  | { readonly kind: "legacy"; readonly code: string; readonly submitted: string };

const LINK_SCHEME = /^fleet:/iu;
const SSH_ADDRESS = /^[^\s@/:]+@[^\s@/]+$/u;
const STEPS: Readonly<Record<ServerSetupPlace["via"], readonly ServerSetupStep[]>> = { ssh: ["check", "install", "start", "tunnel"], wsl: ["check", "install", "start"] };
const CLAUDE_INSTALL_COMMAND = "curl -fsSL https://claude.ai/install.sh | bash";
const NO_JOBS: readonly ServerSetupJob[] = [];
/** 이 컴퓨터 안의 배포판에는 '서버'라는 말이 맞지 않는 문장들. 나머지 문장은 두 곳이 함께 쓴다. */
const WSL_WORDING: Partial<Record<CoreMessageKey, CoreMessageKey>> = {
  "screen.addDialog.step.check": "screen.addDialog.wsl.step.check",
  "screen.addDialog.step.check.on": "screen.addDialog.wsl.step.check.on",
  "screen.addDialog.done.body": "screen.addDialog.wsl.done.body",
  "screen.addDialog.done.claudeMissing": "screen.addDialog.wsl.done.claudeMissing",
  "screen.addDialog.failed.not-found.title": "screen.addDialog.wsl.failed.not-found.title",
  "screen.addDialog.failed.not-found.body": "screen.addDialog.wsl.failed.not-found.body",
  "screen.addDialog.failed.unreachable.title": "screen.addDialog.wsl.failed.unreachable.title",
  "screen.addDialog.failed.unreachable.body": "screen.addDialog.wsl.failed.unreachable.body",
  "screen.addDialog.failed.os.title": "screen.addDialog.wsl.failed.unsupported.title",
  "screen.addDialog.failed.os.body": "screen.addDialog.wsl.failed.os.body",
  "screen.addDialog.failed.arch.title": "screen.addDialog.wsl.failed.unsupported.title",
  "screen.addDialog.failed.arch.body": "screen.addDialog.wsl.failed.arch.body",
  "screen.addDialog.failed.libc.title": "screen.addDialog.wsl.failed.unsupported.title",
  "screen.addDialog.failed.libc.body": "screen.addDialog.wsl.failed.libc.body",
  "screen.addDialog.failed.disk.title": "screen.addDialog.wsl.failed.disk.title",
  "screen.addDialog.failed.occupied-cli.body": "screen.addDialog.wsl.failed.occupied-cli.body",
  "screen.addDialog.failed.occupied-desktop.title": "screen.addDialog.wsl.failed.occupied-desktop.title",
  "screen.addDialog.failed.occupied-desktop.body": "screen.addDialog.wsl.failed.occupied-desktop.body",
  "screen.addDialog.failed.install.body": "screen.addDialog.wsl.failed.install.body",
};
const worded = (via: ServerSetupPlace["via"], key: CoreMessageKey): CoreMessageKey => via === "wsl" ? WSL_WORDING[key] ?? key : key;
const samePlace = (a: ServerSetupPlace, b: ServerSetupPlace): boolean => a.via === b.via && a.address === b.address;

/**
 * 액세스 링크 초안은 비밀 코드를 포함하므로 모듈 범위 메모리에만 둔다.
 * 저장소·로그·텔레메트리로 내보내지 않으며, 콘솔 추가가 성공하면 비운다.
 */
let draft = "";

/** 테스트 격리 전용: 모듈 메모리 초안을 비운다. */
export function resetAddHostDraftForTest(): void {
  draft = "";
}

function invalidLinkErrorKey(submitted: string): CoreMessageKey {
  return submitted.startsWith("fleet://")
    ? "screen.addError.linkTruncated"
    : "screen.addError.notAccessLink";
}

export interface AddHostDialogProps {
  readonly onClose: () => void;
  /** 닫힌 뒤 포커스가 돌아갈 자리. 되돌리기는 이 컴포넌트가 하고, 호출자는 자리만 알려 준다. */
  readonly openerRef?: RefObject<HTMLElement | null>;
  /** `machine`은 지금 함대에 SSH·WSL 머신을 더하고, `fleet`은 액세스 링크로 다른 함대에 연결한다. */
  readonly mode?: "machine" | "fleet";
  /** 처음 보여 줄 설치 일감의 자리. 없으면 가장 최근 일감이다. */
  readonly jobPlace?: ServerSetupPlace | null;
}

/**
 * 머신 추가와 함대 연결. 두 일은 따로 열리고, 서로의 것을 넣으면 넣은 글을 든 채 맞는 쪽으로 옮긴다.
 *
 * - SSH와 WSL 배포판: 런타임이 `slots.shell.managed.servers`를 줄 때만 받는다. 설치와 연결은 런타임의 일감이라 창을 닫아도
 *   이어지고, 창은 그 일감을 그리기만 한다. 끝난 일감은 사람이 본 뒤에 지운다. 꺼진 배포판은 "설치하고 연결"을 누를 때 켜진다.
 * - 링크: 여기서 풀지 않는다. `slots.connections.manage.add`가 있으면 그대로 넘기고, 없으면 서버가 인증서를 대조한 뒤에
 *   목록에 넣는다.
 */
export function AddHostDialog({ onClose, openerRef, mode: initialMode = "machine", jobPlace = null }: AddHostDialogProps) {
  const t = useT();
  const layerId = usePopupLayerId();
  const formId = useId();
  const runtime = useOptionalScreenRuntime();
  const manage = runtime?.slots.connections.manage ?? null;
  const { isHome } = useFleets();
  const installer = runtime?.slots.shell.managed?.servers ?? null;
  const [mode, setMode] = useState(initialMode);
  const setup = mode === "fleet" ? null : installer;
  const jobs = useSyncExternalStore(setup?.jobs.subscribe ?? noSubscription, () => setup?.jobs.get() ?? NO_JOBS);

  const [text, setText] = useState(() => mode === "fleet" || setup === null ? draft : "");
  // 목록에서 고른 항목. SSH 별칭과 WSL 배포판은 이름이 같을 수 있어 글자만으로는 되찾지 못한다.
  const [chosen, setChosen] = useState<ServerSetupCandidate | null>(null);
  const [candidates, setCandidates] = useState<readonly ServerSetupCandidate[]>([]);
  // 창이 열릴 때 돌고 있거나 아직 보지 않은 일감이 있으면 그것부터 보여 준다.
  const [place, setPlace] = useState<ServerSetupPlace | null>(() => jobPlace ?? setup?.jobs.get()[0] ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AddHostError | null>(null);
  // 같은 링크로 다시 눌러 같은 코드가 돌아와도 포커스는 되돌려야 하므로, 실패는 코드가
  // 아니라 횟수로 센다 — error만 보면 값이 같은 두 번째 실패에 effect가 돌지 않는다.
  const [failures, setFailures] = useState(0);

  const cardRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // 응답을 기다리는 동안에도 닫을 수 있다(닿지 않는 주소의 탐침은 몇 초를 끈다) — 닫힌 뒤
  // 도착한 결과로 사라진 화면을 되살리지 않기 위해 살아 있는지부터 본다.
  const aliveRef = useRef(true);
  // 그리고 닫기는 화면만 걷는 것이 아니라 링크 요청도 끊는다 — 취소가 붙은 창이 요청을 계속
  // 보내면 취소했다고 믿은 콘솔이 목록에 남는다. 서버는 끊긴 요청의 링크를 기억하지 않는다.
  const abortRef = useRef<AbortController | null>(null);

  const job = place === null ? null : jobs.find((entry) => samePlace(entry, place)) ?? null;
  const view = job === null ? "pick" : awaitsDataChoice(job) ? "choose" : job.result === null ? "run" : job.result.ok ? "done" : job.result.failure.reason === "host-unknown" && job.result.failure.fingerprint ? "key" : "failed";

  useEffect(() => {
    // 개발 채널은 StrictMode로 렌더하므로 이 effect가 setup→cleanup→setup으로 돈다.
    // 생존 표시를 setup에서 다시 세우지 않으면 첫 cleanup이 내린 값이 그대로 남아 이후
    // 모든 응답이 버려진다 — 성공해도 창이 닫히지 않고 실패해도 "확인 중…"에 멈춘다.
    aliveRef.current = true;
    abortRef.current = new AbortController();
    return () => {
      aliveRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!setup) return;
    void setup.candidates().then((found) => {
      if (!aliveRef.current) return;
      setCandidates(found);
      // 창이 막 뜬 화면은 일감을 아직 받지 못했을 수 있다. 사람이 쓰기 시작하기 전에만 옮긴다.
      setPlace((current) => current ?? (inputRef.current?.value ? null : setup.jobs.get()[0] ?? null));
    }).catch(() => undefined);
  }, [setup]);

  // 순서가 계약이다 — inert 해제를 `usePopupFocus`보다 앞선 layout effect에 두어
  // 닫힐 때 `.console-shell.inert`를 먼저 푼 뒤 `openerRef` 포커스 복원이 실행되게 한다.
  useLayoutEffect(() => {
    const consoleShell = document.querySelector<HTMLElement>(".console-shell");
    const previousInert = consoleShell?.inert ?? false;
    if (consoleShell) consoleShell.inert = true;
    return () => {
      if (consoleShell) consoleShell.inert = previousInert;
    };
  }, []);

  /** 끝난 일감은 결과를 본 뒤 창을 떠날 때 지운다. 도는 일감은 그대로 둔다. */
  const leaveJob = () => { if (job && job.result !== null) setup?.dismiss(job); };
  const close = () => { leaveJob(); onClose(); };
  const pickAgain = () => { leaveJob(); setPlace(null); setError(null); };

  // 폰에서는 같은 일을 하단 시트로 연다. 덮개·닫기·초점은 시트가 소유하고, 다른 화면으로 옮길 때는 시트의 history 항목을 먼저 걷는다.
  const sheet = useViewMode().effective === "mobile";
  const leaveSheet = useMobileOverlayBack(sheet, close);
  const cancelClass = sheet ? "mobile-pill-secondary" : "add-host-cancel";
  const submitClass = sheet ? "mobile-pill-secondary is-inverse" : "add-host-submit";

  usePopupDismiss({ open: !sheet, layerId, surfaceRef: cardRef, outsidePolicy: "topmost", onDismiss: close });
  usePopupFocus({ open: !sheet, layerId, containerRef: cardRef, initialFocusRef: view === "pick" ? inputRef : closeRef, returnFocusRef: openerRef, trapTab: true, restoreFocus: true });

  useEffect(() => {
    if (view === "pick") inputRef.current?.focus();
    else (actionRef.current ?? closeRef.current)?.focus();
  }, [view]);

  // 실패 후 포커스는 렌더가 끝난 뒤에야 돌려줄 수 있다 — 비활성 입력은 포커스를 받지 않으므로
  // 같은 호출 안에서 focus()를 불러도 아무 일이 일어나지 않는다.
  useEffect(() => {
    if (failures === 0) return;
    inputRef.current?.focus();
    if (error?.kind !== "empty") inputRef.current?.select();
  }, [failures, error]);

  const value = text.trim();
  const isLink = setup === null;
  const picked = isLink ? null : chosen ?? candidates.find((entry) => entry.address === value) ?? null;
  const listed = setup === null || picked ? [] : candidates.filter((entry) => `${entry.address} ${entry.detail ?? ""}`.toLowerCase().includes(value.toLowerCase()));

  const update = (next: string) => {
    const line = next.replace(/[\r\n]+/gu, "");
    // 서버 주소는 비밀이 아니지만 다음에 열 때 옛 주소가 남아 있을 까닭도 없다. 링크만 되살린다.
    draft = LINK_SCHEME.test(line.trim()) ? line : "";
    setText(line);
    setChosen(null);
    setError(null);
  };
  const fail = (cause: AddHostError) => {
    setBusy(false);
    setError(cause);
    setFailures((count) => count + 1);
  };

  const connect = (target: ServerSetupPlace) => {
    if (!setup || busy) return;
    setBusy(true);
    setError(null);
    void setup.connect(target).then((started) => {
      if (!aliveRef.current) return;
      if (started === null) { fail({ kind: "notAddress" }); return; }
      setBusy(false);
      setPlace(started);
    }).catch(() => { if (aliveRef.current) fail({ kind: "slotGeneric" }); });
  };

  const submitLink = () => {
    setBusy(true);
    setError(null);
    if (manage === null) {
      void addRemoteHost(value, abortRef.current?.signal, getFleetLead())
        .then(() => {
          if (!aliveRef.current) return;
          draft = "";
          onClose();
        })
        .catch((cause: unknown) => {
          if (aliveRef.current) fail({ kind: "legacy", code: cause instanceof Error ? cause.message : String(cause), submitted: value });
        });
      return;
    }
    void manage.add(value)
      .then((result) => {
        if (!aliveRef.current) return;
        const outcome = describeServerAddResult(result, t);
        if (outcome.kind === "added") {
          draft = "";
          leaveSheet(() => {
            runtime?.servers.openFleet(outcome.id);
            onClose();
          });
          return;
        }
        if (outcome.kind === "canceled") {
          setBusy(false);
          return;
        }
        if (outcome.kind === "self" && runtime?.slots.connections.home) runtime.servers.openFleet(runtime.slots.connections.home.id);
        fail(result.ok ? { kind: "slotGeneric" } : { kind: "slot", result, submitted: value });
      })
      .catch(() => { if (aliveRef.current) fail({ kind: "slotGeneric" }); });
  };

  const submit = () => {
    if (busy) return;
    if (value === "") { fail({ kind: "empty" }); return; }
    if (isLink ? installer !== null && SSH_ADDRESS.test(value) : LINK_SCHEME.test(value)) { fail({ kind: "wrongDialog" }); return; }
    if (isLink) submitLink();
    else connect(picked ?? { via: "ssh", address: value });
  };

  const errorMessage = (() => {
    if (error === null) return null;
    if (error.kind === "empty") return t(setup ? "screen.addDialog.empty" : "screen.addError.empty");
    if (error.kind === "wrongDialog") return t(isLink ? "screen.addDialog.isAddress" : "screen.addDialog.isLink");
    if (error.kind === "notAddress") return t("screen.addDialog.notAddress");
    if (error.kind === "slotGeneric") return t("screen.addError.generic");
    if (error.kind === "legacy") {
      return t(error.code === "pairing_target_invalid" ? invalidLinkErrorKey(error.submitted) : remoteHostErrorKey(error.code, error.submitted));
    }
    if (error.result.reason === "pairing_target_invalid") return t(invalidLinkErrorKey(error.submitted));
    const outcome = describeServerAddResult(error.result, t);
    return outcome.kind === "error" || outcome.kind === "self" ? outcome.message : null;
  })();

  const failure = job?.result && !job.result.ok ? job.result.failure : null;
  const title = view === "pick" ? t(isLink ? "fleet.connect" : "fleet.addMachine")
    : view === "key" ? t("screen.addDialog.key.title")
    : view === "choose" ? t("screen.addDialog.choose.title", { name: job!.address })
    : view === "run" ? t("screen.addDialog.run.title", { name: job!.address })
    : view === "done" ? t("screen.addDialog.done.title", { name: job!.address })
    : t(worded(job!.via, failureKey(failure!, "title")), { name: job!.address });

  const body = (
    <>
      {view === "pick" ? (
        <form id={formId} className="add-host-body" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <input
            ref={inputRef}
            className={sheet ? "mobile-field" : "add-host-input"}
            value={text}
            placeholder={t(setup ? "screen.addDialog.placeholder" : "settings.remote.hosts.addLabel")}
            aria-label={t(setup ? "screen.addDialog.placeholder" : "settings.remote.hosts.addLabel")}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={4096}
            disabled={busy}
            onChange={(event) => update(event.target.value)}
          />
          {listed.length > 0 ? (
            <ul className="add-host-known" aria-label={t("screen.addDialog.known")}>
              {listed.map((entry) => (
                <li key={`${entry.via}:${entry.address}`}>
                  <button type="button" disabled={busy} onClick={() => { update(entry.address); setChosen(entry); inputRef.current?.focus(); }}>
                    <span>{entry.address}</span>
                    <small>{entry.via === "wsl" ? t("screen.addDialog.wslDetail") : entry.detail}</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {errorMessage !== null ? <div className="add-host-error-row">
            <p className="add-host-error" role="alert">{errorMessage}</p>
            {error?.kind === "wrongDialog" && (!isLink || isHome) ? <button type="button" className="add-host-move" onClick={() => {
              setMode(isLink ? "machine" : "fleet");
              setError(null);
              inputRef.current?.focus();
            }}>{t(isLink ? "screen.addDialog.goMachine" : "screen.addDialog.goFleet")}</button> : null}
          </div>
            : setup === null ? <p className="add-host-note">{t(manage === null ? "chrome.hosts.addLede" : "screen.addDialog.linkHint")}</p>
            : value === "" ? null
            : picked || listed.length === 0 ? <p className="add-host-lede">{t(picked?.via === "wsl" ? "screen.addDialog.planWsl" : "screen.addDialog.planSsh")}</p>
            : null}
        </form>
      ) : null}

      {view === "choose" ? <SetupDataChoice job={job!} /> : null}

      {view === "run" ? (
        <div className="add-host-body">
          <SetupSteps job={job!} />
          <p className="add-host-note">{t("screen.addDialog.run.note")}</p>
        </div>
      ) : null}

      {view === "key" ? (
        <div className="add-host-body">
          <p className="add-host-lede">{t("screen.addDialog.key.body")}</p>
          <code className="add-host-code">{failure!.fingerprint}</code>
        </div>
      ) : null}

      {view === "failed" ? (
        <div className="add-host-body">
          <p className="add-host-lede">{t(worded(job!.via, failureKey(failure!, "body")), { detail: failure!.detail ?? "" })}</p>
          {failure!.command ? <code className="add-host-code">{failure!.command}</code> : null}
        </div>
      ) : null}

      {view === "done" && job?.result?.ok ? (
        <div className="add-host-body">
          <p className="add-host-lede">{t(job.data?.choice === "move" ? "screen.addDialog.done.moved" : worded(job.via, "screen.addDialog.done.body"))}</p>
          {job.via === "wsl" ? null : <SetupAutostart target={job.result.target} initial={job.result.autostart} />}
          {job.result.claudeMissing ? (
            <>
              <p className="add-host-lede">{t(worded(job.via, "screen.addDialog.done.claudeMissing"))}</p>
              <code className="add-host-code">{CLAUDE_INSTALL_COMMAND}</code>
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
  const foot = view === "pick" ? (
      <>
        <button type="button" className={cancelClass} onClick={close}>{t("common.cancel")}</button>
        <button type="submit" form={formId} className={submitClass} disabled={busy || value === ""}>
          {busy ? t("settings.remote.hosts.adding") : t(isLink ? "screen.addDialog.connect" : "screen.addDialog.installAndConnect")}
        </button>
      </>
    ) : view === "choose" ? (
      <SetupDataActions job={job!} busy={busy} cancelClass={cancelClass} submitClass={submitClass} actionRef={actionRef} onChoose={(move) => {
        setBusy(true);
        void setup!.choose(job!, move).catch(() => false).then(() => { if (aliveRef.current) setBusy(false); });
      }} />
    ) : view === "run" ? (
      <>
        <button type="button" className={cancelClass} onClick={pickAgain}>{t("screen.addDialog.another")}</button>
        <button type="button" className={cancelClass} onClick={close}>{t("common.close")}</button>
      </>
    ) : view === "key" ? (
      <>
        <button type="button" className={cancelClass} onClick={pickAgain}>{t("common.cancel")}</button>
        <button ref={actionRef} type="button" className={submitClass} disabled={busy} onClick={() => {
          setBusy(true);
          void setup!.trust(job!.address, failure!.fingerprint!).then((trusted) => {
            if (!aliveRef.current) return;
            setBusy(false);
            // 그사이 다른 지문이 보였다면 다시 확인받는다. 두 경우 모두 처음부터 다시 연결해 본다.
            if (trusted) connect(job!); else retry();
          }).catch(() => { if (aliveRef.current) setBusy(false); });
        }}>{t("screen.addDialog.key.confirm")}</button>
      </>
    ) : view === "done" ? (
      <>
        <button type="button" className={cancelClass} onClick={close}>{t("common.close")}</button>
        <button ref={actionRef} type="button" className={submitClass} onClick={() => {
          const home = runtime?.slots.connections.home ?? null;
          const machine = job?.result?.ok ? runtime?.servers.get(job.result.target) ?? null : null;
          leaveSheet(() => {
            close();
            // 설치하는 동안 다른 함대로 옮겼으면, 머신이 붙은 함대로 돌아가서 만든다.
            if (!isHome && home) runtime?.servers.openFleet(home.id);
            requestCommodoreCreate(machine);
          });
        }}>{t("sidebar.commodore.createTitle")}</button>
      </>
    ) : (
      <>
        <button type="button" className={cancelClass} onClick={pickAgain}>{t(job?.via === "wsl" ? "screen.addDialog.another" : "screen.addDialog.changeAddress")}</button>
        {isRetryable(failure!) ? <button ref={actionRef} type="button" className={submitClass} disabled={busy} onClick={retry}>{t("screen.addDialog.retry")}</button> : null}
      </>
    );

  if (sheet) return <MobileSheet title={title} onClose={close} footer={foot} className="add-host-sheet">{body}</MobileSheet>;

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="add-host-overlay" role="presentation">
        <div className="add-host-scrim" role="presentation" aria-hidden="true" />
        <div ref={cardRef} className="add-host-card" role="dialog" aria-modal="true" aria-label={title} data-view={view}>
          <div className="add-host-head">
            <h2 className="add-host-title" aria-live="polite">{title}</h2>
            <button ref={closeRef} type="button" className="add-host-close" onClick={close} aria-label={t("common.close")}>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>

          {body}

          <div className="add-host-foot">
            {foot}
          </div>
        </div>
      </div>
    </PopupPortal>
  );

  function retry() { connect(job!); }
}

function SetupSteps({ job }: { readonly job: ServerSetupJob }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [job.step]);
  // 이미 쓰던 콘솔은 확인과 설치를 거치지 않는다.
  const steps = STEPS[job.via].filter((step) => !job.data?.inUse || step === "start" || step === "tunnel")
    .flatMap((step): readonly ServerSetupStep[] => step === "start" && job.data?.choice === "move" ? ["move", "start"] : [step]);
  const at = steps.indexOf(job.step);
  const seconds = Math.max(0, Math.floor((now - job.stepStartedAt) / 1000));
  return (
    <ol className="add-host-steps">
      {steps.map((step, index) => {
        const state = index < at ? "done" : index === at ? "on" : "todo";
        return (
          <li key={step} data-state={state} aria-current={state === "on" ? "step" : undefined}>
            <span className="add-host-mark" aria-hidden="true">
              {state === "done" ? <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg> : <i />}
            </span>
            <span>{t(worded(job.via, `screen.addDialog.step.${step}${state === "on" ? ".on" : ""}` as CoreMessageKey))}</span>
            {state === "on" ? <time>{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}</time> : null}
            {step === "move" && state === "on" ? <SetupMoveProgress job={job} /> : null}
          </li>
        );
      })}
    </ol>
  );
}

/** 서버가 할 수 없으면(systemd가 없거나 로그인 없이 켜 두는 것을 막은 서버) 할 수 없다고만 적는다. */
function SetupAutostart({ target, initial }: { readonly target: string; readonly initial: boolean | null }) {
  const t = useT();
  const setup = useOptionalScreenRuntime()?.slots.shell.managed?.servers ?? null;
  const [on, setOn] = useState(initial === true);
  const [busy, setBusy] = useState(false);
  if (initial === null || !setup) return <p className="add-host-note">{t("screen.addDialog.done.noAutostart")}</p>;
  return (
    <label className="add-host-check">
      <input type="checkbox" checked={on} disabled={busy} onChange={(event) => {
        const next = event.target.checked;
        setOn(next);
        setBusy(true);
        void setup.setAutostart(target, next).then((ok) => { if (!ok) setOn(!next); }, () => setOn(!next)).finally(() => setBusy(false));
      }} />
      <span>{t("screen.addDialog.done.autostart")}</span>
    </label>
  );
}

/** 창을 닫은 뒤 끝난 실패를 알린다. 성공은 사이드바에 콘솔이 나타나는 것으로 충분하다. */
export function ServerSetupNotice({ onOpen }: { readonly onOpen: (place: ServerSetupPlace) => void }) {
  const t = useT();
  const setup = useOptionalScreenRuntime()?.slots.shell.managed?.servers ?? null;
  const jobs = useSyncExternalStore(setup?.jobs.subscribe ?? noSubscription, () => setup?.jobs.get() ?? NO_JOBS);
  useOpenForDataChoice(jobs, onOpen);
  const failed = jobs.find((job) => job.result?.ok === false);
  if (!setup || !failed) return null;
  return (
    <div className="screen-add-notice" role="alert">
      <span>{t("screen.addDialog.notice", { name: failed.address })}</span>
      <button type="button" className="add-host-notice-open" onClick={() => onOpen(failed)}>{t("screen.addDialog.noticeOpen")}</button>
      <button type="button" onClick={() => setup.dismiss(failed)} aria-label={t("common.dismiss")}>×</button>
    </div>
  );
}

function failureKey(failure: ServerSetupFailure, part: "title" | "body"): CoreMessageKey {
  return `screen.addDialog.failed.${failure.reason}.${part}` as CoreMessageKey;
}
function isRetryable(failure: ServerSetupFailure): boolean {
  return !["os", "arch", "libc", "occupied-desktop"].includes(failure.reason);
}
const noSubscription = () => () => undefined;

/** 서버가 준 코드만 문장으로 바꾼다 — 모르는 코드는 지어내지 않고 가장 흔한 원인으로 되돌린다. */
function remoteHostErrorKey(code: string, submitted: string): CoreMessageKey {
  const known = ["remote_host_unreachable", "remote_host_fingerprint_mismatch", "remote_host_is_self"];
  if (known.includes(code)) {
    return `settings.remote.hosts.error.${code}` as CoreMessageKey;
  }
  return invalidLinkErrorKey(submitted);
}
