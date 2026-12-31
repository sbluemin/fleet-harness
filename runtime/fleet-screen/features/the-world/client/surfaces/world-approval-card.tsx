import { memo, useEffect, useState, type KeyboardEvent, type ReactNode } from "react";

import type {
  WorldAdmiralDelegatedAskSummary,
  WorldApprovalDecision,
  WorldQuestApprovalSummary,
} from "../../shared/world-types.js";
import { useT } from "../../../../core/client/src/i18n/index.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { WorldIcon } from "./world-icons.js";
import "./world-approval.css";

export const APPROVAL_HOLD_SECONDS = 240;
export const APPROVAL_LOW_SECONDS = 30;

export function formatApprovalRemaining(seconds: number): string {
  const clamped = Math.max(0, seconds);
  return `${Math.floor(clamped / 60)}:${String(clamped % 60).padStart(2, "0")}`;
}

export function secondsUntilExpiry(expiresAt: number | undefined, now: number): number | undefined {
  if (expiresAt === undefined) return undefined;
  return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

function ignoreApprovalRepeat(event: KeyboardEvent<HTMLElement>): void {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
  }
}

export function useApprovalClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

function describeComputerTool(
  tool: string,
  t: ReturnType<typeof getWorldT>,
): { readonly label: string; readonly raw: string } {
  switch (tool) {
    case "computer_apps":
      return { label: t("theWorld.approval.toolApps"), raw: tool };
    case "computer_open":
      return { label: t("theWorld.approval.toolOpen"), raw: tool };
    case "computer_state":
      return { label: t("theWorld.approval.toolState"), raw: tool };
    case "computer_action":
      return { label: t("theWorld.approval.toolAction"), raw: tool };
    case "computer_verify":
      return { label: t("theWorld.approval.toolVerify"), raw: tool };
    case "computer_session":
      return { label: t("theWorld.approval.toolSession"), raw: tool };
    default:
      return { label: tool, raw: tool };
  }
}

export interface WorldApprovalItemProps {
  readonly approval: WorldQuestApprovalSummary;
  readonly deps: Pick<
    TheWorldClientDeps,
    "commodore" | "answerApproval" | "renderApprovalDiff" | "renderApprovalLifeRing"
  >;
  readonly now: number;
  readonly headerExtra?: ReactNode;
  readonly onFocusActor?: ((actorId: string) => void) | undefined;
  readonly allowTestId?: string | undefined;
  readonly denyTestId?: string | undefined;
  readonly focusTestId?: string | undefined;
}

export const WorldApprovalItem = memo(function WorldApprovalItem({
  approval,
  deps,
  now,
  headerExtra,
  onFocusActor,
  allowTestId,
  denyTestId,
  focusTestId,
}: WorldApprovalItemProps) {
  const t = getWorldT(deps.commodore.language());
  const [pending, setPending] = useState(false);
  const coreT = useT();
  const [errorKind, setErrorKind] = useState<"failed" | "experiment_disabled" | null>(null);

  const isComputerUse = approval.type === "computer.use";
  const isCommodoreDesc = approval.type === "commodore.description";
  const isBrowserHandoff = approval.type === "browser.handoff";
  const allowDecision: WorldApprovalDecision = isComputerUse ? "always" : "approve";
  const denyDecision: WorldApprovalDecision = isComputerUse ? "declined" : "reject";

  const leftSeconds = secondsUntilExpiry(approval.expiresAt, now);
  const isLow = leftSeconds !== undefined && leftSeconds <= APPROVAL_LOW_SECONDS;

  const typeLabel = isComputerUse
    ? t("theWorld.approval.typeComputerUse")
    : isCommodoreDesc
      ? t("theWorld.approval.typeCommodoreDesc")
      : isBrowserHandoff
        ? t("theWorld.approval.typeBrowserHandoff")
        : approval.type || t("theWorld.approval.typeGeneric");

  const subjectLine = isCommodoreDesc
    ? (approval.proposerName && approval.targetName
        ? t("theWorld.approval.proposerToTarget", {
            proposer: approval.proposerName,
            target: approval.targetName,
          })
        : approval.targetName ?? approval.proposerName ?? approval.subjectName ?? null)
    : (approval.subjectName ?? null);

  const submitDecision = (decision: WorldApprovalDecision) => {
    if (pending) return;
    if (!deps.answerApproval) {
      setErrorKind("failed");
      return;
    }
    setPending(true);
    setErrorKind(null);
    playDistrictSelect();
    void deps.answerApproval(approval.id, decision)
      .catch((caught: unknown) => {
        setErrorKind(
          caught instanceof Error && caught.message === "experiment_disabled"
            ? "experiment_disabled"
            : "failed",
        );
      })
      .finally(() => {
        setPending(false);
      });
  };

  const diffNode = isCommodoreDesc
    ? (deps.renderApprovalDiff?.({
        now: approval.currentText ?? null,
        after: approval.proposedText ?? null,
        nowLabel: t("theWorld.approval.diffNow"),
        afterLabel: t("theWorld.approval.diffAfter"),
        none: t("theWorld.approval.diffNone"),
      }) ?? (
        <div className="approval-diff">
          <div className="approval-diff-line">
            <span className="approval-diff-tag">{t("theWorld.approval.diffNow")}</span>
            <span className="approval-diff-body">
              {approval.currentText ?? <span className="approval-none">{t("theWorld.approval.diffNone")}</span>}
            </span>
          </div>
          <div className="approval-diff-line is-after">
            <span className="approval-diff-tag">{t("theWorld.approval.diffAfter")}</span>
            <span className="approval-diff-body">
              {approval.proposedText ?? <span className="approval-none">{t("theWorld.approval.diffNone")}</span>}
            </span>
          </div>
        </div>
      ))
    : null;

  const tools = approval.tools?.filter((tool) => tool.trim().length > 0) ?? [];
  const requestedBy = approval.requestedBy?.filter((name) => name.trim().length > 0) ?? [];

  return (
    <div onKeyDown={ignoreApprovalRepeat}>
      <div className="the-world-approval-card-header">
        <div className="the-world-approval-card-header-left">
          <span className="the-world-approval-type-pill">
            <WorldIcon name={isComputerUse ? "tool" : "warning"} size={12} tone="inherit" />
            <span>{typeLabel}</span>
          </span>
          {isCommodoreDesc && approval.replaced ? (
            <span className="the-world-approval-replaced-badge" data-testid="world-approval-replaced">
              {t("theWorld.approval.replacedBadge")}
            </span>
          ) : null}
        </div>
        <div className="the-world-approval-card-header-right">
          {leftSeconds !== undefined ? (
            <span className={`the-world-approval-timer${isLow ? " is-low" : ""}`} data-testid="world-approval-timer">
              {deps.renderApprovalLifeRing?.({ seconds: leftSeconds, total: APPROVAL_HOLD_SECONDS }) ?? null}
              <span>{t("theWorld.approval.remaining", { time: formatApprovalRemaining(leftSeconds) })}</span>
            </span>
          ) : null}
          {headerExtra}
        </div>
      </div>

      {subjectLine ? (
        <div className="the-world-approval-subject-row" style={{ marginTop: 6 }}>
          <span className="the-world-approval-subject" title={subjectLine}>
            {subjectLine}
          </span>
        </div>
      ) : null}

      {isBrowserHandoff && approval.browserReason ? (
        <p className="the-world-approval-lead" style={{ marginTop: 6 }}>
          {approval.browserReason}
        </p>
      ) : null}

      {isComputerUse ? (
        <p className="the-world-approval-lead" style={{ marginTop: 6 }}>
          {t("theWorld.approval.computerLead")}
        </p>
      ) : null}

      {isComputerUse && (tools.length > 0 || requestedBy.length > 0) ? (
        <div className="the-world-approval-meta-block" style={{ marginTop: 7 }}>
          {tools.length > 0 ? (
            <div className="the-world-approval-meta-row">
              <span className="the-world-approval-meta-label">{t("theWorld.approval.toolsLabel")}</span>
              <div className="the-world-approval-tools">
                {tools.map((tool) => {
                  const info = describeComputerTool(tool, t);
                  return (
                    <span key={tool} className="the-world-approval-tool-chip" title={info.raw}>
                      <span className="the-world-approval-tool-name">{info.label}</span>
                      {info.label !== info.raw ? (
                        <code className="the-world-approval-tool-id">{info.raw}</code>
                      ) : null}
                    </span>
                  );
                })}
              </div>
            </div>
          ) : null}
          {requestedBy.length > 0 ? (
            <div className="the-world-approval-meta-row">
              <span className="the-world-approval-meta-label">{t("theWorld.approval.requestedByLabel")}</span>
              <span className="the-world-approval-meta-value">{requestedBy.join(" · ")}</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {isComputerUse ? (
        <p className="the-world-approval-effect" style={{ marginTop: 6 }}>
          {t("theWorld.approval.computerEffect")}
        </p>
      ) : null}

      {isCommodoreDesc && diffNode ? (
        <div className="the-world-approval-diff-wrap" style={{ marginTop: 8 }}>
          {diffNode}
        </div>
      ) : null}

      <div className="the-world-approval-actions" style={{ marginTop: 9 }}>
        <div className="the-world-approval-actions-left">
          {approval.actorId && onFocusActor ? (
            <button
              type="button"
              className="the-world-approval-link-btn"
              data-testid={focusTestId}
              aria-label={t("theWorld.approval.focusActorAria")}
              onMouseEnter={() => playDistrictHover()}
              onClick={() => {
                playDistrictSelect();
                onFocusActor(approval.actorId!);
              }}
            >
              <WorldIcon name="approach" size={12} tone="cerulean" />
              <span>{t("theWorld.approval.focusActor")}</span>
            </button>
          ) : null}
        </div>
        <div className="the-world-approval-actions-right">
          <button
            type="button"
            className="the-world-approval-btn is-deny"
            data-testid={denyTestId}
            disabled={pending}
            onClick={() => submitDecision(denyDecision)}
          >
            <span>{t("theWorld.approval.deny")}</span>
          </button>
          <button
            type="button"
            className="the-world-approval-btn is-allow"
            data-testid={allowTestId}
            disabled={pending}
            onClick={() => submitDecision(allowDecision)}
          >
            <span>{isComputerUse ? t("theWorld.approval.allowAlways") : t("theWorld.approval.allow")}</span>
          </button>
        </div>
      </div>

      {errorKind ? (
        <p className="the-world-approval-error" role="alert" style={{ marginTop: 7 }}>
          {errorKind === "experiment_disabled" ? coreT("approval.experimentOff") : t("theWorld.approval.errorFailed")}
        </p>
      ) : null}
    </div>
  );
});

export interface WorldApprovalCardProps {
  readonly approvals: readonly WorldQuestApprovalSummary[];
  readonly admiralOpenAsks?: readonly WorldAdmiralDelegatedAskSummary[] | undefined;
  readonly deps: TheWorldClientDeps;
  readonly onOpenDrawer: () => void;
  readonly onOpenAdmiralAsk?: ((delegationId: string, askId: string) => void) | undefined;
  readonly onFocusActor?: ((actorId: string) => void) | undefined;
  readonly onCollapse?: (() => void) | undefined;
}

const WorldAdmiralDelegatedAskBlock = memo(function WorldAdmiralDelegatedAskBlock({
  ask,
  deps,
  onOpenAdmiralAsk,
  headerExtra,
}: {
  readonly ask: WorldAdmiralDelegatedAskSummary;
  readonly deps: Pick<TheWorldClientDeps, "commodore" | "answerAdmiralDelegatedAsk">;
  readonly onOpenAdmiralAsk?: ((delegationId: string, askId: string) => void) | undefined;
  readonly headerExtra?: ReactNode;
}) {
  const t = getWorldT(deps.commodore.language());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const handleQuickOption = (option: string) => {
    if (busy || !deps.answerAdmiralDelegatedAsk) return;
    setBusy(true);
    setFailed(false);
    playDistrictSelect();
    void deps.answerAdmiralDelegatedAsk(ask.delegationId, ask.askId, { selected: [option] })
      .then((res) => {
        if (!res.ok) setFailed(true);
      })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };

  return (
    <div
      className="the-world-approval-admiral-block"
      data-testid="world-approval-admiral-ask"
      data-delegation-id={ask.delegationId}
      data-ask-id={ask.askId}
    >
      <div className="the-world-approval-card-header">
        <div className="the-world-approval-card-header-left">
          <span className="the-world-approval-type-pill">
            <WorldIcon name="sparkle" size={12} tone="amber" />
            <span>{t("theWorld.admiral.askBadge")}</span>
          </span>
          <span className="the-world-approval-subject">{ask.commodoreName}</span>
        </div>
        {(onOpenAdmiralAsk || headerExtra) ? (
          <div className="the-world-approval-card-header-right">
            {onOpenAdmiralAsk ? (
              <button
                type="button"
                className="the-world-approval-link-btn"
                data-testid="world-approval-admiral-open"
                onClick={() => {
                  playDistrictSelect();
                  onOpenAdmiralAsk(ask.delegationId, ask.askId);
                }}
              >
                <span>{t("theWorld.admiral.askOpenInCommandRoom")}</span>
              </button>
            ) : null}
            {headerExtra}
          </div>
        ) : null}
      </div>
      <p className="the-world-approval-lead">{ask.question || ask.title}</p>
      {ask.options && ask.options.length > 0 && deps.answerAdmiralDelegatedAsk ? (
        <div className="the-world-approval-admiral-options">
          {ask.options.slice(0, 3).map((option, idx) => (
            <button
              key={`${ask.askId}:${option}`}
              type="button"
              className={`the-world-approval-btn${idx === 0 ? " is-allow" : ""}`}
              data-testid={`world-approval-admiral-opt-${idx}`}
              disabled={busy}
              onClick={() => handleQuickOption(option)}
            >
              <span>{option}</span>
            </button>
          ))}
        </div>
      ) : null}
      {failed ? (
        <p className="the-world-approval-error" role="alert">
          {t("theWorld.admiral.askAnswerFailed")}
        </p>
      ) : null}
    </div>
  );
});

/**
 * 3D 초원 시야와 사령관 말풍선을 가리지 않는 플로팅 현장 미니 권한 승인 카드.
 *
 * 허용 버튼을 누르기 전에 대상·요청 도구·요청자(`computer.use`) 또는 전/후 Diff(`commodore.description`)를
 * 반드시 표시하고 원클릭으로 허용·거부할 수 있다.
 * 다건 대기 시 헤더 `<`/`>` 순환 버튼과 일시 접기(상단 칩 재열기)를 제공한다.
 */
export const WorldApprovalCard = memo(function WorldApprovalCard({
  approvals,
  admiralOpenAsks,
  deps,
  onOpenDrawer,
  onOpenAdmiralAsk,
  onFocusActor,
  onCollapse,
}: WorldApprovalCardProps) {
  const t = getWorldT(deps.commodore.language());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const firstAdmiralAsk = admiralOpenAsks?.[0] ?? null;

  const currentIndex = (() => {
    if (approvals.length === 0) return -1;
    if (selectedId !== null) {
      const found = approvals.findIndex((item) => item.id === selectedId);
      if (found >= 0) return found;
    }
    return 0;
  })();
  const current = currentIndex >= 0 ? (approvals[currentIndex] ?? null) : null;
  const now = useApprovalClock(Boolean(current && current.expiresAt !== undefined));

  if (!current && !firstAdmiralAsk) return null;

  const collapseButton = onCollapse ? (
    <button
      type="button"
      className="the-world-approval-collapse-btn"
      data-testid="world-approval-collapse"
      aria-label={t("theWorld.approval.collapseAria")}
      title={t("theWorld.approval.collapseTitle")}
      onMouseEnter={() => playDistrictHover()}
      onClick={() => {
        playDistrictSelect();
        onCollapse();
      }}
    >
      <span aria-hidden="true">−</span>
    </button>
  ) : null;

  if (!current && firstAdmiralAsk) {
    return (
      <section
        className="the-world-approval-card"
        data-testid="world-approval-mini-card"
        role="region"
        aria-label={t("theWorld.admiral.askBadge")}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div className="the-world-approval-card-body">
          <WorldAdmiralDelegatedAskBlock
            ask={firstAdmiralAsk}
            deps={deps}
            onOpenAdmiralAsk={onOpenAdmiralAsk}
            headerExtra={collapseButton}
          />
        </div>
      </section>
    );
  }
  if (!current) return null;

  const hasMultiple = approvals.length >= 2;
  const stepApproval = (delta: -1 | 1) => {
    if (approvals.length < 2) return;
    playDistrictHover();
    const nextIdx = (currentIndex + delta + approvals.length) % approvals.length;
    const nextItem = approvals[nextIdx];
    if (nextItem) setSelectedId(nextItem.id);
  };

  const headerExtra = (hasMultiple || collapseButton) ? (
    <>
      {hasMultiple ? (
        <>
          <div className="the-world-approval-nav" role="group" aria-label={t("theWorld.approval.miniCardAria")}>
            <button
              type="button"
              className="the-world-approval-nav-btn"
              data-testid="world-approval-prev"
              aria-label={t("theWorld.approval.prevAria")}
              title={t("theWorld.approval.prevAria")}
              onClick={() => stepApproval(-1)}
            >
              <span aria-hidden="true">‹</span>
            </button>
            <span className="the-world-approval-counter" data-testid="world-approval-counter">
              {t("theWorld.approval.counter", { current: currentIndex + 1, total: approvals.length })}
            </span>
            <button
              type="button"
              className="the-world-approval-nav-btn"
              data-testid="world-approval-next"
              aria-label={t("theWorld.approval.nextAria")}
              title={t("theWorld.approval.nextAria")}
              onClick={() => stepApproval(1)}
            >
              <span aria-hidden="true">›</span>
            </button>
          </div>
          <button
            type="button"
            className="the-world-approval-link-btn"
            data-testid="world-approval-open-drawer"
            aria-label={t("theWorld.approval.viewAllAria", { count: approvals.length })}
            onMouseEnter={() => playDistrictHover()}
            onClick={() => {
              playDistrictSelect();
              onOpenDrawer();
            }}
          >
            <span>{t("theWorld.approval.viewAll")}</span>
          </button>
        </>
      ) : null}
      {collapseButton}
    </>
  ) : null;

  const focusAction = current.actorId && onFocusActor ? (
    <button
      type="button"
      className="approval-btn"
      data-testid="world-approval-focus-actor"
      aria-label={t("theWorld.approval.focusActorAria")}
      onMouseEnter={() => playDistrictHover()}
      onClick={() => {
        playDistrictSelect();
        onFocusActor(current.actorId!);
      }}
    >
      {t("theWorld.approval.focusActor")}
    </button>
  ) : undefined;

  const sharedCard = deps.renderApprovalCard?.({
    approvalId: current.id,
    actions: focusAction,
    onOpenBrowserTab: onCollapse,
  });

  if (sharedCard !== undefined) {
    return (
      <section
        className="the-world-approval-card is-shared-card"
        data-testid="world-approval-mini-card"
        data-approval-id={current.id}
        data-approval-index={currentIndex}
        role="region"
        aria-label={t("theWorld.approval.miniCardAria")}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        {headerExtra ? (
          <div className="the-world-approval-card-chrome">
            <span className="the-world-approval-chrome-title">{t("theWorld.approval.drawerTitle")}</span>
            <div className="the-world-approval-card-header-right">{headerExtra}</div>
          </div>
        ) : null}
        <div className="the-world-approval-card-body">
          {sharedCard}
          {firstAdmiralAsk ? (
            <WorldAdmiralDelegatedAskBlock
              ask={firstAdmiralAsk}
              deps={deps}
              onOpenAdmiralAsk={onOpenAdmiralAsk}
            />
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <section
      className="the-world-approval-card"
      data-testid="world-approval-mini-card"
      data-approval-id={current.id}
      data-approval-index={currentIndex}
      role="region"
      aria-label={t("theWorld.approval.miniCardAria")}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="the-world-approval-card-body">
        <WorldApprovalItem
          key={current.id}
          approval={current}
          deps={deps}
          now={now}
          headerExtra={headerExtra}
          onFocusActor={onFocusActor}
          allowTestId="world-approval-allow"
          denyTestId="world-approval-deny"
          focusTestId="world-approval-focus-actor"
        />
        {firstAdmiralAsk ? (
          <WorldAdmiralDelegatedAskBlock
            ask={firstAdmiralAsk}
            deps={deps}
            onOpenAdmiralAsk={onOpenAdmiralAsk}
          />
        ) : null}
      </div>
    </section>
  );
});
