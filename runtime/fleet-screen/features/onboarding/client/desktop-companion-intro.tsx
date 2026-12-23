import { useEffect, useRef, useState } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";

import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useOptionalScreenSlots } from "../../../core/client/src/runtime/screen-context.js";
import { setGlobalSettingsField, useDeviceDisplaySettingsStore, useGlobalSettingsStore } from "../../settings/client/global-settings-store.js";
import { openSettingsSurface } from "../../settings/client/settings-door.js";
import {
  requestDesktopCompanionRowHighlight,
  requestTheWorldRowHighlight,
} from "../../settings/client/taskforce-highlight.js";
import { AdmiralAvatar } from "../../admiral/client/admiral-avatar.js";
import type { FeatureCardContentProps, FeatureCardLinkProps } from "./feature-cards.js";
import "./desktop-companion-intro.css";

interface DesktopCompanionIntroCopy {
  readonly eyebrow: string;
  readonly badge: string;
  readonly title: string;
  readonly bodyPre: string;
  readonly bodyEm1: string;
  readonly bodyMid: string;
  readonly bodyEm2: string;
  readonly bodyPost: string;
  readonly link: string;
  readonly enableWithTheWorld: string;
  readonly desktopOnlyNote: string;
  readonly clickHint: string;
  readonly calmMode: string;
  readonly stillMode: string;
  readonly toLightDesk: string;
  readonly toDarkDesk: string;
  readonly closePreview: string;
  readonly admiral: string;
  readonly kindApproval: string;
  readonly kindQuestion: string;
  readonly kindChat: string;
  readonly waitingLabel: string;
  readonly approvalBody: string;
  readonly approve: string;
  readonly reject: string;
  readonly approvalDone: string;
  readonly approvalRejected: string;
  readonly questionBody: string;
  readonly questionOptionA: string;
  readonly questionOptionB: string;
  readonly questionAnsweredA: string;
  readonly questionAnsweredB: string;
  readonly chatBody: string;
  readonly chatReplyPrompt: string;
  readonly chatReplyDone: string;
}

const copyKo: DesktopCompanionIntroCopy = {
  eyebrow: "새 기능",
  badge: "실험 기능",
  title: "데스크톱 컴패니언: 바탕화면에서 함께 일하는 제독",
  bodyPre: "제독이 바탕화면에 머물며 ",
  bodyEm1: "승인·질문·검토할 일을 배지로 알려 줘요",
  bodyMid: ". 제독을 누르면 ",
  bodyEm2: "작은 채팅 창에서 바로 처리하고 새 일을 맡길 수 있어요",
  bodyPost: ". Fleet Desktop 전용 실험 기능이라 기본으로 꺼져 있으며, 켜면 더 월드와 제독도 함께 켜져요.",
  link: "설정에서 켜기",
  enableWithTheWorld: "더 월드·제독과 함께 켜기",
  desktopOnlyNote: "Fleet Desktop 앱의 설정 › 실험에서 켤 수 있어요.",
  clickHint: "제독을 눌러 체험",
  calmMode: "차분하게",
  stillMode: "가만히",
  toLightDesk: "☀ 라이트 바탕",
  toDarkDesk: "☾ 다크 바탕",
  closePreview: "미리보기 닫기",
  admiral: "제독",
  kindApproval: "승인",
  kindQuestion: "질문",
  kindChat: "채팅",
  waitingLabel: "승인 1, 질문 1",
  approvalBody: "검색 화면 개선을 보리에게 맡길까요?",
  approve: "승인",
  reject: "거절",
  approvalDone: "보리에게 일을 전했어요. 기다리는 질문이 하나 더 있어요.",
  approvalRejected: "맡기지 않을게요. 기다리는 질문이 하나 더 있어요.",
  questionBody: "배포 전에 테스트 묶음을 한 번 더 돌려볼까요?",
  questionOptionA: "네, 실행해요",
  questionOptionB: "바로 진행",
  questionAnsweredA: "테스트를 돌리라고 전할게요. 끝나면 알려 드릴게요!",
  questionAnsweredB: "바로 다음 단계로 진행하라고 전할게요!",
  chatBody: "필요할 때 저를 눌러 주세요. 맡길 일을 알맞은 사령관에게 전할게요.",
  chatReplyPrompt: "진행 상황 알려줘",
  chatReplyDone: "사령관 두 명이 일하고 있고, 기다리는 일은 없어요.",
};

const copyEn: DesktopCompanionIntroCopy = {
  eyebrow: "New",
  badge: "Experimental",
  title: "Desktop Companion: Admiral, right on your desktop",
  bodyPre: "Admiral stays on your desktop and ",
  bodyEm1: "shows a badge when an approval, question or review is waiting",
  bodyMid: ". Click Admiral to ",
  bodyEm2: "handle it or hand off new work in a small chat window",
  bodyPost: ". It is a Fleet Desktop experimental feature, off by default. Turning it on also turns on The World and Admiral.",
  link: "Turn on in Settings",
  enableWithTheWorld: "Turn on with The World and Admiral",
  desktopOnlyNote: "Available in Settings › Experiments on Fleet Desktop.",
  clickHint: "Click Admiral",
  calmMode: "Calm",
  stillMode: "Still",
  toLightDesk: "☀ Light desk",
  toDarkDesk: "☾ Dark desk",
  closePreview: "Close preview",
  admiral: "Admiral",
  kindApproval: "Approval",
  kindQuestion: "Question",
  kindChat: "Chat",
  waitingLabel: "1 approval, 1 question",
  approvalBody: "Hand the search screen work to Bori?",
  approve: "Approve",
  reject: "Reject",
  approvalDone: "Bori has the work. One question is still waiting.",
  approvalRejected: "I won’t hand it off. One question is still waiting.",
  questionBody: "Should I have the test suite run once more before shipping?",
  questionOptionA: "Yes, run it",
  questionOptionB: "Proceed now",
  questionAnsweredA: "I’ll pass that on and let you know when the tests finish!",
  questionAnsweredB: "I’ll tell them to move straight to the next step!",
  chatBody: "Click me whenever you need something. I’ll route it to the right Commodore.",
  chatReplyPrompt: "Share a quick update",
  chatReplyDone: "Two Commodores are working, and nothing is waiting for you.",
};

function companionIntroCopy(locale: ConsoleLocale): DesktopCompanionIntroCopy {
  return locale === "ko" ? copyKo : copyEn;
}

const STAGE_W = 640;
const STAGE_H = 300;

const ADMIRAL_SIZE = 56;

interface AdmiralPosition {
  readonly x: number;
  readonly y: number;
}

/** 작업창 옆 빈자리를 천천히 오간다. */
function admiralPosition(time: number): AdmiralPosition {
  return { x: 566 + Math.sin(time * 0.42) * 18, y: 226 + Math.cos(time * 0.3) * 14 };
}

const RESTING_POSITION = admiralPosition(0);

function useOsReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const update = (): void => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

function drawDesktopBackdrop(ctx: CanvasRenderingContext2D, lightDesk: boolean): void {
  // 바탕화면 배경 그라데이션
  const bgGrad = ctx.createLinearGradient(0, 0, STAGE_W, STAGE_H);
  if (lightDesk) {
    bgGrad.addColorStop(0, "#dce8f5");
    bgGrad.addColorStop(0.55, "#e8eff7");
    bgGrad.addColorStop(1, "#dde6f0");
  } else {
    bgGrad.addColorStop(0, "#141c2c");
    bgGrad.addColorStop(0.55, "#192338");
    bgGrad.addColorStop(1, "#121a2a");
  }
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, STAGE_W, STAGE_H);

  // 상단 메뉴바
  ctx.fillStyle = lightDesk ? "rgba(255, 255, 255, 0.72)" : "rgba(10, 14, 24, 0.62)";
  ctx.fillRect(0, 0, STAGE_W, 20);
  ctx.fillStyle = lightDesk ? "rgba(24, 34, 52, 0.24)" : "rgba(230, 238, 250, 0.24)";
  ctx.beginPath();
  ctx.roundRect(14, 7, 26, 6, 3);
  ctx.roundRect(48, 7, 36, 6, 3);
  ctx.roundRect(574, 7, 50, 6, 3);
  ctx.fill();

  // 중앙 작업창(코드/문서 편집기 실루엣 — 제독이 가리지 않는 작업 영역 표현)
  const winX = 136;
  const winY = 44;
  const winW = 368;
  const winH = 186;
  ctx.save();
  ctx.fillStyle = lightDesk ? "rgba(20, 32, 52, 0.10)" : "rgba(0, 0, 0, 0.34)";
  ctx.beginPath();
  ctx.roundRect(winX + 4, winY + 8, winW, winH, 10);
  ctx.fill();

  ctx.fillStyle = lightDesk ? "#ffffff" : "#1f2736";
  ctx.strokeStyle = lightDesk ? "rgba(25, 38, 60, 0.14)" : "rgba(255, 255, 255, 0.11)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(winX, winY, winW, winH, 10);
  ctx.fill();
  ctx.stroke();

  // 작업창 타이틀바 & 신호등 점
  ctx.fillStyle = lightDesk ? "#f3f5f8" : "#273144";
  ctx.beginPath();
  ctx.roundRect(winX + 0.5, winY + 0.5, winW - 1, 24, [9, 9, 0, 0]);
  ctx.fill();

  const dotColors = ["#ef6b64", "#f1bc4e", "#57c268"];
  dotColors.forEach((col, idx) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(winX + 14 + idx * 12, winY + 12.5, 3.2, 0, Math.PI * 2);
    ctx.fill();
  });

  // 작업창 사이드바 + 코드 줄 실루엣
  ctx.fillStyle = lightDesk ? "rgba(25, 38, 60, 0.05)" : "rgba(255, 255, 255, 0.04)";
  ctx.fillRect(winX + 1, winY + 25, 76, winH - 26);

  const codeRows = [
    { w: 120, indent: 0, accent: true },
    { w: 174, indent: 14, accent: false },
    { w: 146, indent: 14, accent: false },
    { w: 196, indent: 28, accent: false },
    { w: 112, indent: 14, accent: true },
    { w: 164, indent: 0, accent: false },
    { w: 138, indent: 14, accent: false },
    { w: 94, indent: 0, accent: false },
  ];
  codeRows.forEach((row, idx) => {
    const ry = winY + 40 + idx * 16;
    ctx.fillStyle = row.accent
      ? (lightDesk ? "rgba(56, 138, 196, 0.30)" : "rgba(96, 212, 206, 0.34)")
      : (lightDesk ? "rgba(28, 42, 66, 0.14)" : "rgba(220, 232, 248, 0.15)");
    ctx.beginPath();
    ctx.roundRect(winX + 94 + row.indent, ry, row.w, 6, 3);
    ctx.fill();
  });
  ctx.restore();

  // 하단 독 실루엣
  ctx.fillStyle = lightDesk ? "rgba(255, 255, 255, 0.56)" : "rgba(255, 255, 255, 0.09)";
  ctx.beginPath();
  ctx.roundRect(236, 276, 168, 16, 8);
  ctx.fill();
}

/** 데스크톱 컴패니언(실험 기능) 소개 카드 본문 — 640×300 인터랙티브 미니 데스크톱 디오라마. */
export function DesktopCompanionIntroCard({ titleId }: FeatureCardContentProps): React.JSX.Element {
  const locale: ConsoleLocale = useConsoleLocale();
  const copy = companionIntroCopy(locale);
  const osReduced = useOsReducedMotion();
  const settingReduced = useDeviceDisplaySettingsStore().state?.lightMotion === true;
  const reduced = osReduced || settingReduced;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [stillMode, setStillMode] = useState(false);
  const [lightDesk, setLightDesk] = useState(false);
  const [position, setPosition] = useState<AdmiralPosition>(RESTING_POSITION);
  const [previewOpen, setPreviewOpen] = useState(false);
  /** 급한 승인부터 처리하고, 답을 본 뒤 다시 누르면 다음 것이 열린다. */
  const [step, setStep] = useState<"approval" | "question" | "chat">("approval");
  const [choice, setChoice] = useState<"a" | "b" | null>(null);
  const [chatReplied, setChatReplied] = useState(false);

  const effectiveStill = reduced || stillMode;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = STAGE_W * dpr;
    canvas.height = STAGE_H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawDesktopBackdrop(ctx, lightDesk);
  }, [lightDesk]);

  useEffect(() => {
    if (effectiveStill) {
      setPosition(RESTING_POSITION);
      return;
    }
    let raf = 0;
    let lastUpdate = 0;
    const start = performance.now();
    const tick = (now: number): void => {
      if (now - lastUpdate >= 40) {
        lastUpdate = now;
        setPosition(admiralPosition((now - start) / 1000));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [effectiveStill]);

  const closePreview = (): void => {
    setPreviewOpen(false);
    setChatReplied(false);
    if (choice === null) return;
    setStep(step === "approval" ? "question" : "chat");
    setChoice(null);
  };
  const badges = step === "chat" ? [] : [
    ...(step === "approval" && choice === null ? ["approval" as const] : []),
    ...(step === "approval" || choice === null ? ["question" as const] : []),
  ];
  const waiting = badges.length > 0;
  const prompt = step === "approval"
    ? { kind: copy.kindApproval, body: copy.approvalBody, a: copy.approve, b: copy.reject, doneA: copy.approvalDone, doneB: copy.approvalRejected }
    : { kind: copy.kindQuestion, body: copy.questionBody, a: copy.questionOptionA, b: copy.questionOptionB, doneA: copy.questionAnsweredA, doneB: copy.questionAnsweredB };

  return (
    <>
      <div className="tfi-head">
        <span className="tfi-eyebrow">{copy.eyebrow}</span>
        <span className="tfi-chip">{copy.badge}</span>
      </div>
      <h2 id={titleId} className="tfi-title">{copy.title}</h2>
      <div className={`dci-stage${reduced ? " is-reduced" : ""}${lightDesk ? " is-light-desk" : ""}`}>
        <canvas ref={canvasRef} className="dci-canvas" aria-hidden="true" onClick={closePreview} />

        <button
          type="button"
          className={`dci-actor${effectiveStill ? " is-still" : ""}${previewOpen ? " is-selected" : ""}`}
          style={{ left: `${(position.x / STAGE_W) * 100}%`, top: `${(position.y / STAGE_H) * 100}%` }}
          aria-label={badges.length === 2 ? `${copy.admiral} (${copy.waitingLabel})` : waiting ? `${copy.admiral} (${copy.kindQuestion})` : copy.admiral}
          onClick={() => { if (previewOpen) closePreview(); else setPreviewOpen(true); }}
        >
          <span className="dci-actor-shadow" aria-hidden="true" />
          <span className="dci-actor-ring" aria-hidden="true" />
          <AdmiralAvatar state={waiting ? "attention" : "idle"} size={ADMIRAL_SIZE} decorative />
          {waiting ? (
            <span className="dci-badges" aria-hidden="true">
              {badges.map((badge) => (
                <span key={badge} className={`dci-attention-badge is-${badge}`}>
                  {badge === "question" ? "?" : (
                    <svg viewBox="0 0 12 12" width="10" height="10" fill="none">
                      <path d="M6 1.2L2.1 2.8v3.1c0 2.3 1.6 4.2 3.9 4.9 2.3-.7 3.9-2.6 3.9-4.9V2.8L6 1.2Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                      <path d="M4.3 6.1l1.2 1.2 2.3-2.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </span>
              ))}
            </span>
          ) : null}
          <span className="dci-nametag">{copy.admiral}</span>
        </button>

        <div className="dci-hud-left">
          <span className="dci-hud-pill dci-hud-hint">{copy.clickHint}</span>
        </div>

        <div className="dci-hud-right">
          {!reduced ? (
            <button
              type="button"
              className={`dci-hud-pill${stillMode ? " is-lit" : ""}`}
              aria-pressed={stillMode}
              onClick={() => setStillMode((cur) => !cur)}
            >
              {stillMode ? copy.stillMode : copy.calmMode}
            </button>
          ) : null}
          <button
            type="button"
            className={`dci-hud-pill${lightDesk ? " is-lit" : ""}`}
            aria-pressed={lightDesk}
            onClick={() => setLightDesk((cur) => !cur)}
          >
            {lightDesk ? copy.toDarkDesk : copy.toLightDesk}
          </button>
        </div>

        {previewOpen ? (
          <div className="dci-preview-card" role="status" aria-live="polite">
            <div className="dci-preview-head">
              <AdmiralAvatar state="idle" size={20} decorative />
              <span className="dci-preview-title">{copy.admiral}</span>
              <span className={`dci-preview-kind is-${step}`}>
                {step === "chat" ? copy.kindChat : prompt.kind}
              </span>
              <button type="button" className="dci-preview-close" aria-label={copy.closePreview} onClick={closePreview}>
                ×
              </button>
            </div>
            <p className="dci-preview-body">{step === "chat" ? copy.chatBody : prompt.body}</p>
            {step === "chat" ? (
              chatReplied ? (
                <p className="dci-preview-reply">{copy.chatReplyDone}</p>
              ) : (
                <div className="dci-preview-actions">
                  <button type="button" className="dci-preview-btn is-primary" onClick={() => setChatReplied(true)}>
                    {copy.chatReplyPrompt}
                  </button>
                </div>
              )
            ) : choice ? (
              <p className="dci-preview-reply">{choice === "a" ? prompt.doneA : prompt.doneB}</p>
            ) : (
              <div className="dci-preview-actions">
                <button type="button" className="dci-preview-btn is-primary" onClick={() => setChoice("a")}>
                  {prompt.a}
                </button>
                <button type="button" className="dci-preview-btn" onClick={() => setChoice("b")}>
                  {prompt.b}
                </button>
              </div>
            )}
          </div>
        ) : null}
      </div>
      <p className="tfi-body">
        {copy.bodyPre}
        <strong>{copy.bodyEm1}</strong>
        {copy.bodyMid}
        <strong>{copy.bodyEm2}</strong>
        {copy.bodyPost}
      </p>
    </>
  );
}

/**
 * 카드 아래 줄 왼쪽의 '설정에서 켜기' — Fleet Desktop에서는 카드를 닫고 설정 › 실험의 데스크톱 컴패니언 행을 짚어 준다.
 * 웹 다시보기에서는 없는 행을 찾지 않고 Fleet Desktop 전용 안내를 안전하게 표시한다.
 */
export function DesktopCompanionIntroLink({ onLeave }: FeatureCardLinkProps): React.JSX.Element {
  const copy = companionIntroCopy(useConsoleLocale());
  const slots = useOptionalScreenSlots();
  const globalSettings = useGlobalSettingsStore();
  const companion = slots?.shell.companion ?? null;
  const hasDesktopCompanion = companion != null;

  if (!hasDesktopCompanion) {
    return <span className="dci-desktop-only-note">{copy.desktopOnlyNote}</span>;
  }

  const theWorldEnabled = globalSettings.state?.experiments.theWorld === true;

  const goSettings = (): void => {
    onLeave();
    openSettingsSurface("experiments");
    if (!theWorldEnabled) {
      requestTheWorldRowHighlight();
    }
    requestDesktopCompanionRowHighlight();
  };

  if (!theWorldEnabled && globalSettings.state) {
    const experiments = globalSettings.state.experiments;
    const enableWithTheWorld = (): void => {
      void (async () => {
        const ok = await setGlobalSettingsField("experiments", { ...experiments, theWorld: true });
        if (!ok) return;
        companion.setEnabled(true);
        onLeave();
      })();
    };
    return (
      <div className="dci-link-actions">
        <button
          type="button"
          className="dci-oneclick-btn"
          data-companion-enable-with-world=""
          onClick={enableWithTheWorld}
        >
          {copy.enableWithTheWorld}
        </button>
        <button type="button" className="tfi-link" onClick={goSettings}>
          {copy.link} <span aria-hidden="true">→</span>
        </button>
      </div>
    );
  }

  return (
    <button type="button" className="tfi-link" onClick={goSettings}>
      {copy.link} <span aria-hidden="true">→</span>
    </button>
  );
}
