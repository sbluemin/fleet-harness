import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";

import type { ServerAddResult } from "../../../slots/index.js";
import { useT, type CoreMessageKey } from "../../../core/client/src/i18n/index.js";
import { describeServerAddResult } from "../../../core/client/src/runtime/server-add-result.js";
import { useOptionalScreenRuntime } from "../../../core/client/src/runtime/screen-context.js";
import { addRemoteHost } from "./remote-hosts.js";

type AddHostError =
  | { readonly kind: "empty" }
  | { readonly kind: "slot"; readonly result: Extract<ServerAddResult, { readonly ok: false }>; readonly submitted: string }
  | { readonly kind: "slotGeneric" }
  | { readonly kind: "legacy"; readonly code: string; readonly submitted: string };

/**
 * 액세스 링크 초안은 비밀 코드를 포함하므로 모듈 범위 메모리에만 둔다.
 * 저장소·로그·텔레메트리로 내보내지 않으며, 콘솔 추가가 성공하면 비운다.
 */
let draftAccessLink = "";

/** 테스트 격리 전용: 모듈 메모리 초안을 비운다. */
export function resetAddHostDraftForTest(): void {
  draftAccessLink = "";
}

function stripLineBreaks(value: string): string {
  return value.replace(/[\r\n]+/g, "");
}

function invalidLinkErrorKey(submitted: string): CoreMessageKey {
  return submitted.startsWith("fleet://")
    ? "screen.addError.linkTruncated"
    : "screen.addError.notAccessLink";
}

function BackIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 3.5L5.5 8l4.5 4.5" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function TerminalIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="4" width="15" height="11" rx="2" />
      <path d="M6 8.5l2 1.5-2 1.5M10 12h4" strokeLinecap="round" />
    </svg>
  );
}

function LinkIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M8.5 11.5a3 3 0 004.2 0l2.6-2.6a3 3 0 00-4.2-4.2l-1 1" />
      <path d="M11.5 8.5a3 3 0 00-4.2 0l-2.6 2.6a3 3 0 004.2 4.2l1-1" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3.5L10.5 8 6 12.5" />
    </svg>
  );
}

export interface AddHostDialogProps {
  readonly onClose: () => void;
  /** 닫힌 뒤 포커스가 돌아갈 자리. 되돌리기는 이 컴포넌트가 하고, 호출자는 자리만 알려 준다. */
  readonly openerRef?: RefObject<HTMLElement | null>;
  /** 경로 선택 없이 바로 액세스 링크 화면으로 연다(재페어링 등). */
  readonly initialStep?: "choose" | "link";
  /** 관리 콘솔 흐름에서 뒤로 돌아왔을 때 포커스를 둘 선택 행. */
  readonly initialFocusTarget?: "wsl" | "link";
  /** WSL 흐름에서 뒤로 가기를 눌렀을 때 이 팝업을 경로 선택으로 다시 여는 콜백. */
  readonly onReopenFromManaged?: () => void;
}

/**
 * 다른 콘솔을 추가하는 팝업.
 *
 * 호스트 스위처와 설정이 같은 창을 연다 — 관리 콘솔 추가(`slots.shell.managed.openAddManaged`)가
 * 있으면 경로 선택 화면으로 시작하고, 없으면 바로 액세스 링크 입력 화면을 연다.
 *
 * 링크는 여기서 풀지 않는다. `slots.connections.manage.add`가 있으면 런타임 슬롯에 그대로 넘기고,
 * 없으면 서버에 문자열 그대로 넘겨 서버가 인증서를 대조한 뒤에야 목록에 넣는다.
 */
export function AddHostDialog({
  onClose,
  openerRef,
  initialStep = "choose",
  initialFocusTarget,
  onReopenFromManaged,
}: AddHostDialogProps) {
  const t = useT();
  const layerId = usePopupLayerId();
  const linkInputId = useId();
  const linkFormId = useId();
  const runtime = useOptionalScreenRuntime();
  const manage = runtime?.slots.connections.manage ?? null;
  const managed = runtime?.slots.shell.managed ?? null;
  const hasManagedPath = Boolean(managed?.openAddManaged);
  const canChoose = hasManagedPath && initialStep !== "link";

  const [step, setStep] = useState<"choose" | "link">(() => (canChoose ? "choose" : "link"));
  const [link, setLink] = useState(() => draftAccessLink);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AddHostError | null>(null);
  // 같은 링크로 다시 눌러 같은 코드가 돌아와도 포커스는 되돌려야 하므로, 실패는 코드가
  // 아니라 횟수로 센다 — error만 보면 값이 같은 두 번째 실패에 effect가 돌지 않는다.
  const [failures, setFailures] = useState(0);

  const cardRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const wslChoiceRef = useRef<HTMLButtonElement>(null);
  const linkChoiceRef = useRef<HTMLButtonElement>(null);
  const prevStepRef = useRef(step);
  // 응답을 기다리는 동안에도 닫을 수 있다(닿지 않는 주소의 탐침은 몇 초를 끈다) — 닫힌 뒤
  // 도착한 결과로 사라진 화면을 되살리지 않기 위해 살아 있는지부터 본다.
  const aliveRef = useRef(true);
  // 그리고 닫기는 화면만 걷는 것이 아니라 요청도 끊는다 — 취소가 붙은 창이 요청을 계속
  // 보내면 취소했다고 믿은 콘솔이 목록에 남는다. 서버는 끊긴 요청의 링크를 기억하지 않는다.
  const abortRef = useRef<AbortController | null>(null);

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

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: onClose,
  });

  const initialFocusRef: RefObject<HTMLElement | null> = step === "choose"
    ? (initialFocusTarget === "link" ? linkChoiceRef : wslChoiceRef)
    : inputRef;

  usePopupFocus({
    open: true,
    layerId,
    containerRef: cardRef,
    initialFocusRef,
    returnFocusRef: openerRef,
    trapTab: true,
    restoreFocus: true,
  });

  // 카드 안에서 경로 선택 ↔ 링크 화면을 오갈 때 포커스를 옮긴다.
  useEffect(() => {
    if (prevStepRef.current === step) return;
    prevStepRef.current = step;
    if (step === "link") {
      inputRef.current?.focus();
    } else {
      linkChoiceRef.current?.focus();
    }
  }, [step]);

  // 실패 후 포커스는 렌더가 끝난 뒤에야 돌려줄 수 있다 — 비활성 입력은 포커스를 받지 않으므로
  // 같은 호출 안에서 focus()를 불러도 아무 일이 일어나지 않는다.
  useEffect(() => {
    if (failures === 0) return;
    inputRef.current?.focus();
    if (error?.kind !== "empty") {
      inputRef.current?.select();
    }
  }, [failures, error]);

  // `field-sizing: content` 미지원 브라우저(Safari·Firefox 등)에서는 입력 길이에 맞춰 높이를 보정한다.
  // CSS min-height(3줄)~max-height(8줄)가 상하한을 지킨다.
  useLayoutEffect(() => {
    if (step !== "link") return;
    const el = inputRef.current;
    if (!el) return;
    if (typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content")) {
      return;
    }
    el.style.height = "auto";
    if (el.scrollHeight > 0) {
      const borderY = Math.max(0, el.offsetHeight - el.clientHeight);
      el.style.height = `${el.scrollHeight + borderY}px`;
    }
  }, [link, step]);

  const updateLink = (next: string) => {
    const sanitized = stripLineBreaks(next);
    draftAccessLink = sanitized;
    setLink(sanitized);
  };

  const submitValue = (raw: string) => {
    if (busy) return;
    const value = stripLineBreaks(raw).trim();
    if (value.length === 0) {
      setError({ kind: "empty" });
      setFailures((count) => count + 1);
      return;
    }
    setBusy(true);
    setError(null);
    if (manage !== null) {
      void manage.add(value)
        .then((result) => {
          if (!aliveRef.current) return;
          const outcome = describeServerAddResult(result, t);
          if (outcome.kind === "added") {
            draftAccessLink = "";
            const home = runtime?.slots.connections.home ?? null;
            if (home === null) {
              runtime?.servers.select(outcome.id);
            } else {
              const added = runtime?.servers.get(outcome.id);
              if (added?.connection.status.get() === "open") {
                runtime?.servers.select(outcome.id);
              }
            }
            onClose();
            return;
          }
          if (outcome.kind === "canceled") {
            setBusy(false);
            return;
          }
          if (outcome.kind === "self") {
            if (runtime?.slots.connections.home) {
              runtime.servers.select(runtime.slots.connections.home.id);
            }
          }
          if (!result.ok) {
            setError({ kind: "slot", result, submitted: value });
          } else {
            setError({ kind: "slotGeneric" });
          }
          setBusy(false);
          setFailures((count) => count + 1);
        })
        .catch(() => {
          if (!aliveRef.current) return;
          setError({ kind: "slotGeneric" });
          setBusy(false);
          setFailures((count) => count + 1);
        });
      return;
    }
    void addRemoteHost(value, abortRef.current?.signal)
      .then(() => {
        if (!aliveRef.current) return;
        draftAccessLink = "";
        onClose();
      })
      .catch((cause: unknown) => {
        if (!aliveRef.current) return;
        setError({ kind: "legacy", code: cause instanceof Error ? cause.message : String(cause), submitted: value });
        setBusy(false);
        setFailures((count) => count + 1);
      });
  };

  const scanQr = () => {
    if (!manage?.scanAccessLink || busy) return;
    setBusy(true);
    setError(null);
    void manage.scanAccessLink()
      .then((scanned) => {
        if (!aliveRef.current) return;
        setBusy(false);
        if (scanned && scanned.trim().length > 0) {
          updateLink(scanned);
          submitValue(scanned);
        }
      })
      .catch(() => {
        if (!aliveRef.current) return;
        setError({ kind: "slotGeneric" });
        setBusy(false);
      });
  };

  const openManagedFlow = () => {
    if (!managed?.openAddManaged || busy) return;
    const onBack = onReopenFromManaged;
    managed.openAddManaged(onBack ? { onBack } : undefined);
    onClose();
  };

  const errorMessage = (() => {
    if (error === null) return null;
    if (error.kind === "empty") return t("screen.addError.empty");
    if (error.kind === "slotGeneric") return t("screen.addError.generic");
    if (error.kind === "legacy") {
      if (error.code === "pairing_target_invalid") {
        return t(invalidLinkErrorKey(error.submitted));
      }
      return t(remoteHostErrorKey(error.code, error.submitted));
    }
    if (error.result.reason === "pairing_target_invalid") {
      return t(invalidLinkErrorKey(error.submitted));
    }
    const outcome = describeServerAddResult(error.result, t);
    return outcome.kind === "error" || outcome.kind === "self" ? outcome.message : null;
  })();

  const showBack = step === "link" && canChoose;
  const heading = showBack ? t("screen.addDialog.choiceLinkTitle") : t("chrome.hosts.addTitle");

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="add-host-overlay" role="presentation">
        <div className="add-host-scrim" role="presentation" aria-hidden="true" />
        <div
          ref={cardRef}
          className="add-host-card"
          role="dialog"
          aria-modal="true"
          aria-label={t("chrome.hosts.addTitle")}
        >
          <div className="add-host-head">
            {showBack ? (
              <button
                type="button"
                className="add-host-back"
                disabled={busy}
                onClick={() => { setError(null); setStep("choose"); }}
                aria-label={t("screen.addDialog.back")}
              >
                <BackIcon />
              </button>
            ) : null}
            <h2 className="add-host-title">{heading}</h2>
            <button type="button" className="add-host-close" onClick={onClose} aria-label={t("common.close")}>
              <CloseIcon />
            </button>
          </div>

          {step === "choose" ? (
            <div className="add-host-body">
              <p className="add-host-lede">{t("screen.addDialog.chooseLede")}</p>
              <ul className="add-host-choices">
                <li>
                  <button
                    ref={wslChoiceRef}
                    type="button"
                    className="add-host-choice"
                    data-choice="wsl"
                    onClick={openManagedFlow}
                  >
                    <span className="add-host-choice-icon"><TerminalIcon /></span>
                    <span className="add-host-choice-copy">
                      <strong>{t("screen.addDialog.choiceWslTitle")}</strong>
                      <small>{t("screen.addDialog.choiceWslDesc")}</small>
                    </span>
                    <span className="add-host-choice-chevron"><ChevronIcon /></span>
                  </button>
                </li>
                <li>
                  <button
                    ref={linkChoiceRef}
                    type="button"
                    className="add-host-choice"
                    data-choice="link"
                    onClick={() => { setError(null); setStep("link"); }}
                  >
                    <span className="add-host-choice-icon"><LinkIcon /></span>
                    <span className="add-host-choice-copy">
                      <strong>{t("screen.addDialog.choiceLinkTitle")}</strong>
                      <small>{t("screen.addDialog.choiceLinkDesc")}</small>
                    </span>
                    <span className="add-host-choice-chevron"><ChevronIcon /></span>
                  </button>
                </li>
              </ul>
            </div>
          ) : (
            <>
              <form
                id={linkFormId}
                className="add-host-body add-host-field"
                onSubmit={(event) => { event.preventDefault(); submitValue(link); }}
              >
                {manage === null ? (
                  <p className="add-host-lede">{t("chrome.hosts.addLede")}</p>
                ) : null}
                <label className="add-host-label" htmlFor={linkInputId}>
                  {t("settings.remote.hosts.addLabel")}
                </label>
                <textarea
                  id={linkInputId}
                  ref={inputRef}
                  rows={3}
                  value={link}
                  placeholder={t("settings.remote.hosts.addPlaceholder")}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={4096}
                  disabled={busy}
                  onChange={(event) => updateLink(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      submitValue(link);
                    }
                  }}
                />
                <p className="add-host-error" role="alert">
                  {errorMessage ?? ""}
                </p>
                <p className="add-host-note">{t("screen.addDialog.linkHint")}</p>
              </form>
              <div className="add-host-foot">
                {manage?.scanAccessLink ? (
                  <button type="button" className="add-host-cancel add-host-qr" disabled={busy} onClick={scanQr}>
                    {t("screen.servers.scanQr")}
                  </button>
                ) : null}
                <button type="button" className="add-host-cancel" onClick={onClose}>
                  {t("common.cancel")}
                </button>
                <button type="submit" form={linkFormId} className="add-host-submit" disabled={busy}>
                  {busy ? t("settings.remote.hosts.adding") : t("settings.remote.hosts.add")}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </PopupPortal>
  );
}

/** 서버가 준 코드만 문장으로 바꾼다 — 모르는 코드는 지어내지 않고 가장 흔한 원인으로 되돌린다. */
function remoteHostErrorKey(code: string, submitted: string): CoreMessageKey {
  const known = ["remote_host_unreachable", "remote_host_fingerprint_mismatch", "remote_host_is_self"];
  if (known.includes(code)) {
    return `settings.remote.hosts.error.${code}` as CoreMessageKey;
  }
  return invalidLinkErrorKey(submitted);
}
