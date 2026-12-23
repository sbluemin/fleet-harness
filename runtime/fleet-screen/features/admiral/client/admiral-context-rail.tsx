import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  ADMIRAL_BROWSER_SCOPE_ID,
  ADMIRAL_DEFAULT_COORDINATES,
  ADMIRAL_DEFAULT_REPORT_LEVEL,
  ADMIRAL_REPORT_LEVELS,
  type AdmiralReportLevel,
  isTaskVisibleByDefault,
  type AdmiralRunStatus,
  type AdmiralSpeedChoice,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { AgentEffort, ModelRoster } from "@fleet-console/protocol/features/models/shared/models";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { registerContextRailProvider, type ContextRailProvider } from "../../workspace/client/conversation/context-rail/registry.js";
import type { ContextRailExtraItem, ContextRailSession } from "../../workspace/shared/context-rail.js";
import type { ConversationAvatarHeaderConfig } from "../../workspace/shared/conversation-surfaces.js";
import { measureOf } from "../../commodore/client/commodore-context.js";
import { SingleRoleModelRailSettings } from "../../commodore/client/commodore-composer-settings.js";
import { useObjectivePanelDrawerMode } from "../../commodore/client/commodore-objective-panel-store.js";
import { SharedRoutinesPanel } from "../../commodore/client/commodore-routines.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import { admiralAccent } from "./admiral-accent.js";
import { AdmiralAvatar } from "./admiral-avatar.js";
import { useAdmiralNavigation } from "./admiral-nav-context.js";
import {
  ADMIRAL_SURFACE_ID,
  getAdmiralModelsCapability,
  hasVisibleAdmiralTranscript,
  isAdmiralRailVisible,
  nextAdmiralTaskExpiryDelayMs,
  removeAdmiralRoutine,
  sendAdmiralMessage,
  setAdmiralCoordinates,
  setAdmiralReportLevel,
  toggleAdmiralRail,
  toggleAdmiralRoutine,
  useAdmiralSnapshot,
  type AdmiralClientSnapshot,
} from "./admiral-state.js";
import { takeAdmiralWelcomeAvatarRect } from "./admiral-welcome.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";

export const ADMIRAL_CONTEXT_SESSION_ID = ADMIRAL_BROWSER_SCOPE_ID;

const ActivityChipGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 8.5h2.7l1.6-4.2 2.4 7.4 1.7-3.2H14" />
  </svg>
);

function ReportLevelPanel({ language }: { readonly language: AdmiralLanguage }) {
  const t = getAdmiralT(language);
  const { state, installed } = useAdmiralSnapshot();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const select = async (level: AdmiralReportLevel) => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      await setAdmiralReportLevel(level);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="commodore-edge-panel workspace-avatar-panel" style={admiralAccent}>
      <div role="radiogroup" aria-label={t("admiral.reports.title")} aria-busy={saving}>
        {ADMIRAL_REPORT_LEVELS.map((level) => (
          <label key={level} className="admiral-report-option">
            <input
              type="radio"
              name="admiral-report-level"
              checked={state?.reportLevel === level}
              disabled={!installed || !state}
              onChange={() => void select(level)}
            />
            <span>
              {t(`admiral.reports.${level}`)}
              <small>{t(`admiral.reports.${level}.detail`)}</small>
            </span>
          </label>
        ))}
      </div>
      {failed && <span role="alert">{t("admiral.reports.failed")}</span>}
    </div>
  );
}

const RoutinesChipGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M13 8a5 5 0 1 1-1.45-3.55" />
    <path d="M13 3.2v2.7h-2.7" />
  </svg>
);

/** 사령관 `commodoreContextSession`과 같은 측정(`measureOf`)·제독 전용 압축 안내로 제독 컨텍스트 세션을 구성한다. */
export function admiralContextSession(
  name: string,
  context: AdmiralRunStatus["context"],
  language: AdmiralLanguage,
): ContextRailSession {
  const t = getAdmiralT(language);
  const measure = measureOf(context);
  const footnote = measure?.compactAt !== undefined
    ? t("admiral.context.foot", { percent: Math.round((measure.compactAt / measure.max) * 100) })
    : undefined;
  return {
    id: ADMIRAL_CONTEXT_SESSION_ID,
    name,
    role: "commodore",
    measure,
    focus: true,
    ...(footnote ? { footnote } : {}),
  };
}

export function useAdmiralModelRoster(): ModelRoster | null {
  const models = getAdmiralModelsCapability();
  const subscribe = useCallback(
    (listener: () => void) => (models ? models.subscribe(listener) : () => undefined),
    [models],
  );
  const getSnapshot = useCallback(
    () => (models ? models.read("agent") : null),
    [models],
  );
  useEffect(() => {
    if (models && models.read("agent") === null) {
      void models.load("agent").catch(() => undefined);
    }
  }, [models]);
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

function nextAdmiralRoutineWord(
  ct: ReturnType<typeof getCommodoreT>,
  routines: readonly { readonly id: string; readonly name: string; readonly enabled: boolean }[],
  run: AdmiralRunStatus | undefined,
): string | null {
  if (!run || run.phase !== "idle") return null;
  const times = run.routineNextRuns ?? {};
  const routine = routines
    .filter((r) => r.enabled && times[r.id] !== undefined)
    .sort((a, b) => times[a.id]! - times[b.id]!)[0];
  if (!routine) return null;
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: run.routineTimeZone,
  }).format(times[routine.id]!);
  return ct("commodore.drawer.nextRoutine", { name: routine.name, time });
}

/**
 * 제독 대화의 우측 컨텍스트 레일 제공자.
 * 사령관 `CommodoreContextRail`과 같은 구조(모델 설정 칩 · 활동 카드 · 루틴 카드 · 보고 카드 · 브라우저 칩 · 쿼터 링)를 공유한다.
 */
const AdmiralContextRail: ContextRailProvider = ({ scope, children }) => {
  const language: AdmiralLanguage = useConsoleLocale() === "ko" ? "ko" : "en";
  const t = getAdmiralT(language);
  const ct = getCommodoreT(language);
  const snap = useAdmiralSnapshot();
  const roster = useAdmiralModelRoster();
  const nav = useAdmiralNavigation();
  const hostActivity = nav?.activityPanel;
  const { isDrawer: isDrawerViewport } = useObjectivePanelDrawerMode();
  const railVisible = hostActivity ? hostActivity.open : isAdmiralRailVisible(snap, isDrawerViewport);

  const isAdmiralScope = scope.kind === "surface" && scope.surfaceId === ADMIRAL_SURFACE_ID;
  const state = snap.state;
  const name = t("admiral.name");
  const starState = state?.star.state ?? "idle";
  const attentionTone = state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn";
  const attentionCount = state?.star.attentionCount ?? 0;
  const activeTasks = state?.star.activeTasks ?? 0;
  const tasks = state?.tasks ?? [];
  const [, setExpiryTick] = useState(0);
  const now = Date.now();
  const nextExpiryMs = nextAdmiralTaskExpiryDelayMs(tasks, now);
  useEffect(() => {
    if (nextExpiryMs === null) return;
    const timer = window.setTimeout(() => setExpiryTick((v) => v + 1), nextExpiryMs);
    return () => window.clearTimeout(timer);
  }, [nextExpiryMs]);
  const totalActivityCount = tasks.filter((task) => isTaskVisibleByDefault(task, now)).length;

  const coords = state?.coordinates ?? state?.defaults ?? ADMIRAL_DEFAULT_COORDINATES;
  const defaults = state?.defaults ?? ADMIRAL_DEFAULT_COORDINATES;
  const handlePickModel = useCallback((next: { readonly model?: string; readonly effort?: string; readonly speed?: string }) => {
    const nextModel = next.model ?? coords.model;
    const nextEffort = (next.effort ?? coords.effort) as AgentEffort;
    const nextSpeed = (next.speed ?? coords.speed) as AdmiralSpeedChoice | undefined;
    void setAdmiralCoordinates({
      model: nextModel,
      effort: nextEffort,
      ...(nextSpeed ? { speed: nextSpeed } : {}),
    });
  }, [coords]);

  if (!isAdmiralScope) return null;

  const activityBubbleTitle = totalActivityCount > 0
    ? t("admiral.edge.activityCount", { n: totalActivityCount })
    : t("admiral.edge.activity");
  const activityBubbleDetail = attentionCount > 0
    ? t("admiral.edge.activityAttention", { n: attentionCount })
    : activeTasks > 0
      ? t("admiral.edge.activityWorking", { n: activeTasks })
      : t("admiral.edge.activityEmpty");

  const routines = state?.routines ?? [];
  const enabledRoutines = routines.filter((r) => r.enabled).length;
  const nextRoutine = nextAdmiralRoutineWord(ct, routines, state?.run);
  const routinesBubbleTitle = routines.length > 0
    ? ct("commodore.routines.count", { n: enabledRoutines, total: routines.length })
    : ct("commodore.tasks.routines");
  const routinesBubbleDetail = nextRoutine ?? ct("commodore.edge.routinesEmpty");

  const reportLevel = state?.reportLevel ?? ADMIRAL_DEFAULT_REPORT_LEVEL;
  const reportTitle = t("admiral.reports.title");
  const reportSummary = t(`admiral.reports.${reportLevel}`);
  const extras: ContextRailExtraItem[] = [
    {
      id: "activity",
      label: railVisible ? t("admiral.rail.closeToggle") : t("admiral.rail.openToggle"),
      icon: <ActivityChipGlyph />,
      value: t("admiral.edge.activity"),
      badge: attentionCount > 0 ? attentionCount : undefined,
      dot: attentionCount === 0 && (activeTasks > 0 || starState === "working" || starState === "complete"),
      pressed: railVisible,
      onPress: () => {
        if (hostActivity) {
          hostActivity.toggle();
          return;
        }
        toggleAdmiralRail(isDrawerViewport);
      },
      bubbleTitle: activityBubbleTitle,
      bubbleDetail: activityBubbleDetail,
      panelTitle: t("admiral.rail.title"),
      render: () => null,
    },
    {
      id: "routines",
      label: ct("commodore.edge.routinesAria", { summary: routinesBubbleTitle }),
      icon: <RoutinesChipGlyph />,
      value: ct("commodore.tasks.routines"),
      dot: enabledRoutines > 0,
      bubbleTitle: routinesBubbleTitle,
      bubbleDetail: routinesBubbleDetail,
      panelTitle: ct("commodore.tasks.routines"),
      panelSubtitle: name,
      render: () => (
        <div className="commodore-edge-panel workspace-avatar-panel" style={admiralAccent} data-testid="admiral-routines-panel">
          {routines.some((routine) => routine.pausedOnPromotion) && (
            <p className="commodore-routines-hint">{t("admiral.routines.paused")}</p>
          )}
          <SharedRoutinesPanel
            routines={routines}
            loaded={snap.loaded}
            online={snap.installed}
            language={language}
            routineTimeZone={state?.run.routineTimeZone}
            emptyCopy={{
              empty: t("admiral.routines.empty"),
              example: t("admiral.routines.example"),
            }}
            onToggle={toggleAdmiralRoutine}
            onRemove={removeAdmiralRoutine}
            onRunNow={async (_routine, prompt) => {
              const ok = await sendAdmiralMessage(prompt, language);
              if (!ok) throw new Error("admiral_send_failed");
            }}
          />
        </div>
      ),
    },
    {
      id: "reports",
      label: `${reportTitle} · ${reportSummary}`,
      icon: (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 11.5h10l-1.2-2V6a3.8 3.8 0 0 0-7.6 0v3.5zM7 13.6a1.4 1.4 0 0 0 2 0" />
        </svg>
      ),
      value: t("admiral.reports.chip"),
      bubbleTitle: reportTitle,
      bubbleDetail: reportSummary,
      panelTitle: reportTitle,
      panelSubtitle: name,
      render: () => <ReportLevelPanel language={language} />,
    },
  ];

  const session: ContextRailSession = {
    ...admiralContextSession(name, state?.run.context, language),
    avatar: (
      <AdmiralAvatar
        state={starState}
        activity={state?.run.step ?? null}
        attentionTone={attentionTone}
        size={26}
        decorative
        testId="admiral-rail-avatar"
      />
    ),
  };

  // 첫 화면(보이는 기록 없음)에서는 가운데 아바타가 제독을 대신하므로 레일의 제독 컨텍스트 카드만 걷는다. 기록을 불러오는 동안도 같은
  // 판정이라, 기록이 있는 대화에서도 카드가 잠깐 섰다가 머리 이름표로 옮겨 가며 깜빡이지 않는다.
  const sessions = hasVisibleAdmiralTranscript(snap) ? [session] : [];

  return (
    <>
      {children(sessions, extras, {
        accent: admiralAccent,
        settings: (
          <SingleRoleModelRailSettings
            name={name}
            title={t("admiral.composer.modelMenu")}
            scopeNote={t("admiral.composer.modelScope")}
            language={language}
            roster={roster}
            value={{
              model: coords.model,
              effort: coords.effort,
              ...(coords.speed ? { speed: coords.speed } : {}),
            }}
            fallback={{
              model: defaults.model,
              effort: defaults.effort,
            }}
            testId="admiral-model-chip"
            guideRole="admiral"
            onPick={handlePickModel}
          />
        ),
        quota: true,
      })}
    </>
  );
};

export function buildAdmiralAvatarHeaderConfig(
  snap: AdmiralClientSnapshot,
  language: AdmiralLanguage,
): ConversationAvatarHeaderConfig | null {
  if (!hasVisibleAdmiralTranscript(snap)) return null;
  const state = snap.state;
  const starState = state?.star.state ?? "idle";
  const attentionTone = state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn";
  const name = getAdmiralT(language)("admiral.name");
  return {
    context: admiralContextSession(name, state?.run.context, language),
    stage: (
      <AdmiralAvatar
        state={starState}
        activity={state?.run.step ?? null}
        attentionTone={attentionTone}
        size={80}
        decorative
        testId="admiral-header-avatar"
      />
    ),
    entranceFrom: takeAdmiralWelcomeAvatarRect,
  };
}

export function registerAdmiralContextRail(): () => void {
  return registerContextRailProvider(AdmiralContextRail);
}
