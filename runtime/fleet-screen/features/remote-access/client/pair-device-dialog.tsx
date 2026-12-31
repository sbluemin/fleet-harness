import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import qrcode from "qrcode-generator";

import { fetchRemoteAccessStatus } from "../../settings/client/global-settings-api.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { renderMessage, useT } from "../../../core/client/src/i18n/index.js";
import { MobileSheet } from "../../../core/client/src/chrome/mobile/mobile-sheet.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { useMobileOverlayBack } from "../../settings/client/mobile-overlay-back.js";
import type { RemoteAccessLink } from "./contracts.js";

/** 붙었는지 보려고 설정 화면을 다시 읽게 하지 않으려면 이 창이 스스로 확인해야 한다. */
const POLL_INTERVAL_MS = 2_000;

/**
 * QR의 목표 변 길이. 실제 크기는 QrCode가 모듈 정수배로 내려 맞추므로 이 값보다 조금 작다.
 * 흔한 v13 심볼(여백 포함 77모듈)에서 모듈당 4px가 나오는 자리를 골랐다.
 */
const QR_TARGET_PX = 320;

/** `expired`는 시간이 다한 경우만이 아니라 회수와 신원 갱신까지 아우른다 — 사용자에게는 모두 "이 링크로는 더 붙을 수 없다"는 하나의 결말이다. */
type PairPhase = "waiting" | "paired" | "expired";

/**
 * 방금 만든 액세스 링크를 그 자리에서 폰에 넘기는 창.
 *
 * 발급과 전달이 갈라져 있는 것이 이 창이 생긴 이유다. 링크만 띄우면 남은 일은 전부 제품 밖에서
 * 일어난다 — 복사해서 메신저로 보내는 그 경로가, 같은 화면이 "신뢰하는 경로로만 보내라"고
 * 경고하는 바로 그 경로다. 카메라는 같은 방 안에서만 닿으므로 그 경고를 어기지 않는다.
 *
 * 성사를 여기서 확인하는 것도 같은 이유다. 확인이 표에만 있으면 사용자는 창을 닫고 표를 다시
 * 읽어야 하고, 그 사이 15분짜리 링크가 살아 있는지는 아무도 말해 주지 않는다.
 */
export function PairDeviceDialog({ link, onClose, openerRef }: {
  readonly link: RemoteAccessLink;
  readonly onClose: () => void;
  /** 닫힌 뒤 포커스가 돌아갈 자리. 되돌리기는 이 컴포넌트가 하고, 호출자는 자리만 알려 준다. */
  readonly openerRef?: RefObject<HTMLElement | null>;
}) {
  const t = useT();
  const machine = useMachine();
  const layerId = usePopupLayerId();
  const [remainingMs, setRemainingMs] = useState(() => Math.max(0, link.expiresAt - Date.now()));
  const [phase, setPhase] = useState<PairPhase>(() => (link.expiresAt <= Date.now() ? "expired" : "waiting"));
  const [pairedDevice, setPairedDevice] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // 순서가 계약이다 — inert 해제를 `usePopupFocus`보다 앞선 layout effect에 두어
  // 닫힐 때 `.console-shell.inert`를 먼저 푼 뒤 `openerRef` 포커스 복원이 실행되게 한다.
  useLayoutEffect(() => {
    const shell = document.querySelector<HTMLElement>(".console-shell");
    const previousInert = shell?.inert ?? false;
    if (shell) shell.inert = true;
    return () => {
      if (shell) shell.inert = previousInert;
    };
  }, []);

  // 폰에서는 하단 시트로 선다. 덮개·닫기·초점은 시트가 소유한다.
  const sheet = useViewMode().effective === "mobile";
  useMobileOverlayBack(sheet, onClose);

  usePopupDismiss({
    open: !sheet,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: onClose,
  });

  usePopupFocus({
    open: !sheet,
    layerId,
    containerRef: cardRef,
    initialFocusRef: closeRef,
    returnFocusRef: openerRef,
    trapTab: true,
    restoreFocus: true,
  });

  // 남은 시간은 만료 시각에서 다시 계산한다 — 흘려보낸 초를 세면 탭이 잠든 사이 시계가 어긋난다.
  useEffect(() => {
    if (phase === "paired") return;
    const tick = () => {
      const left = Math.max(0, link.expiresAt - Date.now());
      setRemainingMs(left);
      if (left === 0) setPhase((current) => (current === "paired" ? current : "expired"));
    };
    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => window.clearInterval(timer);
  }, [link.expiresAt, phase]);

  /**
   * 성사는 두 사실이 함께 성립할 때만 인정한다 — 이 링크가 미사용 목록에서 빠졌고, 그 순간
   * 기기가 하나 늘었다는 것.
   *
   * 어느 한쪽만 보면 각각 다른 방향으로 틀린다. 기기 수만 보면, 화면이 기기마다 새 링크를
   * 만들라고 안내하므로 미사용 링크가 여럿인 것이 정상인데 다른 링크로 붙은 기기가 이 창을
   * 성공으로 만들어 아직 쓰지 않은 QR을 거두게 한다. 링크의 부재만 보면, 다른 창에서 이 링크를
   * 회수하거나 신원을 갱신했을 때도 아무도 붙지 않은 채 목록에서 빠지므로 거짓 성공이 된다.
   *
   * 둘을 함께 요구하면 그 두 경우가 모두 걸러지고, 남는 것은 만료뿐이라 시계로 가른다.
   *
   * 서버는 이 링크가 소비된 것인지 회수된 것인지를 따로 알려 주지 않고, 어느 기기가 이 링크로
   * 붙었는지도 말해 주지 않는다. 그래서 첫 조회에서 이미 빠져 있던 경우 — 비교할 직전 상태가
   * 없는 그 한 자리 — 만 근사로 남는다.
   */
  useEffect(() => {
    if (phase !== "waiting") return;
    const controller = new AbortController();
    // 직전 조회의 기기들. null은 아직 한 번도 못 봤다는 뜻이며, 판정을 근사로 낮추는 유일한 자리다.
    let seen: ReadonlySet<string> | null = null;
    let stopped = false;

    const poll = () => {
      void fetchRemoteAccessStatus(controller.signal, machine)
        .then((status) => {
          if (stopped) return;
          if (status.links.some((entry) => entry.id === link.id)) {
            seen = new Set(status.devices.map((device) => device.id));
            return;
          }
          if (Date.now() >= link.expiresAt) {
            setPhase("expired");
            return;
          }
          const arrived = seen === null
            ? null
            : status.devices.find((device) => !seen!.has(device.id)) ?? null;
          if (seen !== null && arrived === null) {
            // 만료 전에 빠졌는데 늘어난 기기가 없다 — 회수되었거나 신원이 갱신되었다.
            // 어느 쪽이든 이 링크로는 더 붙을 수 없으므로 성사로 읽지 않는다.
            setPhase("expired");
            return;
          }
          const newest = [...status.devices].sort((left, right) => right.pairedAt - left.pairedAt)[0] ?? null;
          setPairedDevice((arrived ?? newest)?.device ?? null);
          setPhase("paired");
        })
        .catch(() => {
          // 폴링 실패는 상태를 뒤집지 않는다. 붙지 않았다고 단정하면, 실제로 붙은 기기를
          // 두고 사용자가 링크를 하나 더 만들게 된다.
        });
    };

    poll();
    const timer = window.setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [link.expiresAt, link.id, machine, phase]);

  const copy = () => {
    void navigator.clipboard.writeText(link.link).then(() => setCopied(true)).catch(() => setCopied(false));
  };

  // 폰은 시트 안쪽 폭(좌우 16씩)을 넘지 않는다. 그보다 큰 판은 접은 화면에서 옆으로 잘려 읽히지 않는다.
  const qrSize = sheet ? Math.min(QR_TARGET_PX, window.innerWidth - 32) : QR_TARGET_PX;
  const body = (
    <>
      <div className="pair-body">
        <div className="pair-symbol" data-phase={phase}>
          {phase === "waiting"
            ? <QrCode value={link.link} size={qrSize} label={t("settings.remote.pair.qrLabel")} />
            : <p className="pair-symbol-void">{t(phase === "paired" ? "settings.remote.pair.symbolDone" : "settings.remote.pair.symbolExpired")}</p>}
        </div>

        <div className="pair-side">
          <ol className="pair-steps">
            <li><span className="pair-step-index">1</span><span>{t("settings.remote.pair.step1")}</span></li>
            <li><span className="pair-step-index">2</span><span>{t("settings.remote.pair.step2")}</span></li>
            <li><span className="pair-step-index">3</span><span>{t("settings.remote.pair.step3")}</span></li>
          </ol>

          {phase === "waiting" ? <PairExpiry remainingMs={remainingMs} /> : null}

          <p className={`pair-state is-${phase}`} role="status">
            {phase === "paired"
              ? renderMessage(t("settings.remote.pair.paired"), { device: pairedDevice ?? t("settings.remote.table.unnamedDevice") })
              : phase === "expired"
                ? t("settings.remote.pair.expired")
                : t("settings.remote.pair.waiting")}
          </p>

          {link.access === "full" && phase === "waiting"
            ? <p className="pair-warning">{t("settings.remote.warning")}</p>
            : null}
        </div>
      </div>

      {/*
        QR을 읽을 수 없는 자리도 있다 — 카메라가 없는 기기, 화면을 공유 중인 회의, 원격 데스크톱.
        링크 문자열은 접어 두되 없애지는 않는다. 이 창이 기존의 붙여넣기 경로를 막으면,
        QR이 실패한 사람에게 남는 길이 사라진다.
      */}
      {phase === "waiting" ? (
        <div className="pair-fallback">
          {revealed ? (
            <div className="pair-link-field">
              <input readOnly value={link.link} aria-label={t("settings.remote.linkLabel")} onFocus={(event) => event.currentTarget.select()} />
              <button type="button" onClick={copy}>{copied ? t("settings.remote.copied") : t("settings.remote.copy")}</button>
            </div>
          ) : (
            <button type="button" className="pair-reveal" onClick={() => setRevealed(true)}>
              {t("settings.remote.pair.reveal")}
            </button>
          )}
        </div>
      ) : null}
    </>
  );

  if (sheet) {
    return (
      <MobileSheet title={t("settings.remote.pair.title")} onClose={onClose}>
        <div data-person-only="" className="pair-sheet">{body}</div>
      </MobileSheet>
    );
  }

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div data-person-only="" className="pair-overlay" role="presentation">
        <div className="pair-scrim" role="presentation" aria-hidden="true" />
        <div
          ref={cardRef}
          className="pair-card"
          role="dialog"
          aria-modal="true"
          aria-label={t("settings.remote.pair.title")}
        >
        <div className="pair-head">
          <h2 className="pair-title">{t("settings.remote.pair.title")}</h2>
          <button ref={closeRef} type="button" className="pair-close" onClick={onClose} aria-label={t("common.close")}>×</button>
        </div>

        {body}
      </div>
      </div>
    </PopupPortal>
  );
}

/**
 * 남은 시간은 문장이 아니라 게이지로 준다. 15분이라는 제약은 숫자로 읽을 때는 압박이지만,
 * 줄어드는 길이로 볼 때는 안내가 된다 — 지금 서두를 일인지 아닌지가 한눈에 갈린다.
 */
function PairExpiry({ remainingMs }: { readonly remainingMs: number }) {
  const t = useT();
  const total = REMOTE_GRANT_TTL_MS;
  const ratio = Math.max(0, Math.min(1, remainingMs / total));
  const minutes = Math.floor(remainingMs / 60_000);
  const seconds = Math.floor((remainingMs % 60_000) / 1_000);
  const urgent = remainingMs <= URGENT_THRESHOLD_MS;

  return (
    <div className="pair-expiry" data-urgent={urgent ? "true" : "false"}>
      <div className="pair-expiry-row">
        <span className="pair-expiry-label">{t("settings.remote.pair.expiresIn")}</span>
        <span className="pair-expiry-time">{`${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`}</span>
      </div>
      <div className="pair-expiry-track">
        <div className="pair-expiry-fill" style={{ width: `${(ratio * 100).toFixed(1)}%` }} />
      </div>
    </div>
  );
}

/** 서버의 기본 유효 기간(auth.ts)과 같은 값이다. 게이지의 가득 찬 상태가 그 시간을 뜻한다. */
const REMOTE_GRANT_TTL_MS = 15 * 60 * 1_000;
/** 남은 시간이 이보다 적으면 게이지가 색으로도 말한다 — 숫자를 읽지 않는 사람에게도 보이도록. */
const URGENT_THRESHOLD_MS = 3 * 60 * 1_000;

/**
 * 액세스 링크를 광학 채널에 싣는 심볼.
 *
 * 링크를 폰으로 옮기는 수단이 클립보드뿐이면, "신뢰하는 경로로만 보내라"는 경고를 읽은 사람이
 * 곧바로 메신저에 그 자격을 붙여넣게 된다. 카메라는 같은 방 안에서만 성립하는 경로라 그
 * 경고와 어긋나지 않는다 — 이 컴포넌트가 존재하는 이유다.
 *
 * 색은 테마를 따르지 않는다. QR은 밝은 바탕에 어두운 모듈이라는 전제로 읽히고, 반전 심볼은
 * 규격 밖이라 읽히는 스캐너가 많을 뿐 보장이 없다. 자격을 옮기는 한 번의 시도가 테마 설정에
 * 따라 실패하면 안 되므로 --qr-* 토큰은 테마 오버라이드 밖에 고정한다(design-contract가 그
 * 고정을 지킨다).
 */
export function QrCode({ value, size, label }: {
  readonly value: string;
  /**
   * 목표 변 길이(CSS 픽셀). 실제로는 이 값을 넘지 않는 모듈 정수배로 내려 맞춘다 — 아래 주석 참조.
   */
  readonly size: number;
  readonly label: string;
}) {
  const symbol = useMemo(() => encode(value), [value]);
  if (symbol === null) return null;

  /**
   * 모듈이 정수 픽셀에 떨어지지 않으면 셀 경계가 반 픽셀에 걸려 흐려지고, 그 흐린 경계에서
   * 디코딩이 실패한다(실측으로 잡힌 결함 — 2.1px/모듈에서 화면 캡처가 읽히지 않았다).
   * 심볼 버전은 링크 길이를 따라 움직이므로 크기를 상수로 박을 수 없다. 대신 목표 크기를
   * 넘지 않는 가장 큰 정수배로 내려 맞춘다.
   */
  const scale = Math.max(MIN_MODULE_PX, Math.floor(size / symbol.span));
  const rendered = scale * symbol.span;

  return (
    <div className="qr-plate" style={{ width: rendered, height: rendered }}>
      <svg
        className="qr-symbol"
        viewBox={`0 0 ${symbol.span} ${symbol.span}`}
        width={rendered}
        height={rendered}
        role="img"
        aria-label={label}
        shapeRendering="crispEdges"
      >
        <path d={symbol.path} />
      </svg>
    </div>
  );
}

/**
 * 화면의 심볼을 카메라로 읽으려면 모듈 하나가 최소 몇 픽셀은 되어야 한다. 목표 크기가 작아
 * 정수배가 이 아래로 떨어지면 크기를 줄이는 대신 판을 키운다 — 읽히지 않는 QR은 자리만 차지한다.
 */
const MIN_MODULE_PX = 3;

/** 조용한 여백은 규격이 4모듈을 요구한다 — 좁히면 스캐너가 심볼의 끝을 찾지 못한다. */
const QUIET_ZONE = 4;

interface QrSymbol {
  /** 여백을 포함한 한 변의 모듈 수. viewBox의 단위가 곧 모듈이다. */
  readonly span: number;
  readonly path: string;
}

/**
 * 버전은 자동으로 고른다. 액세스 링크는 라벨과 엔드포인트 길이에 따라 늘고 줄어서, 고정 버전을
 * 박아 두면 라벨이 긴 콘솔에서 인코딩이 통째로 실패한다.
 *
 * 정정 수준은 M이다. 화면에 그리는 심볼은 인쇄물처럼 훼손되지 않으므로 H까지 올릴 이유가 없고,
 * 올린 만큼 모듈이 촘촘해져 오히려 작은 화면에서 읽기 어려워진다.
 */
function encode(value: string): QrSymbol | null {
  if (value.length === 0) return null;
  let qr;
  try {
    qr = qrcode(0, "M");
    qr.addData(value, "Byte");
    qr.make();
  } catch {
    // 용량을 넘긴 링크는 그릴 수 없다. 링크 문자열 자체는 화면에 남아 있으므로 여기서는
    // 조용히 물러나고, 붙여넣기라는 경로를 그대로 둔다.
    return null;
  }

  const count = qr.getModuleCount();
  const span = count + QUIET_ZONE * 2;
  // 어두운 모듈을 행 단위 런으로 묶어 path 하나로 그린다 — 모듈마다 rect를 만들면 큰 심볼에서
  // 수천 개의 노드가 생기고, 그 비용은 다이얼로그가 열리는 순간에 그대로 드러난다.
  let path = "";
  for (let row = 0; row < count; row += 1) {
    let column = 0;
    while (column < count) {
      if (!qr.isDark(row, column)) {
        column += 1;
        continue;
      }
      let run = 1;
      while (column + run < count && qr.isDark(row, column + run)) run += 1;
      path += `M${column + QUIET_ZONE} ${row + QUIET_ZONE}h${run}v1h-${run}z`;
      column += run;
    }
  }
  return { span, path };
}
