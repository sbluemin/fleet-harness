import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";

import { CONSOLE_WSL_CAPABILITY } from "@fleet-console/protocol/desktop/console-section";

import type { ServerAddResult } from "../../../slots/index.js";
import { useDesktopHomeOrigin } from "../../../core/client/src/integration/desktop-shell.js";
import { useT, type CoreMessageKey } from "../../../core/client/src/i18n/index.js";
import { describeServerAddResult } from "../../../core/client/src/runtime/server-add-result.js";
import { useOptionalScreenRuntime } from "../../../core/client/src/runtime/screen-context.js";
import { AddWslConsole } from "./add-wsl-console.js";
import { addRemoteHost } from "./remote-hosts.js";

type AddHostError =
  | { readonly kind: "slot"; readonly result: Extract<ServerAddResult, { readonly ok: false }> }
  | { readonly kind: "slotGeneric" }
  | { readonly kind: "legacy"; readonly code: string };

/**
 * 액세스 링크 한 줄을 받아 다른 콘솔을 목록에 넣는 팝업.
 *
 * 호스트 스위처와 설정이 같은 창을 연다 — 링크를 붙여넣는 일은 호스트를 고르는 자리에서
 * 시작되므로 스위처가 주 입구이고, 설정은 목록을 관리하다 하나 더 붙이는 곁문이다. 입구가
 * 둘이어도 입력 화면은 하나여야 한다: 폼이 두 벌이면 오류 문장과 검증이 갈라진다.
 *
 * 링크는 여기서 풀지 않는다. `slots.connections.manage.add`가 있으면 런타임 슬롯에 그대로 넘기고,
 * 없으면 서버에 문자열 그대로 넘겨 서버가 인증서를 대조한 뒤에야 목록에 넣는다.
 */
export function AddHostDialog({ onClose, openerRef }: {
  readonly onClose: () => void;
  /** 닫힌 뒤 포커스가 돌아갈 자리. 되돌리기는 이 컴포넌트가 하고, 호출자는 자리만 알려 준다. */
  readonly openerRef?: RefObject<HTMLElement | null>;
}) {
  const t = useT();
  const layerId = usePopupLayerId();
  const runtime = useOptionalScreenRuntime();
  const manage = runtime?.slots.connections.manage ?? null;
  const managed = runtime?.slots.shell.managed ?? null;
  // WSL 배포판은 Windows의 Desktop이 집 Console의 덮개에서 이 카드를 열었을 때만 고를 수 있다 — 그 밖에서는 물을 셸이 없다.
  const shell = useDesktopHomeOrigin();
  const wsl = !managed?.openAddManaged
    && shell.capabilities.includes(CONSOLE_WSL_CAPABILITY)
    && new URLSearchParams(location.search).get("desktop-surface") === "host-picker";
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AddHostError | null>(null);
  // 같은 링크로 다시 눌러 같은 코드가 돌아와도 포커스는 되돌려야 하므로, 실패는 코드가
  // 아니라 횟수로 센다 — error만 보면 값이 같은 두 번째 실패에 effect가 돌지 않는다.
  const [failures, setFailures] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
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

  usePopupFocus({
    open: true,
    layerId,
    containerRef: cardRef,
    initialFocusRef: inputRef,
    returnFocusRef: openerRef,
    trapTab: true,
    restoreFocus: true,
  });

  // 실패 후 포커스는 렌더가 끝난 뒤에야 돌려줄 수 있다 — 비활성 입력은 포커스를 받지 않으므로
  // 같은 호출 안에서 focus()를 불러도 아무 일이 일어나지 않는다.
  useEffect(() => {
    if (failures === 0) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [failures]);

  const submitValue = (raw: string) => {
    const value = raw.trim();
    if (value.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    if (manage !== null) {
      void manage.add(value)
        .then((result) => {
          if (!aliveRef.current) return;
          const outcome = describeServerAddResult(result, t);
          if (outcome.kind === "added") {
            runtime?.servers.select(outcome.id);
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
            setError({ kind: "slot", result });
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
      .then(() => { if (aliveRef.current) onClose(); })
      .catch((cause: unknown) => {
        if (!aliveRef.current) return;
        setError({ kind: "legacy", code: cause instanceof Error ? cause.message : String(cause) });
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
          setLink(scanned);
          submitValue(scanned);
        }
      })
      .catch(() => {
        if (!aliveRef.current) return;
        setError({ kind: "slotGeneric" });
        setBusy(false);
      });
  };

  const errorMessage = (() => {
    if (error === null) return null;
    if (error.kind === "slotGeneric") return t("screen.addError.generic");
    if (error.kind === "legacy") return t(remoteHostErrorKey(error.code));
    const outcome = describeServerAddResult(error.result, t);
    return outcome.kind === "error" || outcome.kind === "self" ? outcome.message : null;
  })();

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
          <h2 className="add-host-title">{t("chrome.hosts.addTitle")}</h2>
          <button type="button" className="add-host-close" onClick={onClose} aria-label={t("common.close")}>×</button>
        </div>
        <p className="add-host-lede">{t(manage !== null ? "screen.addDialog.lede" : "chrome.hosts.addLede")}</p>

        <form
          className="add-host-field"
          onSubmit={(event) => { event.preventDefault(); submitValue(link); }}
        >
          <input
            ref={inputRef}
            value={link}
            aria-label={t("settings.remote.hosts.addLabel")}
            placeholder={t("settings.remote.hosts.addPlaceholder")}
            autoComplete="off"
            spellCheck={false}
            maxLength={4096}
            disabled={busy}
            onChange={(event) => setLink(event.target.value)}
          />
          <div className="add-host-actions">
            {manage?.scanAccessLink ? (
              <button type="button" className="add-host-cancel add-host-qr" disabled={busy} onClick={scanQr}>
                {t("screen.servers.scanQr")}
              </button>
            ) : null}
            <button type="button" className="add-host-cancel" onClick={onClose}>{t("common.cancel")}</button>
            <button type="submit" className="add-host-submit" disabled={busy || link.trim().length === 0}>
              {busy ? t("settings.remote.hosts.adding") : t("settings.remote.hosts.add")}
            </button>
          </div>
        </form>

        {errorMessage ? <p className="add-host-error" role="alert">{errorMessage}</p> : null}
        <p className="add-host-note">{t("settings.remote.hosts.pinned")}</p>
        {managed?.openAddManaged ? (
          <div className="add-host-managed-row">
            <button
              type="button"
              className="add-host-cancel"
              disabled={busy}
              onClick={() => { managed.openAddManaged?.(); onClose(); }}
            >
              {t("screen.servers.addManaged")}
            </button>
          </div>
        ) : null}
        {wsl ? <AddWslConsole onAdded={onClose} /> : null}
      </div>
      </div>
    </PopupPortal>
  );
}

/** 서버가 준 코드만 문장으로 바꾼다 — 모르는 코드는 지어내지 않고 가장 흔한 원인으로 되돌린다. */
function remoteHostErrorKey(code: string): CoreMessageKey {
  const known = ["pairing_target_invalid", "remote_host_unreachable", "remote_host_fingerprint_mismatch", "remote_host_is_self"];
  return (known.includes(code) ? `settings.remote.hosts.error.${code}` : "settings.remote.hosts.error.pairing_target_invalid") as CoreMessageKey;
}
