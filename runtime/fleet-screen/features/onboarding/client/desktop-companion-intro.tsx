import { useCallback, useEffect, useRef, useState } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";
import { mongleBase } from "@fleet-console/protocol/features/workspace/shared/avatars";

import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useOptionalScreenSlots } from "../../../core/client/src/runtime/screen-context.js";
import { setGlobalSettingsField, useDeviceDisplaySettingsStore, useGlobalSettingsStore } from "../../settings/client/global-settings-store.js";
import { openSettingsSurface } from "../../settings/client/settings-door.js";
import {
  requestDesktopCompanionRowHighlight,
  requestTheWorldRowHighlight,
} from "../../settings/client/taskforce-highlight.js";
import { MongleAvatar } from "../../workspace/client/components/mongle-avatar.js";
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
  readonly kindQuestion: string;
  readonly kindApproval: string;
  readonly kindChat: string;
  readonly questionBody: string;
  readonly questionOptionA: string;
  readonly questionOptionB: string;
  readonly questionAnsweredA: string;
  readonly questionAnsweredB: string;
  readonly approvalBody: string;
  readonly approvalApprove: string;
  readonly approvalDecline: string;
  readonly approvalApproved: string;
  readonly approvalDeclined: string;
  readonly chatReplyPrompt: string;
  readonly chatReplyDone: string;
}

const copyKo: DesktopCompanionIntroCopy = {
  eyebrow: "새 기능",
  badge: "실험 기능",
  title: "데스크톱 컴패니언: 바탕화면 가장자리에서 함께 일하는 몽글 사령관",
  bodyPre: "작업창 주변 외곽 띠를 산책하는 몽글 사령관이 ",
  bodyEm1: "? / ! 배지로 질문과 승인을 바로 알려 주고",
  bodyMid: ", 클릭 한 번에 ",
  bodyEm2: "미니 플로팅 채팅으로 이어집니다",
  bodyPost: ". Fleet Desktop 전용 실험 기능이라 기본으로 꺼져 있으며, 「더 월드」를 켜야 사용할 수 있어요.",
  link: "설정에서 켜기",
  enableWithTheWorld: "더 월드와 함께 켜기",
  desktopOnlyNote: "Fleet Desktop 앱의 설정 › 실험에서 켤 수 있어요.",
  clickHint: "몽글 · ? / ! 배지를 눌러 체험",
  calmMode: "차분하게",
  stillMode: "가만히",
  toLightDesk: "☀ 라이트 바탕",
  toDarkDesk: "☾ 다크 바탕",
  closePreview: "미리보기 닫기",
  kindQuestion: "질문 ?",
  kindApproval: "승인 !",
  kindChat: "플로팅 채팅",
  questionBody: "배포 전에 테스트 묶음을 한 번 더 돌려볼까요?",
  questionOptionA: "네, 실행해요",
  questionOptionB: "바로 진행",
  questionAnsweredA: "선택됨: 테스트 실행 후 결과 보고할게요!",
  questionAnsweredB: "선택됨: 바로 다음 단계로 진행할게요!",
  approvalBody: "명령 실행 승인 요청: pnpm --filter @fleet-console/screen test",
  approvalApprove: "승인",
  approvalDecline: "거절",
  approvalApproved: "승인됨 ✓ 사령관이 즉시 실행을 이어갑니다.",
  approvalDeclined: "거절됨 · 다음 지시를 기다립니다.",
  chatReplyPrompt: "진행 상황 알려줘",
  chatReplyDone: "바탕화면 가장자리에서 대기 중이에요! 작업창을 가리지 않고 바로 도와드릴게요.",
};

const copyEn: DesktopCompanionIntroCopy = {
  eyebrow: "New",
  badge: "Experimental",
  title: "Desktop Companion: Mongle Commodores right on your desktop edge",
  bodyPre: "Mongle Commodores stroll along the outer band around your work window, ",
  bodyEm1: "surface questions and approvals with ? / ! badges",
  bodyMid: ", and open a ",
  bodyEm2: "mini floating chat in one click",
  bodyPost: ". It is a Fleet Desktop experimental feature, off by default, and requires The World to be enabled.",
  link: "Turn on in Settings",
  enableWithTheWorld: "Turn on with The World",
  desktopOnlyNote: "Available in Settings › Experiments on Fleet Desktop.",
  clickHint: "Click a Mongle or ? / ! badge",
  calmMode: "Calm stroll",
  stillMode: "Still",
  toLightDesk: "☀ Light desk",
  toDarkDesk: "☾ Dark desk",
  closePreview: "Close preview",
  kindQuestion: "Question ?",
  kindApproval: "Approval !",
  kindChat: "Floating chat",
  questionBody: "Should I run the test suite once more before shipping?",
  questionOptionA: "Yes, run it",
  questionOptionB: "Proceed now",
  questionAnsweredA: "Selected: Running tests now — I will report back!",
  questionAnsweredB: "Selected: Moving straight to the next step!",
  approvalBody: "Approval requested: pnpm --filter @fleet-console/screen test",
  approvalApprove: "Approve",
  approvalDecline: "Decline",
  approvalApproved: "Approved ✓ The Commodore is continuing right away.",
  approvalDeclined: "Declined · Waiting for your next instruction.",
  chatReplyPrompt: "Share a quick update",
  chatReplyDone: "Watching from the desktop edge! Ready to help without covering your work window.",
};

function companionIntroCopy(locale: ConsoleLocale): DesktopCompanionIntroCopy {
  return locale === "ko" ? copyKo : copyEn;
}

const STAGE_W = 640;
const STAGE_H = 300;

type ActorKind = "question" | "approval" | "chat";

interface CompanionDemoActor {
  readonly id: number;
  readonly kind: ActorKind;
  readonly size: number;
  readonly baseX: number;
  readonly baseY: number;
  readonly rangeX: number;
  readonly rangeY: number;
  readonly speed: number;
  readonly phase: number;
  readonly chatLineKo: string;
  readonly chatLineEn: string;
}

const DEMO_ACTORS: readonly CompanionDemoActor[] = [
  {
    id: 16,
    kind: "question",
    size: 40,
    baseX: 66,
    baseY: 168,
    rangeX: 12,
    rangeY: 42,
    speed: 0.42,
    phase: 0.2,
    chatLineKo: "질문이 하나 있어요! 바탕화면 가장자리에서 기다리고 있을게요.",
    chatLineEn: "Quick question! Waiting right here on the desktop edge.",
  },
  {
    id: 17,
    kind: "approval",
    size: 40,
    baseX: 574,
    baseY: 168,
    rangeX: 12,
    rangeY: 42,
    speed: 0.38,
    phase: 2.1,
    chatLineKo: "실행 승인만 눌러 주시면 바로 이어서 처리할게요!",
    chatLineEn: "Tap approve and I will continue right away!",
  },
  {
    id: 18,
    kind: "chat",
    size: 38,
    baseX: 246,
    baseY: 268,
    rangeX: 68,
    rangeY: 3,
    speed: 0.46,
    phase: 0.0,
    chatLineKo: "작업창은 그대로 두고, 필요할 때만 저를 눌러 불러 주세요!",
    chatLineEn: "Keep your work window front and center — click me anytime!",
  },
  {
    id: 6,
    kind: "chat",
    size: 36,
    baseX: 394,
    baseY: 268,
    rangeX: 68,
    rangeY: 3,
    speed: 0.46,
    phase: Math.PI,
    chatLineKo: "산책하다 마주치면 조용히 반갑게 인사하며 대기해요.",
    chatLineEn: "We stroll along the edge and silently greet each other when passing by.",
  },
];

interface ActorPosition {
  readonly x: number;
  readonly y: number;
}

function computeActorPositions(time: number, still: boolean): Record<number, ActorPosition> {
  const result: Record<number, ActorPosition> = {};
  for (const actor of DEMO_ACTORS) {
    if (still) {
      result[actor.id] = { x: actor.baseX, y: actor.baseY };
    } else {
      const wave = Math.sin(time * actor.speed + actor.phase);
      const sway = Math.cos(time * actor.speed * 0.7 + actor.phase);
      result[actor.id] = {
        x: actor.baseX + wave * actor.rangeX,
        y: actor.baseY + sway * actor.rangeY,
      };
    }
  }
  return result;
}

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

function drawDesktopBackdrop(
  ctx: CanvasRenderingContext2D,
  lightDesk: boolean,
  greetAlpha: number,
  greetX: number,
  greetY: number,
): void {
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

  // 외곽 산책 띠 가이드(미묘한 점선 테두리)
  ctx.save();
  ctx.strokeStyle = lightDesk ? "rgba(56, 128, 178, 0.22)" : "rgba(116, 214, 218, 0.18)";
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.roundRect(22, 30, STAGE_W - 44, STAGE_H - 42, 14);
  ctx.stroke();
  ctx.restore();

  // 중앙 작업창(코드/문서 편집기 실루엣 — 몽글이 가리지 않는 작업 영역 표현)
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

  // 두 몽글이 가까이 마주칠 때 무음 교류 반짝이 호
  if (greetAlpha > 0.02) {
    ctx.save();
    const glow = ctx.createRadialGradient(greetX, greetY - 26, 2, greetX, greetY - 26, 30);
    glow.addColorStop(0, `rgba(255, 224, 120, ${0.42 * greetAlpha})`);
    glow.addColorStop(1, "rgba(255, 224, 120, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(greetX, greetY - 26, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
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
  const [positions, setPositions] = useState<Record<number, ActorPosition>>(() => computeActorPositions(0, true));
  const [greetingPair, setGreetingPair] = useState(false);
  const [selectedActorId, setSelectedActorId] = useState<number | null>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [questionChoice, setQuestionChoice] = useState<"a" | "b" | null>(null);
  const [approvalStatus, setApprovalStatus] = useState<"pending" | "approved" | "declined">("pending");
  const [chatReplied, setChatReplied] = useState(false);

  const effectiveStill = reduced || stillMode;
  const lightDeskRef = useRef(lightDesk);
  lightDeskRef.current = lightDesk;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const renderBackdrop = (greetAlpha: number, gx: number, gy: number): void => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== STAGE_W * dpr || canvas.height !== STAGE_H * dpr) {
        canvas.width = STAGE_W * dpr;
        canvas.height = STAGE_H * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawDesktopBackdrop(ctx, lightDeskRef.current, greetAlpha, gx, gy);
    };

    if (effectiveStill) {
      setPositions(computeActorPositions(0, true));
      setGreetingPair(false);
      renderBackdrop(0, STAGE_W / 2, 268);
      return;
    }

    let raf = 0;
    const start = performance.now();
    let lastPosUpdate = 0;

    const tick = (now: number): void => {
      const elapsed = (now - start) / 1000;
      const nextPositions = computeActorPositions(elapsed, false);
      const a = nextPositions[18]!;
      const b = nextPositions[6]!;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const isClose = dist < 56;
      const greetAlpha = isClose ? Math.max(0, Math.min(1, (56 - dist) / 22)) : 0;

      renderBackdrop(greetAlpha, (a.x + b.x) / 2, (a.y + b.y) / 2);

      if (now - lastPosUpdate >= 40) {
        lastPosUpdate = now;
        setPositions(nextPositions);
        setGreetingPair(isClose);
      }
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [effectiveStill, lightDesk]);

  const openActorPreview = useCallback((actorId: number): void => {
    setSelectedActorId(actorId);
    setChatReplied(false);
  }, []);

  const selectedActor = selectedActorId !== null
    ? DEMO_ACTORS.find((entry) => entry.id === selectedActorId) ?? null
    : null;
  const selectedPreset = selectedActor ? mongleBase(selectedActor.id) : null;
  const selectedName = selectedPreset
    ? (locale === "ko" ? selectedPreset.name.ko : selectedPreset.name.en)
    : "";

  return (
    <>
      <div className="tfi-head">
        <span className="tfi-eyebrow">{copy.eyebrow}</span>
        <span className="tfi-chip">{copy.badge}</span>
      </div>
      <h2 id={titleId} className="tfi-title">{copy.title}</h2>
      <div className={`dci-stage${reduced ? " is-reduced" : ""}${lightDesk ? " is-light-desk" : ""}`}>
        <canvas
          ref={canvasRef}
          className="dci-canvas"
          aria-hidden="true"
          onClick={() => setSelectedActorId(null)}
        />

        <div className="dci-actors">
          {DEMO_ACTORS.map((actor) => {
            const preset = mongleBase(actor.id);
            const name = locale === "ko" ? preset.name.ko : preset.name.en;
            const pos = positions[actor.id] ?? { x: actor.baseX, y: actor.baseY };
            const isSelected = selectedActorId === actor.id;
            const isHovered = hoveredId === actor.id;
            const isGreeting = greetingPair && (actor.id === 18 || actor.id === 6);
            const showQuestionBadge = actor.kind === "question" && questionChoice === null;
            const showApprovalBadge = actor.kind === "approval" && approvalStatus === "pending";
            const avatarState = isSelected || isGreeting ? "unseen" : actor.kind === "approval" ? "running" : "idle";
            const badgeSymbol = showQuestionBadge ? "?" : showApprovalBadge ? "!" : null;

            return (
              <button
                key={actor.id}
                type="button"
                className={`dci-actor${effectiveStill ? " is-still" : ""}${isGreeting ? " is-greeting" : ""}${isSelected ? " is-selected" : ""}`}
                style={{
                  left: `${(pos.x / STAGE_W) * 100}%`,
                  top: `${(pos.y / STAGE_H) * 100}%`,
                  zIndex: Math.round(pos.y),
                }}
                aria-label={badgeSymbol ? `${name} (${badgeSymbol})` : name}
                onMouseEnter={() => setHoveredId(actor.id)}
                onMouseLeave={() => setHoveredId((cur) => (cur === actor.id ? null : cur))}
                onClick={() => openActorPreview(actor.id)}
              >
                <span className="dci-actor-shadow" aria-hidden="true" />
                {isSelected || isHovered ? <span className="dci-actor-ring" aria-hidden="true" /> : null}
                <MongleAvatar
                  base={actor.id}
                  role="commodore"
                  state={avatarState}
                  size={actor.size}
                  label={name}
                  decorative
                />
                {badgeSymbol ? (
                  <span
                    className={`dci-attention-badge ${showQuestionBadge ? "is-question" : "is-approval"}`}
                    aria-hidden="true"
                  >
                    {badgeSymbol}
                  </span>
                ) : null}
                {isGreeting ? <span className="dci-greet-mark" aria-hidden="true">✦</span> : null}
                {isSelected || isHovered ? <span className="dci-nametag">{name}</span> : null}
              </button>
            );
          })}
        </div>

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

        {selectedActor ? (
          <div className="dci-preview-card" role="status" aria-live="polite">
            <div className="dci-preview-head">
              <MongleAvatar
                base={selectedActor.id}
                role="commodore"
                state="idle"
                size={20}
                label={selectedName}
                decorative
              />
              <span className="dci-preview-title">{selectedName}</span>
              <span className={`dci-preview-kind is-${selectedActor.kind}`}>
                {selectedActor.kind === "question"
                  ? copy.kindQuestion
                  : selectedActor.kind === "approval"
                    ? copy.kindApproval
                    : copy.kindChat}
              </span>
              <button
                type="button"
                className="dci-preview-close"
                aria-label={copy.closePreview}
                onClick={() => setSelectedActorId(null)}
              >
                ×
              </button>
            </div>

            {selectedActor.kind === "question" ? (
              <>
                <p className="dci-preview-body">{copy.questionBody}</p>
                {questionChoice ? (
                  <p className="dci-preview-reply">
                    {questionChoice === "a" ? copy.questionAnsweredA : copy.questionAnsweredB}
                  </p>
                ) : (
                  <div className="dci-preview-actions">
                    <button type="button" className="dci-preview-btn is-primary" onClick={() => setQuestionChoice("a")}>
                      {copy.questionOptionA}
                    </button>
                    <button type="button" className="dci-preview-btn" onClick={() => setQuestionChoice("b")}>
                      {copy.questionOptionB}
                    </button>
                  </div>
                )}
              </>
            ) : selectedActor.kind === "approval" ? (
              <>
                <p className="dci-preview-body">{copy.approvalBody}</p>
                {approvalStatus !== "pending" ? (
                  <p className="dci-preview-reply">
                    {approvalStatus === "approved" ? copy.approvalApproved : copy.approvalDeclined}
                  </p>
                ) : (
                  <div className="dci-preview-actions">
                    <button type="button" className="dci-preview-btn is-done" onClick={() => setApprovalStatus("approved")}>
                      {copy.approvalApprove}
                    </button>
                    <button type="button" className="dci-preview-btn" onClick={() => setApprovalStatus("declined")}>
                      {copy.approvalDecline}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <>
                <p className="dci-preview-body">
                  {locale === "ko" ? selectedActor.chatLineKo : selectedActor.chatLineEn}
                </p>
                {chatReplied ? (
                  <p className="dci-preview-reply">{copy.chatReplyDone}</p>
                ) : (
                  <div className="dci-preview-actions">
                    <button type="button" className="dci-preview-btn is-primary" onClick={() => setChatReplied(true)}>
                      {copy.chatReplyPrompt}
                    </button>
                  </div>
                )}
              </>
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
 * 웹/모바일 다시보기에서는 없는 행을 찾지 않고 Fleet Desktop 전용 안내를 안전하게 표시한다.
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
