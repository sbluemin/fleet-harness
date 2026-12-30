import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { clampCommodoreAlias } from "@fleet-console/protocol/features/commodore/shared/alias";
import { isMongleBaseId, mongleBase, MONGLE_BASE_COUNT, type MongleActivity, type MongleState } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";

import { findChatAdmiral, readReducedMotion } from "../../../../core/client/src/app/companion-chat-seat.js";
import { DirectoryBrowserModal } from "../../../../core/client/src/chrome/components/directory-browser-modal.js";
import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import { describeTheaterRegistrationError } from "../../../../core/client/src/integration/failure-notices.js";
import { closeOnboarding, openOnboarding } from "../../../../core/client/src/integration/store.js";
import type { ConsoleState } from "../../../../core/client/src/integration/types.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { AdmiralAvatar } from "../../../admiral/client/admiral-avatar.js";
import { waitAnimationFrames, waitPaintedThen } from "../../../admiral/client/admiral-avatar-paint.js";
import { MongleAvatar } from "../../../character/portrait/mongle-avatar.js";
import { MongleBaseGrid } from "../../../commodore/client/avatars/mongle-avatar-picker.js";
import { openCommodoreConversation } from "../../../commodore/client/commodore-conversation-nav.js";
import { readCommodoreList, setZoneCommodore, useCommodoreList } from "../../../commodore/client/commodore-list.js";
import { launchProviderGlyph } from "../../../models/client/components/launch-provider-glyphs.js";
import { getModelsT } from "../../../models/client/i18n.js";
import { getT as getQuotaT } from "../../../quota/client/i18n/index.js";
import { acceptsPaste } from "../../../quota/client/provider-login.js";
import { LOGIN_FAILURE_KEY, useLoginCodeField } from "../../../quota/client/quota-panel.js";
import { useGlobalSettingsStore } from "../../../settings/client/global-settings-store.js";
import { addStartFolder, assignStartProvider, createStartCommodore, resendStartRequest, sendStartRequest, StartModelUnavailableError } from "./start-commodore.js";
import { startCopy, type StartCopy } from "./start-copy.js";
import { useStartOnboardingHost } from "./start-host.js";
import { EMPTY_START_PROGRESS, readStartProgress, saveStartProgress, START_PROVIDER_NAME, START_PROVIDERS, useStartProgress, type StartProgress, type StartProvider, type StartStep } from "./start-progress.js";
import { ACTOR_PX, StartStage } from "./start-stage.js";
import { useStartConnection, type StartConnection } from "./use-start-connection.js";
import "./start-onboarding.css";

/**
 * 처음 설치한 사람의 시작 온보딩. 설명 슬라이드가 아니라 제독과 함께 준비를 끝내는 한 장면이다.
 *
 * 콘솔은 이 장면 뒤에 이미 떠 있다. 첫 부탁을 보내면 바탕이 가운데부터 걷히고, 제독과 사령관이 진짜 대화 위의
 * 자기 자리로 가서 앉는다. 앉은 뒤에는 콘솔의 두 아바타가 그대로 이어받는다.
 */

/** 하던 준비가 남았으면 제독 첫 화면에 이어서 하는 단추를 세운다. */
export function useStartResume(language: "ko" | "en"): { readonly label: string; readonly open: () => void } | undefined {
  const host = useStartOnboardingHost();
  const progress = useStartProgress();
  const empty = useCommodoreList().length === 0;
  return useMemo(() => host && empty && progress ? { label: startCopy(language).resume, open: openOnboarding } : undefined, [empty, host, language, progress]);
}

export function StartOnboarding({ state }: { readonly state: ConsoleState }) {
  const settings = useGlobalSettingsStore();
  if (settings.loadStatus === "pending" || !state.onboardingOpen) return null;
  return <StartScene />;
}

const PARTNER_SEAT = ".companion-partner-avatar";
const COMPOSER_SEAT = ".objectives-commodore-composer";
const SENT_BUBBLE = ".group-chat-human > .group-chat-bubble";
/** 콘솔이 그릴 때까지 기다리는 한도. 넘으면 날아가지 않고 그대로 걷힌다. */
const SEAT_WAIT_MS = 2_500;
const PAINT_WAIT_MS = 800;
const BUBBLE_WAIT_MS = 1_500;
/** 설치 화면은 이 문서 위에 떠 있다가 걷힌다. 초점이 넘어오지 않아도 이만큼 지나면 시작한다. */
const ENTRY_WAIT_MS = 1_600;
const FIRST_PAINT_WAIT_MS = 8_000;
const CONNECTED_MS = 2_100;
const FADE_MS = 160;
const CALM_FADE_MS = 500;

const EASE_SPRING = "cubic-bezier(0.16, 1, 0.3, 1)";
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type SceneProgress = StartProgress & { readonly step: StartStep };

function openingProgress(): SceneProgress {
  const saved = readStartProgress();
  if (!saved) return { ...EMPTY_START_PROGRESS, step: "greet" };
  const base = isMongleBaseId(saved.base) ? saved.base : 0;
  // 만들어 둔 사령관이 그사이 없어졌으면 다시 부른다.
  if (saved.step === "ask" && !readCommodoreList().some((row) => row.commodoreId === saved.commodoreId)) {
    return { ...saved, base, step: "crew", commodoreId: null };
  }
  // 답장이 실패해 돌아왔다. AI만 다시 고른다.
  if (saved.step === "sent") return { ...saved, base, step: "ai" };
  return { ...saved, base, step: saved.step };
}

/**
 * 첫 제독이 그려졌는가. 처음 켠 컴퓨터는 셰이더를 준비하는 데 몇 초가 걸리기도 한다. 그동안 빈자리가 말하지 않게 기다린다.
 * 끝내 그리지 못하는 컴퓨터에서도 온보딩은 이어진다.
 */
function useAdmiralPainted(admiral: React.RefObject<HTMLElement | null>, visible: boolean): boolean {
  const [painted, setPainted] = useState(false);
  useEffect(() => visible ? waitPaintedThen(() => admiral.current, () => setPainted(true), { timeoutMs: FIRST_PAINT_WAIT_MS }) : undefined, [admiral, visible]);
  return painted;
}

/** 설치 화면이 걷혀 이 문서가 보이고 초점을 받았는가. */
function useEntryLifted(): boolean {
  const [lifted, setLifted] = useState(() => document.visibilityState === "visible" && document.hasFocus());
  useEffect(() => {
    if (lifted) return undefined;
    const check = (): void => { if (document.visibilityState === "visible" && document.hasFocus()) setLifted(true); };
    const timer = setTimeout(() => setLifted(true), ENTRY_WAIT_MS);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [lifted]);
  return lifted;
}

function StartScene() {
  const locale = useConsoleLocale();
  const language = locale === "ko" ? "ko" : "en";
  const copy = startCopy(language);
  const t = useT();
  const server = useOptionalActiveServerStore();
  const layerId = usePopupLayerId();
  const connection = useStartConnection();

  const [progress, setProgress] = useState(openingProgress);
  const { step, name, base, provider } = progress;
  /** 보낸 부탁을 다른 AI로 다시 보내려고 연 장면이다. 저장된 기록은 답장을 받을 때까지 그대로 둔다. */
  const [repick] = useState(() => readStartProgress()?.step === "sent");
  const alias = name.trim();
  /** 사령관이 무대에 나와 있는가. 이름을 적거나 얼굴을 고르는 순간부터다. */
  const [crew, setCrew] = useState(() => progress.base > 0 && (progress.step === "ask" || alias !== ""));
  const [leaving, setLeaving] = useState<"commodore" | "admiral" | null>(null);
  const [line, setLine] = useState<{ readonly who: "admiral" | "commodore"; readonly text: string } | null>(null);
  /** 같은 말을 다시 하면 아무것도 바꾸지 않는다. */
  const say = useCallback((who: "admiral" | "commodore", text: string) => {
    setLine((current) => current?.who === who && current.text === text ? current : { who, text });
  }, []);
  const [admiralState, setAdmiralState] = useState<AdmiralStarState>("idle");
  const [crewState, setCrewState] = useState<MongleState>("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [browsing, setBrowsing] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLDivElement>(null);
  const admiralRef = useRef<HTMLDivElement>(null);
  const lifted = useAdmiralPainted(admiralRef, useEntryLifted());
  const commodoreRef = useRef<HTMLDivElement>(null);
  const tagRef = useRef<HTMLDivElement>(null);
  const speechRef = useRef<HTMLDivElement>(null);
  const auraRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const flyRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const composerRef = useRef<HTMLFormElement>(null);
  const requestRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<StartStage | null>(null);
  const primaryRef = useRef<HTMLElement | null>(null);
  /** 다음이 이미 정해진 짧은 사이. 이때 누르면 기다리지 않고 넘어간다. */
  const skipRef = useRef<(() => void) | null>(null);
  const cleanups = useRef(new Set<() => void>());
  const composing = useRef(false);
  /** 만들고 있거나 만든 사령관. 보내기는 이것이 끝나기를 기다린다. */
  const prepared = useRef<Promise<string> | null>(null);
  const folders = useRef(new Set<string>());

  const update = useCallback((next: Partial<SceneProgress>) => {
    setProgress((current) => {
      const merged = { ...current, ...next };
      if (!repick) saveStartProgress(merged);
      return merged;
    });
  }, [repick]);
  const go = useCallback((next: StartStep) => {
    skipRef.current = null;
    setProblem(null);
    update({ step: next });
  }, [update]);

  // ── 무대 ──
  useLayoutEffect(() => {
    const stage = new StartStage({
      root: rootRef.current!, admiral: admiralRef.current!, commodore: commodoreRef.current!, tag: tagRef.current!,
      speech: speechRef.current!, aura: auraRef.current!, ring: ringRef.current!,
    }, () => readReducedMotion(undefined));
    stageRef.current = stage;
    const resize = new ResizeObserver(() => stage.resize(panelRef.current));
    resize.observe(rootRef.current!);
    const pending = cleanups.current;
    return () => {
      resize.disconnect();
      stage.dispose();
      stageRef.current = null;
      for (const cleanup of pending) cleanup();
      pending.clear();
      delete document.documentElement.dataset.startSeating;
      delete document.documentElement.dataset.startRequest;
    };
  }, []);
  const entered = useRef(false);
  useLayoutEffect(() => {
    if (!lifted || leaving) return;
    const stage = stageRef.current;
    if (!stage) return;
    if (entered.current) stage.show(step, crew, panelRef.current);
    else {
      entered.current = true;
      stage.enter(step, crew, panelRef.current);
    }
  }, [crew, leaving, lifted, step]);
  useLayoutEffect(() => { stageRef.current?.speak(line?.who ?? "admiral", line !== null); }, [line]);

  // ── 장면마다의 첫마디 ──
  const helloLine = copy.hello(alias.length > 24 ? `${[...alias].slice(0, 23).join("")}…` : alias);
  useEffect(() => {
    if (!lifted || leaving) return undefined;
    if (step === "greet") {
      say("admiral", copy.greet);
      setAdmiralState("complete");
      const timer = setTimeout(() => setAdmiralState("idle"), 2_600);
      return () => clearTimeout(timer);
    }
    setAdmiralState("idle");
    if (step === "crew") say("admiral", crew ? copy.named : copy.call);
    if (step === "ask") say("commodore", helloLine);
    return undefined;
    // 장면이 바뀔 때만 말을 새로 꺼낸다. 이름을 고치는 동안에는 아래 손잡이가 정한다.
  }, [copy, leaving, lifted, step]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!lifted || leaving) return;
    primaryRef.current?.focus({ preventScroll: true });
  }, [connection.phase, connection.login.phase, connection.installError, leaving, lifted, step]);

  // ── AI 연결 ──
  const chosenName = connection.provider ? START_PROVIDER_NAME[connection.provider] : "";
  const adopted = useRef(false);
  const [resendFailed, setResendFailed] = useState(false);
  const resetConnection = connection.reset;
  useEffect(() => {
    if (step !== "ai" || leaving || !lifted) return;
    if (connection.phase === "pick" && connection.ready && !repick) {
      adopted.current = true;
      connection.adopt(connection.ready);
      return;
    }
    if (connection.phase === "connected") return;
    adopted.current = false;
    const failed = connection.login.phase === "failed";
    setAdmiralState(connection.phase === "install" && !connection.installError ? "working" : "idle");
    say("admiral", connection.phase === "pick" ? resendFailed ? copy.repickFailed : repick ? copy.repick : copy.pick
      : connection.phase === "install" ? connection.installError ? copy.installFailed : copy.installing(chosenName)
      : connection.blocked ? copy.unusable(chosenName) : failed ? copy.signInFailed : copy.signIn(chosenName));
  }, [chosenName, connection, copy, leaving, lifted, repick, resendFailed, say, step]);

  const connectedTo = step === "ai" && connection.phase === "connected" ? connection.provider : null;
  useEffect(() => {
    if (!connectedTo) return undefined;
    update({ provider: connectedTo });
    say("admiral", adopted.current ? copy.already(START_PROVIDER_NAME[connectedTo]) : copy.connected);
    let moved = false;
    const next = (): void => {
      if (moved) return;
      moved = true;
      if (repick) resendRef.current(connectedTo, resetConnection);
      else go("crew");
    };
    const stop = absorbLogo({
      fly: flyRef.current, ring: ringRef.current, root: rootRef.current, stage: stageRef.current,
      from: adopted.current ? null : panelRef.current?.querySelector(".start-pick.is-mine .start-pick-mark") ?? null,
      onArrive: () => setAdmiralState("complete"),
    });
    skipRef.current = next;
    const timer = setTimeout(next, CONNECTED_MS);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [connectedTo, copy, go, repick, resetConnection, say, update]);

  // ── 첫 사령관 ──
  const appear = (nextBase: number): void => {
    if (crew) return;
    setCrew(true);
    setCrewState("done");
    const timer = setTimeout(() => setCrewState("idle"), 1_500);
    cleanups.current.add(() => clearTimeout(timer));
    if (nextBase !== base) update({ base: nextBase });
  };
  const rename = (value: string): void => {
    const next = composing.current ? value : clampCommodoreAlias(value);
    setProblem(null);
    if (next.trim() && !crew) {
      const face = base || 1 + Math.floor(Math.random() * MONGLE_BASE_COUNT);
      appear(face);
      say("admiral", copy.face);
      update({ name: next, base: face });
      return;
    }
    update({ name: next });
  };
  const choose = (nextBase: number): void => {
    update({ base: nextBase });
    if (crew) stageRef.current?.hop();
    else appear(nextBase);
    say("admiral", alias ? copy.suits : copy.nameless);
    if (!alias) primaryRef.current?.focus({ preventScroll: true });
  };
  const prepare = useCallback((given: string | null): Promise<string> => {
    const task = (async () => {
      const id = given ?? await createStartCommodore(alias, base, server);
      update({ commodoreId: id });
      return id;
    })();
    prepared.current = task;
    // 실패는 기다리는 쪽이 읽는다. 아무도 기다리지 않는 동안 오류로 새지 않게 한다.
    task.catch(() => undefined);
    return task;
  }, [alias, base, server, update]);
  const team = (): void => {
    if (!alias || composing.current) return;
    update({ name: alias });
    void prepare(progress.commodoreId).catch(() => {
      prepared.current = null;
      go("crew");
      setProblem(copy.createFailed);
    });
    go("ask");
  };

  // ── 첫 부탁 ──
  const send = async (text: string, source: Element | null, folder: string | null = null): Promise<void> => {
    if (sending || !text.trim()) return;
    const from = source?.getBoundingClientRect() ?? null;
    setSending(true);
    setProblem(null);
    setCrewState("running");
    try {
      const id = await (prepared.current ?? prepare(progress.commodoreId));
      await assignStartProvider(provider, id, server);
      if (folder && !folders.current.has(folder)) {
        await addStartFolder(id, folder, server);
        folders.current.add(folder);
      }
      await sendStartRequest(id, text, server);
      saveStartProgress({ ...progress, step: "sent", commodoreId: id });
      leaveTo(id, { text, from });
    } catch (error) {
      setSending(false);
      setCrewState("idle");
      setProblem(error instanceof StartModelUnavailableError && provider ? copy.modelFailed(START_PROVIDER_NAME[provider])
        : folder && !folders.current.has(folder) ? describeTheaterRegistrationError(error, t) : copy.sendFailed);
    }
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void send(draft.trim(), requestRef.current);
  };
  const browse = (): void => {
    setProblem(null);
    say("commodore", copy.folder);
    setBrowsing(true);
  };

  // ── 마무리와 「나중에」 ──
  const finished = useRef(false);
  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    closeOnboarding();
  }, []);

  /** 콘솔이 자리를 그릴 때까지 기다렸다가 바탕을 걷고 두 캐릭터를 앉힌다. */
  const depart = async (kind: "commodore" | "admiral", request: { readonly text: string; readonly from: DOMRect | null } | null): Promise<void> => {
    skipRef.current = null;
    setLine(null);
    setLeaving(kind);
    const root = rootRef.current;
    const stage = stageRef.current;
    const shell = (): HTMLElement | null => document.querySelector<HTMLElement>(".companion-chat-shell");
    const admiralSeat = (): HTMLElement | null => { const found = shell(); return found && (findChatAdmiral(found)?.element ?? null); };
    const partnerSeat = (): HTMLElement | null => shell()?.querySelector<HTMLElement>(PARTNER_SEAT) ?? null;
    const shown = (): boolean => admiralSeat() !== null && (kind === "admiral" || (findChatAdmiral(shell()!)?.kind === "back" && partnerSeat() !== null));
    const until = performance.now() + SEAT_WAIT_MS;
    while (!shown() && performance.now() < until) await pause(16);
    if (!root?.isConnected || !stage) return;
    const fade = (ms: number): void => {
      root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: "ease", fill: "forwards" }).finished.then(finish, finish);
    };
    if (readReducedMotion(undefined) || !shown()) {
      fade(CALM_FADE_MS);
      return;
    }
    const html = document.documentElement;
    html.dataset.startSeating = kind;
    const seat = (kind === "admiral" ? admiralSeat() : partnerSeat())!.getBoundingClientRect();
    const own = root.getBoundingClientRect();
    backRef.current?.style.setProperty("--start-hole-x", `${seat.x + seat.width / 2 - own.x}px`);
    backRef.current?.style.setProperty("--start-hole-y", `${seat.y + seat.height / 2 - own.y}px`);
    root.dataset.lifting = "true";
    if (kind === "commodore") cleanups.current.add(flyComposer(composerRef.current, root));
    if (request) cleanups.current.add(flyRequest(ghostRef.current, request.from));
    stage.leave({
      admiral: () => admiralSeat()?.getBoundingClientRect() ?? null,
      commodore: () => partnerSeat()?.getBoundingClientRect() ?? null,
    }, kind === "commodore", () => {
      // 콘솔의 두 아바타가 그려진 것을 보고 넘겨준다. 넘기는 장에 둘 다 비지 않게 한다.
      cleanups.current.add(waitPaintedThen(admiralSeat, () => {
        delete html.dataset.startSeating;
        cleanups.current.add(waitAnimationFrames(2, () => fade(FADE_MS)));
      }, { timeoutMs: PAINT_WAIT_MS }));
    });
    skipRef.current = () => stage.hurry();
  };
  const leaveTo = (commodoreId: string, request: { readonly text: string; readonly from: DOMRect | null } | null): void => {
    setZoneCommodore(commodoreId);
    openCommodoreConversation(commodoreId);
    void depart("commodore", request);
  };
  /** 새로 고른 AI로 같은 부탁을 다시 보내고 대화로 돌아간다. */
  const resend = async (next: StartProvider, giveUp: () => void): Promise<void> => {
    const id = progress.commodoreId;
    if (id === null) return;
    try {
      await assignStartProvider(next, id, server);
      await resendStartRequest(id);
      saveStartProgress({ ...progress, step: "sent", provider: next });
      leaveTo(id, null);
    } catch {
      setResendFailed(true);
      giveUp();
    }
  };
  const resendRef = useRef<(next: StartProvider, giveUp: () => void) => void>(() => undefined);
  useEffect(() => { resendRef.current = (next, giveUp) => { void resend(next, giveUp); }; });
  const later = (): void => {
    if (leaving) return;
    if (repick && progress.commodoreId !== null) { leaveTo(progress.commodoreId, null); return; }
    if (step !== "ask") {
      // 인사만 보고 나가도 제독 첫 화면에서 이어서 할 수 있어야 한다.
      saveStartProgress(progress);
      void depart("admiral", null);
      return;
    }
    setSending(true);
    void (prepared.current ?? prepare(progress.commodoreId)).then(
      async (id) => {
        await assignStartProvider(provider, id, server).catch(() => undefined);
        saveStartProgress(null);
        leaveTo(id, null);
      },
      () => setSending(false),
    );
  };

  usePopupDismiss({ open: !leaving, layerId, surfaceRef: rootRef, dismissOnOutsidePointer: false, outsidePolicy: "topmost", onDismiss: later });
  usePopupFocus({ open: !leaving, layerId, containerRef: rootRef, initialFocusRef: primaryRef, trapTab: true, restoreFocus: false });

  // 움직이는 중에 누르면 다음이 정해져 있을 때는 바로 가고, 아니면 남은 움직임을 마친다.
  const onPointerDown = (target: EventTarget): void => {
    if (target instanceof Element && target.closest("button, input, a")) return;
    const skip = skipRef.current;
    if (skip) {
      skipRef.current = null;
      skip();
    } else if (stageRef.current?.moving) stageRef.current.hurry();
  };

  const tone = mongleBase(base || 1).tone;
  const primary = (node: HTMLElement | null): void => { if (node) primaryRef.current = node; };
  const speaking = line !== null && !leaving;
  const activity: MongleActivity | null = crewState === "running" ? "think" : null;

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking={!leaving}>
      <div
        ref={rootRef}
        className="start-onboarding"
        role="dialog"
        aria-modal={!leaving}
        aria-label={copy.title}
        data-testid="start-onboarding"
        data-step={leaving ? "leave" : step}
        data-entered={lifted || undefined}
        style={{ "--start-tone": `var(--mongle-${tone})`, "--start-ink": `var(--id-${tone})`, "--start-bubble": `var(--identity-bubble-${tone})` } as CSSProperties}
        onPointerDown={(event) => onPointerDown(event.target)}
      >
        <div ref={backRef} className="start-back" aria-hidden="true"><div className="start-light" /></div>
        <div className="start-dawn" aria-hidden="true" />
        <div className="start-drag" aria-hidden="true" />

        <div className="start-cast" aria-hidden="true">
          <div ref={auraRef} className="start-aura" />
          <div ref={ringRef} className="start-ring" />
          <div ref={admiralRef} className="start-actor" data-motion-scope="independent">
            <AdmiralAvatar state={admiralState} activity={admiralState === "working" ? "fetch" : null} size={ACTOR_PX} decorative testId="start-admiral" />
          </div>
          <div ref={commodoreRef} className="start-actor" data-motion-scope="independent">
            <MongleAvatar base={base || 1} role="commodore" state={crewState} activity={activity} size={ACTOR_PX} label="" decorative />
          </div>
          <div ref={tagRef} className={`start-tag${crew && (step === "crew" || step === "ask") ? "" : " is-off"}${alias ? "" : " is-blank"}`}>
            <span>{alias || copy.nameTag}</span>
          </div>
          <Speech speechRef={speechRef} text={speaking ? line.text : null} />
        </div>
        <span className="start-live" role="status">{line?.text ?? ""}</span>

        <section ref={step === "greet" ? panelRef : undefined} className="start-panel" data-on={(step === "greet" && !leaving) || undefined} inert={step !== "greet" || leaving !== null}>
          <button type="button" className="start-go" ref={step === "greet" ? primary : undefined} onClick={() => go("ai")}>{copy.start}</button>
        </section>

        <section ref={step === "ai" ? panelRef : undefined} className="start-panel" data-on={(step === "ai" && !leaving) || undefined} inert={step !== "ai" || leaving !== null}>
          <ConnectionPanel copy={copy} language={language} connection={connection} primary={step === "ai" ? primary : undefined} />
        </section>

        <section ref={step === "crew" ? panelRef : undefined} className="start-panel" data-on={(step === "crew" && !leaving) || undefined} data-warm={!leaving || undefined} inert={step !== "crew" || leaving !== null}>
          <input
            className="start-name"
            ref={step === "crew" ? primary : undefined}
            value={name}
            placeholder={copy.namePlaceholder}
            aria-label={copy.namePlaceholder}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => rename(event.target.value)}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={(event) => { composing.current = false; rename(event.currentTarget.value); }}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); team(); } }}
          />
          <div className="start-faces">
            <MongleBaseGrid role="commodore" base={crew ? base : 0} tone={null} locale={language} label={t("avatar.editor.baseGroup")} promotedLabel={t("avatar.editor.promotedGroup")} size={44} onBase={choose} />
          </div>
          <button type="button" className="start-go" disabled={!alias} onClick={team}>{copy.together}</button>
          {step === "crew" && problem ? <p className="start-problem" role="alert">{problem}</p> : null}
        </section>

        <section ref={step === "ask" ? panelRef : undefined} className="start-panel" data-on={(step === "ask" && !leaving) || undefined} data-shown={step === "ask" || undefined} inert={step !== "ask" || leaving !== null}>
          <div className="start-examples">
            {copy.examples.map((example, index) => (
              <button key={example} type="button" className="start-example" disabled={sending} aria-haspopup={index === 0 ? "dialog" : undefined}
                onClick={(event) => { if (index === 0) browse(); else void send(example, event.currentTarget); }}>
                {example}
              </button>
            ))}
          </div>
          <form ref={composerRef} className="fc-composer-capsule start-composer" onSubmit={submit}>
            <input
              ref={(node) => { requestRef.current = node; if (step === "ask") primary(node); }}
              className="fc-composer-input"
              value={draft}
              placeholder={copy.askPlaceholder}
              aria-label={copy.askLabel}
              autoComplete="off"
              readOnly={sending}
              onChange={(event) => { setDraft(event.target.value); setProblem(null); }}
            />
            <button type="submit" className="fc-composer-circle start-send" aria-label={copy.send} disabled={sending || !draft.trim()}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3.5M3.8 7.5 8 3.3l4.2 4.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
          </form>
          {step === "ask" && problem ? <p className="start-problem" role="alert">{problem}</p> : null}
        </section>

        <div ref={flyRef} className="start-fly" aria-hidden="true" data-provider={connection.provider ?? undefined}>{connection.provider ? launchProviderGlyph(connection.provider) : null}</div>
        <div ref={ghostRef} className="start-ghost" aria-hidden="true" />
        <button type="button" className="start-text start-later" inert={leaving !== null} disabled={sending} onClick={later}>{copy.later}</button>
      </div>
      <DirectoryBrowserModal
        open={browsing}
        onCancel={() => { setBrowsing(false); say("commodore", helloLine); }}
        onConfirm={(path) => {
          setBrowsing(false);
          const label = path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path;
          void send(`${copy.examples[0]} (${label})`, rootRef.current?.querySelector(".start-example") ?? null, path);
        }}
      />
    </PopupPortal>
  );
}

/** 말풍선. 글이 바뀌면 면이 새 글에 맞춰 늘거나 줄고, 이전 글은 그 자리에서 흐려진다. */
function Speech({ speechRef, text }: { readonly speechRef: React.RefObject<HTMLDivElement | null>; readonly text: string | null }) {
  const [lines, setLines] = useState<readonly { readonly id: number; readonly text: string }[]>([]);
  const serial = useRef(0);
  const shown = lines.at(-1);
  if (text !== null && text !== shown?.text) {
    serial.current += 1;
    setLines([...lines.slice(-1), { id: serial.current, text }]);
  }
  const faceRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const face = faceRef.current;
    const current = face?.querySelector<HTMLElement>(".start-speech-line:last-child");
    if (!face || !current || !speechRef.current) return undefined;
    const width = current.offsetWidth + 44;
    face.style.width = `${width}px`;
    face.style.height = `${current.offsetHeight + 26}px`;
    speechRef.current.dataset.width = String(width);
    if (lines.length < 2) return undefined;
    const timer = setTimeout(() => setLines((now) => now.slice(-1)), 220);
    return () => clearTimeout(timer);
  }, [lines, speechRef]);
  return (
    <div ref={speechRef} className={`start-speech${text === null ? " is-off" : ""}`}>
      <div ref={faceRef} className="start-speech-face">
        {lines.map((item) => <p key={item.id} className={`start-speech-line${item === shown ? "" : " is-old"}`}>{item.text}</p>)}
      </div>
      <i className="start-speech-lobe" />
      <i className="start-speech-bead" />
    </div>
  );
}

/** AI 셋과 그 아래의 지금 단계. 고르면 나머지는 물러나고 고른 것만 가운데에 남는다. */
function ConnectionPanel({ copy, language, connection, primary }: {
  readonly copy: StartCopy;
  readonly language: "ko" | "en";
  readonly connection: StartConnection;
  readonly primary: ((node: HTMLElement | null) => void) | undefined;
}) {
  const t = getModelsT(language);
  const { phase, provider, runtime, installError } = connection;
  const chosen = provider ? START_PROVIDERS.indexOf(provider) : -1;
  const progress = runtime?.action.phase;
  const step = progress === "downloading" ? 2 : progress === "installing" ? 3 : progress === "verifying" || progress === "done" ? 4 : 1;
  const phaseKey = (["starting", "downloading", "installing", "verifying"] as const)[step - 1]!;
  const manual = runtime?.manualCommands && (runtime.status === "unsupported" ? runtime.manualCommands.update : runtime.manualCommands.install);
  return (
    <>
      <div className="start-picks" data-phase={phase === "pick" ? undefined : phase} role="group" aria-label={copy.pick.replace("\n", " ")}>
        {START_PROVIDERS.map((id, index) => (
          <button
            key={id}
            type="button"
            className={`start-pick${id === provider ? " is-mine" : ""}`}
            data-provider={id}
            ref={index === 0 && phase === "pick" ? primary : undefined}
            inert={phase !== "pick"}
            style={{ "--start-pick-shift": chosen < 0 ? "0%" : `${(1 - chosen) * 100}%`, "--start-pick-away": `${Math.sign(index - chosen) * 30}px` } as CSSProperties}
            onClick={() => connection.pick(id)}
          >
            <span className="start-pick-mark" aria-hidden="true">{launchProviderGlyph(id)}</span>
            {START_PROVIDER_NAME[id]}
          </button>
        ))}
      </div>
      <div className="start-connect" key={`${phase}:${installError ? "error" : ""}`}>
        {phase === "pick" ? <p className="start-note">{copy.pickNote}</p> : null}
        {phase === "install" && !installError ? <>
          <p className="start-note" role="status">{t(`runtimes.phase.${phaseKey}`)}</p>
          <span className="start-track" role="progressbar" aria-label={t(`runtimes.phase.${phaseKey}`)} aria-valuemin={0} aria-valuemax={4} aria-valuenow={step}><i style={{ inlineSize: `${step * 25}%` }} /></span>
        </> : null}
        {phase === "install" && installError ? <>
          <p className="start-note" role="alert">{t(`runtimes.error.${installError}`)}</p>
          {manual ? <code className="start-command">{manual}</code> : null}
          <button type="button" className="start-go" ref={primary} onClick={connection.retryInstall}>{copy.retry}</button>
        </> : null}
        {phase === "login" ? <SignIn copy={copy} language={language} connection={connection} primary={primary} /> : null}
        {phase === "install" || phase === "login" ? <div className="start-links">
          {connection.login.phase === "pending" && connection.login.url ? <button type="button" className="start-text" onClick={connection.openSignInPage}>{copy.signInAgain}</button> : null}
          <button type="button" className="start-text" onClick={connection.reset}>{copy.otherAi}</button>
        </div> : null}
      </div>
    </>
  );
}

function SignIn({ copy, language, connection, primary }: {
  readonly copy: StartCopy;
  readonly language: "ko" | "en";
  readonly connection: StartConnection;
  readonly primary: ((node: HTMLElement | null) => void) | undefined;
}) {
  const t = getQuotaT(language);
  const { api, login, provider } = connection;
  if (connection.blocked) {
    return <>
      <p className="start-note" role="alert">{copy.unusableNote}</p>
      <button type="button" className="start-go" ref={primary} onClick={connection.recheck}>{copy.checkAgain}</button>
    </>;
  }
  if (login.phase === "pending" && api && provider) {
    return <>
      {acceptsPaste(provider, login)
        ? <PasteCode copy={copy} language={language} api={api} provider={provider} primary={primary} />
        : <>
          <p className="start-note" role="status">{copy.waiting}</p>
          {login.userCode ? <strong className="start-code">{login.userCode}</strong> : null}
          <span className="start-track is-flowing"><i /></span>
        </>}
    </>;
  }
  if (login.phase === "failed" && provider) {
    return <>
      <p className="start-note" role="alert">{t(LOGIN_FAILURE_KEY[login.reason], { provider: START_PROVIDER_NAME[provider] })}</p>
      <button type="button" className="start-go" ref={primary} onClick={connection.signIn}>{copy.retry}</button>
    </>;
  }
  const busy = login.phase === "starting";
  return <button type="button" className="start-go" ref={primary} disabled={!api || busy} aria-busy={busy} onClick={connection.signIn}>{busy ? t("quota.login.starting") : copy.signInAction}</button>;
}

/** 승인하면 브라우저가 코드를 보여 주는 로그인. 그 코드를 여기에 붙여 넣는다. */
function PasteCode({ copy, language, api, provider, primary }: {
  readonly copy: StartCopy;
  readonly language: "ko" | "en";
  readonly api: NonNullable<StartConnection["api"]>;
  readonly provider: StartProvider;
  readonly primary: ((node: HTMLElement | null) => void) | undefined;
}) {
  const t = getQuotaT(language);
  const field = useLoginCodeField(api, provider);
  return (
    <form className="start-paste" onSubmit={field.submit}>
      <p className="start-note">{t("quota.login.paste.hint")}</p>
      <div className="fc-composer-capsule">
        <input ref={primary} className="fc-composer-input" type="text" autoComplete="off" autoCapitalize="off" spellCheck={false}
          placeholder={copy.code} aria-label={t("quota.login.code")} aria-invalid={field.error === "invalid"} value={field.value} onChange={(event) => field.change(event.target.value)} />
        <button type="submit" className="start-confirm" disabled={field.busy || !field.value.trim()}>{t("quota.login.paste.submit")}</button>
      </div>
      {field.error ? <p className="start-problem" role="alert">{t(field.error === "failed" ? "quota.login.paste.failed" : provider === "claude" ? "quota.login.paste.invalid" : "quota.login.paste.invalidCode")}</p> : null}
    </form>
  );
}

/** 연결한 AI의 로고가 제독에게 들어간다. */
function absorbLogo({ fly, ring, root, stage, from, onArrive }: {
  readonly fly: HTMLElement | null;
  readonly ring: HTMLElement | null;
  readonly root: HTMLElement | null;
  readonly stage: StartStage | null;
  readonly from: Element | null;
  readonly onArrive: () => void;
}): () => void {
  const calm = readReducedMotion(undefined);
  const arrive = (): void => {
    if (fly) fly.style.visibility = "hidden";
    stage?.pulse();
    onArrive();
    ring?.animate(
      calm ? [{ opacity: 0 }, { opacity: 0.4 }, { opacity: 0 }] : [{ opacity: 0.7, transform: "scale(0.45)" }, { opacity: 0, transform: "scale(1.35)" }],
      { duration: 900, easing: EASE_SPRING },
    );
  };
  if (!fly || !root || !stage || calm) {
    arrive();
    return () => undefined;
  }
  const own = root.getBoundingClientRect();
  const start = from?.getBoundingClientRect();
  const size = fly.offsetWidth;
  const x = start ? start.x - own.x : own.width / 2 - size / 2;
  const y = start ? start.y - own.y : own.height * 0.62;
  const goal = stage.admiralCenter();
  const at = (left: number, top: number, scale: number): string => `translate(${left}px, ${top}px) scale(${scale})`;
  fly.style.visibility = "visible";
  const flight = fly.animate([
    { transform: at(x, y, start ? 1 : 0.3), opacity: start ? 1 : 0 },
    { transform: at(x + (start ? 34 : 0), y - (start ? 30 : -14), 1.12), opacity: 1, offset: 0.32, easing: "cubic-bezier(0.5, 0, 0.7, 0.4)" },
    { transform: at(goal.x - size / 2, goal.y - size / 3, 0.25), opacity: 0.9 },
  ], { duration: 820, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "forwards" });
  flight.onfinish = arrive;
  return () => {
    flight.onfinish = null;
    flight.cancel();
    fly.style.visibility = "hidden";
  };
}

/**
 * `element`를 지금 자리에서 `goal`이 말하는 자리로 옮긴다. 콘솔은 막 자리를 잡는 중이라 도착할 자리를 매 프레임 다시 읽는다.
 * 요소는 `left: 0; top: 0`에 서 있어야 하고, 좌표는 그 기준 상자에서 잰다.
 */
function glide(element: HTMLElement, from: DOMRect, goal: () => DOMRect | null, durationMs: number, onDone?: () => void): () => void {
  const began = performance.now();
  let frame = 0;
  const step = (now: number): void => {
    const own = element.offsetParent?.getBoundingClientRect();
    const target = goal();
    if (own && target && target.width > 0) {
      const time = Math.min(1, Math.max(0, (now - began) / durationMs));
      const k = time >= 1 ? 1 : 1 - 2 ** (-10 * time);
      element.style.width = `${from.width + (target.width - from.width) * k}px`;
      element.style.transform = `translate(${from.x + (target.x - from.x) * k - own.x}px, ${from.y + (target.y - from.y) * k - own.y}px)`;
      if (time >= 1 && onDone) {
        const done = onDone;
        onDone = undefined;
        done();
      }
    }
    // 도착한 뒤에도 넘겨줄 때까지 자리에 붙어 있는다.
    frame = requestAnimationFrame(step);
  };
  // 다음 프레임을 기다리면 그사이 왼쪽 위 구석에 한 번 그려진다. 출발 자리는 지금 정한다.
  step(began);
  return () => cancelAnimationFrame(frame);
}

/** 쓰던 입력창이 대화의 입력창 자리로 내려간다. */
function flyComposer(composer: HTMLElement | null, root: HTMLElement): () => void {
  if (!composer) return () => undefined;
  const from = composer.getBoundingClientRect();
  // React가 쥔 칸은 그대로 두고 모습만 떠서 옮긴다.
  const flying = composer.cloneNode(true) as HTMLElement;
  flying.dataset.flying = "true";
  flying.inert = true;
  root.append(flying);
  composer.style.visibility = "hidden";
  const stop = glide(flying, from, () => document.querySelector(COMPOSER_SEAT)?.getBoundingClientRect() ?? null, 850);
  return () => {
    stop();
    flying.remove();
  };
}

/** 쓴 부탁이 대화의 첫 말풍선이 된다. 진짜 말풍선이 서면 그 자리로 날아가 겹친 뒤 사라진다. */
function flyRequest(ghost: HTMLElement | null, from: DOMRect | null): () => void {
  let frame = 0;
  let stop: (() => void) | null = null;
  const html = document.documentElement;
  const land = (): void => {
    delete html.dataset.startRequest;
    if (ghost) ghost.style.visibility = "hidden";
  };
  const sent = (): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>(SENT_BUBBLE)].at(-1);
  const until = performance.now() + BUBBLE_WAIT_MS;
  const look = (): void => {
    const bubble = sent();
    const goal = bubble?.getBoundingClientRect();
    if (!bubble || !goal || goal.width <= 0) {
      if (performance.now() < until) frame = requestAnimationFrame(look);
      return;
    }
    if (!ghost || !from) return;
    html.dataset.startRequest = "flying";
    ghost.textContent = bubble.textContent;
    ghost.animate([{ backgroundColor: "transparent" }, {}], { duration: 420, easing: "ease" });
    const start = new DOMRect(from.x, from.y + from.height / 2 - goal.height / 2, goal.width, goal.height);
    stop = glide(ghost, start, () => sent()?.getBoundingClientRect() ?? null, 900, land);
    ghost.style.visibility = "visible";
  };
  frame = requestAnimationFrame(look);
  return () => {
    cancelAnimationFrame(frame);
    stop?.();
    land();
  };
}
