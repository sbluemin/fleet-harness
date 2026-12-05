import { readObjectiveLaunch } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { useConversationDockHeight } from "../../../../workspace/client/conversation/conversation-dock-height.js";
import { revealContextCard } from "../../../../workspace/client/conversation/context-rail/store.js";
import * as React from "react";
import { getOwnerDocument, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import type { ObjectiveRenderContext } from "../../../shared/client-contract.js";
import { AttachImageIcon } from "../../composer-primitives/icons.js";
import { ComposerAttachmentTray, ComposerMenu, ComposerMenuItem, ComposerPlusButton } from "../../composer-primitives/attachment-surface.js";
import { ComposerField, ComposerSubmitButton } from "../../composer-primitives/primitives.js";
import { ComposerQuoteTray, composerQuotePlaceholder } from "../../composer-primitives/quote-tray.js";
import { ComposerInput, consumeComposerSubmitKey, syncComposerHighlight } from "../../composer-primitives/input.js";
import { composerAttachmentNoticeText, composerT } from "../../composer-primitives/messages.js";
import { composerDeckKeyDown } from "../../composer-primitives/deck.js";
import { useComposerAttachmentInput } from "../../composer-primitives/attachment-input.js";

import { CaptionHistoryFoldGlyph, CaptionReadingWidthGlyph } from "../../../../workspace/client/components/caption-actions.js";

import { ENABLED_MENU_ITEM_SELECTOR } from "../../../../../core/client/src/chrome/components/use-menu-button-keyboard.js";
import { getT } from "../i18n/index.js";
import { MobileGlyph, useMobileSurface } from "../mobile-surface.js";
import type { TerminalMessageKey } from "../i18n/index.js";
import { CHAT_READING_WIDTHS, nextChatReadingWidth, setChatHistoryAutoFold, setChatReadingWidth, useChatHistoryAutoFold, useChatReadingWidth } from "../../terminal/shared/terminal-preferences.js";
import type { ChatReadingWidth } from "../../terminal/shared/terminal-preferences.js";
import type { AgentChatCatalog, AgentChatQueueEntry } from "./chat-events.js";
import { ChatComposerDeck, renderComposerSpans } from "./composer-deck-view.js";
import { applyDeckPick, buildDeckSections, flattenDeckRows, readConsoleCommand, readDeckToken, readResolvedTokenRanges } from "./composer-deck.js";
import type { ChatConsoleCommand } from "./composer-deck.js";
import { fetchAgentCliStatus, readAgentChatCatalog } from "../api.js";
import { CommodoreCliGate, cliGateBlocks, useCliStatusProbe } from "../../../../commodore/client/commodore-cli-status.js";
import { getT as getCommodoreT } from "../../../../commodore/client/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../../../core/client/src/runtime/server-bucket.js";
import { getComposerDraft } from "../../objective-view-state.js";
import { claimComposerKeyboardFocus } from "./composer-keyboard-focus.js";
import { drainComposerInbox, subscribeComposerInbox } from "./composer-inbox.js";
import { OriginMark, originExcerpt } from "./origin-mark.js";

// 폭 글리프의 말풍선과 설정 Select가 같은 이름을 쓴다 — 한 선호의 두 표면이 다른 어휘를 갖지 않게 한다.
// 구성원 바닥 줄의 폭 글리프가 같은 말을 쓰므로 chat-view와 공유한다.
export const READING_WIDTH_LABEL_KEY = {
  reading: "terminal.chat.readingWidth.reading",
  wide: "terminal.chat.readingWidth.wide",
  full: "terminal.chat.readingWidth.full",
} as const satisfies Record<ChatReadingWidth, TerminalMessageKey>;

/* reading-measure ÷ 넓게 measure. chat.css의 프리셋 두 값과 한 벌이고, 프로브 하나
   (reading-measure)로 두 폭을 모두 얻으려고 둔다 — 프리셋을 바꾸면 이 비율도 함께 바꾼다.
   ch가 아니라 UI 글자 크기에 자릿수를 곱한 값이라 굵기·서체·테마가 폭을 흔들지 않는다. */
const WIDE_OVER_READING = 1.4;

/**
 * 이전 대화 자동 접기 글리프 — 대화 머리 pill 과 pill 없는 구성원 바닥 줄이 같은 문을 쓴다.
 * 값은 콘솔 단위 설정이라 누르는 즉시 열린 모든 채팅 패널이 따른다(끄면 펼치고, 켜면 접는다).
 */
export function HistoryFoldButton({ language, caption = false }: { readonly language: "en" | "ko"; readonly caption?: boolean }) {
  const t = getT(language);
  const autoFold = useChatHistoryAutoFold();
  const label = t(autoFold ? "terminal.chat.historyAutoFoldOn" : "terminal.chat.historyAutoFoldOff");
  return (
    <button
      type="button"
      className={caption ? "fleet-caption-action" : "agent-chat-composer-fold"}
      onClick={() => setChatHistoryAutoFold(!autoFold)}
      aria-pressed={autoFold}
      aria-label={label}
      title={label}
    >
      <CaptionHistoryFoldGlyph autoFold={autoFold} />
    </button>
  );
}

/**
 * 지금 이 판면에서 **서로 다른 폭으로 그려지는** 프리셋만 추린다.
 *
 * 프리셋은 상한이지 고정폭이 아니라, 판면이 좁으면 reading·넓게·전체가 같은 폭으로 접힌다.
 * 그대로 세 단을 돌리면 눌러도 화면이 그대로인 단계가 생기므로, 접히는 단계는 순환에서 뺀다.
 * 재는 자리는 컴포저의 content box다 — 로그 컬럼과 가용 폭이 같아, 여기서 접히면 두 면이
 * 모두 접힌 것이다.
 *
 * 구성원 바닥 줄(MemberChatFooter)이 같은 순환을 쓰므로 공유한다 — 재는 자리는 그때 바닥 줄의
 * content box가 된다.
 */
export function useDistinctChatWidths(hostRef: React.RefObject<HTMLDivElement | null>): readonly ChatReadingWidth[] {
  const [choices, setChoices] = React.useState<readonly ChatReadingWidth[]>(CHAT_READING_WIDTHS);
  React.useEffect(() => {
    const host = hostRef.current;
    if (host === null || typeof ResizeObserver === "undefined") return;
    // reading-measure를 px로 돌려주는 자. 흐름에서 빠져 있어 컴포저 레이아웃에 영향을 주지 않고,
    // 타이포그래피 설정이 바뀌면 스스로 폭이 변해 아래 관찰자가 다시 잰다.
    const probe = document.createElement("span");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = "position:absolute;visibility:hidden;height:0;width:var(--agent-chat-reading-measure);pointer-events:none";
    host.appendChild(probe);
    const read = () => {
      const style = window.getComputedStyle(host);
      // 레이아웃 px로만 잰다. 캔버스는 패널에 scale 변환을 걸어 두므로 getBoundingClientRect는 줌이
      // 곱해진 값을 돌려주고, clientWidth/offsetWidth는 곱해지지 않은 값을 돌려준다. 둘을 섞으면
      // 줌이 1이 아닌 순간 프리셋 비교가 통째로 틀어진다 — 컨테이너 질의가 보는 단위도 이쪽이다.
      const available = host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const reading = probe.offsetWidth;
      if (!(available > 0) || !(reading > 0)) return;
      const drawn = [Math.min(reading, available), Math.min(reading * WIDE_OVER_READING, available), available];
      // 값이 커지는 순서라 바로 뒤 단계와만 비교하면 된다. 같은 폭이 겹치면 **나중 단**을 남긴다:
      // 넓게가 판면에 잘려 전체와 같아졌다면 사용자가 얻은 것은 「전체」이고, 그 이름으로 저장해야
      // 패널을 더 넓혔을 때 판면을 계속 채운다(「넓게」로 저장하면 그때 넓게 폭으로 되돌아간다).
      const next = CHAT_READING_WIDTHS.filter((_, index) => index === CHAT_READING_WIDTHS.length - 1 || Math.round(drawn[index] ?? 0) !== Math.round(drawn[index + 1] ?? 0));
      setChoices((current) => (current.length === next.length && current.every((value, index) => value === next[index]) ? current : next));
    };
    const observer = new ResizeObserver(read);
    observer.observe(host);
    observer.observe(probe);
    read();
    return () => {
      observer.disconnect();
      probe.remove();
    };
  }, [hostRef]);
  return choices;
}

/**
 * 채팅 패널에 귀속된 축약 컴포저 — execution composer primitives 블록의 두 번째 조립(첫 번째는 새 세션).
 *
 * 언제나 서 있다: 접힘도, 되돌아오는 한 줄도 없다. 읽던 자리에서 바로 쓰는 것이 이 패널의
 * 기본 동작이고, 매 턴 앞에 붙던 "펼치는 클릭" 하나가 그 기본을 가리고 있었다. 대신 크롬을
 * 줄여 자리값을 치른다 — 안내는 컨트롤 행이 지고(포커스에만 선다), 프레임 밖 셋째 줄은 없다.
 *
 * 면을 두르지 않는다. 밴드(구분선 + 한 단 올라간 배경)를 두면 패널 안에 또 하나의 패널이
 * 생겨, 첫 턴 전 가운데에 선 컴포저와 첫 턴 뒤 아래로 내려앉은 컴포저가 서로 다른 물건으로
 * 읽힌다. 남는 것은 둥근 프레임 하나이고, 자리는 여전히 in-flow다 — 대화의 마지막 줄을
 * 덮는 부유물이 되지 않는다(중앙 배치와 이동은 chat-view의 꼬리가 소유한다).
 *
 * 실행 중에는 두 문이 선다: 현재 턴을 끊는 중지 글리프와 그 뒤에 실행할 지시를 예약하는 원형
 * 전송 control이다. 한 버튼의 뜻을 Stop으로 바꾸면서 Enter는 Queue로 남기면 같은 입력이 포인터와
 * 키보드에서 다른 약속을 하므로, 둘은 화면에서도 분리한다.
 *
 * 중지는 라벨을 벗고 첨부와 같은 글리프가 된다. 도는 동안에만 서는 문 하나가 라벨까지 두르면
 * 바에서 가장 큰 물건이 되어, 정작 읽어야 할 좌표와 계기를 밀어낸다. 대신 같은 일을 키보드에도
 * 배선한다 — 프레임 안에서의 Esc이며, CLI에서 도는 턴을 끊는 그 키와 같은 자리다. 문서 전역이
 * 아니라 프레임인 이유는 한 화면에 채팅 패널이 여럿 살 수 있어서다: 전역에 걸면 Esc 한 번이
 * 보이지 않는 패널의 턴까지 끊는다. 안내는 그 키가 실제로 듣는 구간(포커스)에만 선다.
 *
 * 예약은 수가 아니라 목록이다. "N개 예약됨" 한 줄은 무엇이 밀려 있는지 말하지 못해 사용자가
 * 자기 초안을 잃었는지 예약됐는지 가릴 수 없었다. 문면을 실은 칩을 field 위에 세우고 각 칩이
 * 자기 취소를 진다. 권위는 서버다 — 화면이 자기 카운터를 세면 취소가 무엇을 지웠는지 둘이
 * 따로 말하게 되고, 그 어긋남은 사용자가 취소되지 않은 지시를 취소된 것으로 읽는 자리가 된다.
 *
 * 전송은 새 세션 멘션 전달과 같은 경로(`messageAgentSession`)라 서버 계약 변경이 없다.
 * 모델·강도는 컨트롤이 아니라 사실 표시다 — 좌표를 바꾸는 길은 새 세션을 여는 것뿐이라
 * 이 바에 직접 새긴 좌표와 계기는 읽히기만 한다.
 */

/**
 * 취소 요청 하나의 결말.
 *
 * 두 실패를 갈라야 한다. `started`는 서버가 판정한 사실이다 — 그 사이 자기 차례가 왔으니 남은 길은
 * 중지다. `unreachable`은 판정이 아니라 **판정이 없었다**는 뜻이다: 소켓이 끊겼거나 ACK가 오지 않아
 * 요청이 서버에 닿았는지조차 모르며, 그 지시는 아직 큐에 남아 있을 수 있다. 둘을 한 문구로 합치면
 * 연결이 끊긴 사용자에게 "이미 시작됐으니 턴을 중지하라"고 말하게 되는데, 그것은 사실이 아닐뿐더러
 * 필요하지 않은 파괴 동작을 권하는 것이다. 도는 턴의 중지(`stopFailed`)가 이미 같은 규율을 쓴다.
 */
export type AgentChatQueueCancelOutcome = "canceled" | "started" | "unreachable";

type QueueRejection = { readonly kind: "started" | "unreachable" };

export function AgentChatComposer({
  context,
  coordinate,
  ledge,
  turnRunning,
  stopping,
  queue,
  onStop,
  onCancelQueued,
  onOpenCoordinates,
  catalogEpoch,
  cliFailure = null,
  disabled = false,
}: {
  readonly context: ObjectiveRenderContext;
  /** 세션 좌표의 사실 표시 — 모델·강도가 별도 배지 없이 컨트롤 행 좌측에 직접 앉는다. */
  readonly coordinate: React.ReactNode;
  /**
   * 백그라운드 작업 선반 — 표시줄의 **가운데 칸**에 선다. 좌표(왼쪽)와 폭 글리프(오른쪽)
   * 사이에서 비어 있던 자리이고, 선반이 자기 행을 따로 세우던 시절 대화가 내주던 33px이
   * 여기로 들어온다. 잡이 없는 세션은 넘기지 않으며 그때 가운데 칸은 그냥 빈다.
   *
   * 노드가 아니라 함수인 이유는 이 줄의 폭 사정을 표시줄만 알기 때문이다 — 오류 알림이 좌표
   * 자리를 빌리는 동안에는 축약해 달라고 선반에 알린다.
   */
  readonly ledge?: (compact: boolean) => React.ReactNode;
  /** 지금 이 세션의 턴이 도는가 — 중지와 다음 지시 예약을 함께 세우는 축이다. */
  readonly turnRunning: boolean;
  readonly stopping: boolean;
  /**
   * 서버가 접수해 현재 턴 뒤에 실행할 지시들 — 접수 뒤 초안이 사라져도 예약 사실과 그 문면을
   * 지킨다. 서버가 소유하는 목록이라 화면은 세지 않고 그대로 그린다.
   */
  readonly queue: readonly AgentChatQueueEntry[];
  readonly onStop: () => Promise<boolean>;
  /** 아직 시작하지 않은 예약 하나를 거둔다. 실패는 사유를 갈라 돌려준다(위 타입 참조). */
  readonly onCancelQueued: (queueId: string) => Promise<AgentChatQueueCancelOutcome>;
  /** `/model`·`/effort`가 가는 자리 — 컴포저 좌표의 모델·강도 메뉴를 연다. */
  readonly onOpenCoordinates: (stage: "models" | "effort") => void;
  /** 자식의 능력 목록 판본. 오르면 이 컴포저가 들고 있던 카탈로그 사본이 만료한다. */
  readonly catalogEpoch: number;
  readonly cliFailure?: "missing" | "signedout" | null;
  readonly disabled?: boolean;
}) {
  const language = context.language ?? "en";
  const t = getT(language);
  const cliT = getCommodoreT(language);
  const ct = composerT(language);
  const activeServer = useOptionalActiveServerStore();
  const cliScopeKey = activeServer ? `${activeServer.id}:${context.objectiveId}` : context.objectiveId;
  const readCliStatus = React.useCallback(
    () => fetchAgentCliStatus(context.objectiveId, activeServer ?? getActiveServer()),
    [activeServer, context.objectiveId],
  );
  const cli = useCliStatusProbe(`${cliScopeKey}:${readObjectiveLaunch(context.objectiveRecord).model ?? ""}`, !disabled, cliFailure, readCliStatus);
  const cliBlocked = !disabled && cliGateBlocks(cli.status);
  /* 채팅 폭 — 대화 컬럼과 입력창이 함께 따르는 하나의 값이고, 이 글리프가 그 유일한 문이다
     (설정에도 같은 값을 고르는 Select가 선다). 글리프가 현재 값을 그리고, 누르면 다음 단으로
     간다 — 이 폭에서 같은 폭이 되는 단은 건너뛴다. */
  const readingWidth = useChatReadingWidth();
  const composerRef = React.useRef<HTMLDivElement | null>(null);
  useConversationDockHeight(composerRef);
  const widthChoices = useDistinctChatWidths(composerRef);
  const widthCollapsed = widthChoices.length < 2;
  const inputRef = React.useRef<HTMLTextAreaElement | null>(null);
  const draftState = getComposerDraft(context.objectiveId, activeServer ?? undefined);
  const { text: draft, attachments, attachmentNotice, quotes, sending, sentEpoch, failed } = React.useSyncExternalStore(draftState.subscribe, draftState.read, draftState.read);
  const setDraft = draftState.setText;
  const [queueRejection, setQueueRejection] = React.useState<QueueRejection | null>(null);
  /**
   * Console이 자식 대신 답한 결과 한 줄. 그 명령들은 자식에게 가지 않으므로 원장에 남을 결말이
   * 없고, 아무 말도 하지 않으면 사용자에게는 Enter가 삼켜진 것으로 보인다.
   */
  const [consoleNotice, setConsoleNotice] = React.useState<string | null>(null);
  /** `/clear`가 무장된 상태 — 한 번 더 눌러야 나간다. 되돌릴 수 없는 절단이라 확인을 끼운다. */
  const [clearArmed, setClearArmed] = React.useState(false);
  /** 응답을 기다리는 취소 좌표들 — 같은 칩의 두 번째 활성화를 삼킨다. */
  const cancelsInFlight = React.useRef(new Set<string>());
  const attachmentInput = useComposerAttachmentInput(draftState.attachments);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const plusRootRef = React.useRef<HTMLSpanElement | null>(null);
  const plusRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const menuId = React.useId();
  const plusAnchorRefs = React.useMemo(() => [plusRootRef] as const, []);
  usePopupDismiss({
    open: menuOpen,
    surfaceRef: menuRef,
    anchorRefs: plusAnchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      setMenuOpen(false);
      if (reason === "escape") plusRef.current?.focus();
    },
  });
  React.useEffect(() => {
    if (!menuOpen) return;
    const frame = window.requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>(ENABLED_MENU_ITEM_SELECTOR)?.focus();
    });
    const doc = getOwnerDocument(menuRef.current) ?? document;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab") { setMenuOpen(false); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>(ENABLED_MENU_ITEM_SELECTOR) ?? [])];
      if (items.length === 0) return;
      event.preventDefault();
      const at = items.findIndex((item) => item === doc.activeElement);
      const next = event.key === "Home" || (event.key === "ArrowDown" && at === items.length - 1)
        ? 0
        : event.key === "End" || (event.key === "ArrowUp" && at <= 0)
          ? items.length - 1
          : event.key === "ArrowDown" ? at + 1 : at - 1;
      items[next]?.focus();
    };
    doc.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      doc.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);
  const { dragOver } = attachmentInput;
  // 카탈로그는 덱과 미러가 함께 읽는다 — 미러가 좌표를 칠하려면 이름이 실재하는지
  // 대조해야 하므로 덱 블록보다 앞에 선다.
  const [catalog, setCatalog] = React.useState<AgentChatCatalog | null>(null);
  const [catalogTried, setCatalogTried] = React.useState(false);
  // 미러 층(해석된 좌표 `/이름`·`@이름`)의 동기화 ref.
  const highlightRef = React.useRef<HTMLDivElement | null>(null);
  /**
   * 미러 층이 칠할 구간들 — **해석된 좌표**(`/이름`·`@이름`)를 한 층으로 그린다.
   */
  const highlightSpans = React.useMemo(() => {
    const spans: { start: number; end: number; className: string }[] = [];
    for (const range of readResolvedTokenRanges(draft, catalog)) {
      spans.push({ ...range, className: "agent-chat-composer-resolved-token" });
    }
    return spans.sort((a, b) => a.start - b.start);
  }, [draft, catalog]);

  const syncMirrorHighlight = React.useCallback(() => {
    syncComposerHighlight(inputRef.current, highlightRef.current);
  }, []);
  // 문면·자동 높이가 바뀐 프레임에서 바로 맞춘다(그려진 뒤 맞추면 한 프레임 어긋난 채 보인다).
  React.useLayoutEffect(() => {
    syncMirrorHighlight();
  }, [draft, syncMirrorHighlight, highlightSpans.length]);
  // 프레임 폭은 첨부 트레이·패널 리사이즈로도 바뀐다 — textarea 자신을 관찰하는 것이 유일하게
  // 빠짐없는 기준이다.
  React.useEffect(() => {
    const input = inputRef.current;
    if (highlightSpans.length === 0 || !input || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => syncMirrorHighlight());
    observer.observe(input);
    return () => observer.disconnect();
  }, [syncMirrorHighlight, highlightSpans.length]);
  // HTTP promise에는 컴포넌트 클로저를 붙이지 않는다. 성공 결말은 지금 살아 있는 입력창만 구독한다.
  const observedSentEpochRef = React.useRef(sentEpoch);
  React.useEffect(() => {
    if (observedSentEpochRef.current === sentEpoch) return;
    observedSentEpochRef.current = sentEpoch;
    setClearArmed(false);
    setConsoleNotice(null);
    inputRef.current?.focus();
  }, [sentEpoch]);
  // 팔레트·알림의 이동은 requestObjectiveKeyboardFocus로 온다. 주차된 본문(bodyLive false)은
  // 요청을 소비하지 않아, 가운데에 선 다른 컴포저가 같은 요청을 가져갈 수 있다.
  const keyboardFocusRequestId = context.keyboardFocusRequestId;
  React.useEffect(() => {
    if (!context.active || context.bodyLive === false) return;
    if (!claimComposerKeyboardFocus(context.objectiveId)) return;
    inputRef.current?.focus();
  }, [keyboardFocusRequestId, context.objectiveId, context.active, context.bodyLive]);

  // ── 능력 덱 ────────────────────────────────────────────────────────────────
  // `/`는 세션의 능력(명령·스킬), `@`는 행위자(서브에이전트). 두 글자가 한 덱을 공유한다 —
  // 목록의 출처가 한 요청이고, 동시에 둘이 열릴 일이 없기 때문이다.
  const [deckDismissed, setDeckDismissed] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const [deckIndex, setDeckIndex] = React.useState(0);
  const [caret, setCaret] = React.useState(0);
  /** 지금 들고 있는 사본이 어느 판본의 것인가. `null`은 아직 한 번도 읽지 않았다는 뜻이다. */
  const fetchedEpoch = React.useRef<number | null>(null);

  // 덱은 캐럿이 이 입력에 있을 때만 선다. 포커스를 해제 상태로 대신하면(blur → dismissed)
  // 그 표시가 그대로 눌어붙어, 패널 최대화처럼 잠깐 포커스를 가져가는 조작 뒤에 `/`를 다시
  // 쳐도 덱이 영영 서지 않는다(실측에서 이 경로로 잡혔다).
  const deckToken = React.useMemo(
    () => (deckDismissed || !focused ? null : readDeckToken(draft, caret)),
    [draft, caret, deckDismissed, focused],
  );
  const deckSections = React.useMemo(
    () => (deckToken ? buildDeckSections(catalog, deckToken) : []),
    [catalog, deckToken],
  );
  const deckRows = React.useMemo(() => flattenDeckRows(deckSections), [deckSections]);
  const deckOpen = deckToken !== null;
  const deckPending = deckOpen && catalog === null;
  // 질의가 바뀌면 활성 행을 맨 위로 되돌린다 — 좁혀진 목록에서 옛 인덱스를 붙들면 사용자가
  // 보고 있지 않은 행이 선택돼 있다.
  const deckQuery = deckToken?.query ?? null;
  React.useEffect(() => { setDeckIndex(0); }, [deckQuery, deckToken?.kind]);
  // Esc 해제는 **그때 그 질의**에만 걸린다. 문면이 바뀌면 만료한다 — 만료시키지 않으면 한 번
  // 닫은 뒤 계속 타이핑해도 덱이 서지 않아, 사용자는 기능이 죽었다고 읽는다.
  const rawToken = React.useMemo(() => readDeckToken(draft, caret), [draft, caret]);
  const rawQuery = rawToken === null ? null : `${rawToken.kind}:${rawToken.query}`;
  React.useEffect(() => { setDeckDismissed(false); }, [rawQuery]);

  React.useEffect(() => {
    setCatalog(null);
    setCatalogTried(false);
    fetchedEpoch.current = null;
  }, [activeServer]);

  // 덱이 처음 열릴 때 한 번만 읽는다. 이 요청이 자식을 여는 쪽이므로(결정: 첫 `/`에 세션을 연다)
  // 사용자가 묻지 않았는데 미리 부르지 않는다.
  React.useEffect(() => {
    if (!deckOpen) return;
    // 이미 읽어 둔 사본은 **그 판본에 한해서만** 유효하다. `/reload-skills`가 끝나면 판본이
    // 올라가고, 그때 이 사본은 방금 추가·삭제된 스킬을 모르는 낡은 목록이 된다. 서버가 자기
    // 캐시를 버리는 것만으로는 여기까지 오지 않는다.
    if (catalog !== null && fetchedEpoch.current === catalogEpoch) return;
    const abort = new AbortController();
    const originStore = activeServer ?? getActiveServer();
    // 판본은 **받아 낸 사본에만** 붙인다. 요청 전에 적으면, 그 요청이 빈손으로 돌아왔을 때
    // (404·409는 이 API의 정상 응답이다) 옛 사본이 새 판본의 것으로 둔갑해 다시 물어볼 길이 없다.
    const requestedEpoch = catalogEpoch;
    void readAgentChatCatalog(context.objectiveId, abort.signal, originStore)
      .then((value) => {
        if (!value || abort.signal.aborted || originStore !== getActiveServer()) return;
        setCatalog(value);
        fetchedEpoch.current = requestedEpoch;
      })
      .catch(() => {})
      .finally(() => {
        if (!abort.signal.aborted && originStore === getActiveServer()) setCatalogTried(true);
      });
    return () => abort.abort();
  }, [context.objectiveId, deckOpen, catalog, catalogEpoch, activeServer]);

  const deckId = `agent-chat-deck-${context.objectiveId}`;
  const deckOptionId = React.useCallback((index: number) => `${deckId}-opt-${index}`, [deckId]);

  /**
   * Console이 자식 대신 하나를 수행하고, 사용자에게 되돌려 줄 한 줄을 낸다.
   *
   * `/clear`는 여기 없다 — 그것만은 자식에게 실제로 가야 하기 때문이다(문맥을 비우는 것은
   * 자식만 할 수 있다). Console이 하는 일은 확인을 끼우고 화면 기록에 이음매를 긋는 쪽이며,
   * 그 이음매는 자식이 보내 주는 `conversation_reset`이 그린다.
   */
  const runConsoleCommand = React.useCallback((command: ChatConsoleCommand): string => {
    switch (command.target) {
      case "context":
        // 컨텍스트 창은 대화 옆 레일이 그린다 — 이 세션의 카드를 펼친다(레일이 꺼져 있으면 켠다).
        revealContextCard(context.objectiveId);
        return t("terminal.chat.consoleContextOpened");
      // 메뉴가 열리는 것 자체가 답이다. 알림은 좌표 자리를 빌려 서므로, 여기서 말하면 방금 연
      // 메뉴의 닻인 좌표를 알림이 가려 메뉴가 서지 못한다.
      case "model":
        onOpenCoordinates("models");
        return "";
      case "effort":
        onOpenCoordinates("effort");
        return "";
      // `clear`는 send()가 확인을 거쳐 자식에게 직접 보낸다.
      default:
        return "";
    }
  }, [context.objectiveId, onOpenCoordinates, t]);

  // `override`는 덱이 확정한 문면이다. 상태 갱신은 배치되므로 방금 고른 항목을 `setDraft` 뒤에
  // 그냥 보내면 이 클로저가 **직전** 초안을 읽는다 — 보낼 문면을 인자로 받아야 그 한 틱이 안전하다.
  const send = React.useCallback((override?: string) => {
    const text = (override ?? draft).trim();
    if (disabled || cliBlocked || sending) return;
    // 문면이 비어도 첨부가 있으면 나간다 — 자식은 첨부 지시 줄만 받고, 말풍선은 첨부만 선다.
    // 업로드가 끝나지 않은 첨부는 아직 보낼 것이 아니므로 둘 다 없을 때와 같이 멈춘다.
    if (text.length === 0) {
      if ((attachments.length === 0 && quotes.length === 0) || attachments.some((attachment) => attachment.uploading)) return;
      void draftState.send("");
      return;
    }
    // Console이 소유한 축은 여기서 갈라진다. 판정을 보내기 직전에 두는 이유는 `readConsoleCommand`에
    // 적혀 있다 — 덱으로 고르든 손으로 치든 같은 문면은 같은 곳으로 가야 한다.
    const routed = readConsoleCommand(text, catalog);
    if (routed && routed.target !== "clear") {
      const said = runConsoleCommand(routed);
      setConsoleNotice(said.length > 0 ? said : null);
      setDraft("");
      inputRef.current?.focus();
      return;
    }
    if (routed?.target === "clear" && !clearArmed) {
      // 되돌릴 수 없다 — 자식의 기억과 화면의 기록을 함께 끊는다. 한 번 더 누르면 나간다.
      setClearArmed(true);
      setConsoleNotice(t("terminal.chat.consoleClearArm"));
      return;
    }
    // 초안 저장소가 중복 발사·첨부 준비·성공/실패를 판정한다. 레이아웃 전환으로 이 입력창이
    // 내려가도 요청은 한 번만 끝나고, 돌아온 입력창이 같은 결말을 구독한다.
    void draftState.send(text);
  }, [disabled, cliBlocked, draft, attachments, quotes, sending, catalog, clearArmed, runConsoleCommand, t, draftState, setDraft]);

  /**
   * 덱의 행 하나를 확정한다.
   *
   * 인자를 받지 않는 명령만 즉시 나간다. `argumentHint`가 있으면 `/이름 ` 까지만 넣고 캐럿을
   * 뒤에 두며, 에이전트 지목은 그 자체로 할 일이 아니므로 언제나 초안에 남는다.
   */
  const pickDeckRow = React.useCallback((index: number) => {
    if (!deckToken) return;
    const entry = deckRows[index];
    if (!entry) return;
    const { draft: next, caret: nextCaret } = applyDeckPick(draft, deckToken, entry);
    setDraft(next);
    setDeckDismissed(true);
    // 보내지 않는다 — 완성일 뿐이다. 캐럿은 넣은 토큰 바로 뒤에 앉아 인자를 이어 치게 한다.
    const input = inputRef.current;
    window.requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(nextCaret, nextCaret);
      setCaret(nextCaret);
    });
  }, [deckToken, deckRows, draft]);

  const addFiles = React.useCallback((files: readonly File[]) => {
    draftState.attachments.add(files, (file) => file.name.trim().length > 0 ? file.name : ct("composer.attach.pasted"));
  }, [ct, draftState]);

  // 수신함 — Objective Browser 가 맡긴 스크린샷을 붙여넣기와 같은 길로 이 컴포저에 세운다. 보내지는 않는다.
  React.useEffect(() => {
    const take = () => {
      const entries = drainComposerInbox(context.objectiveId, activeServer ?? undefined);
      if (entries.length === 0) return;
      addFiles(entries.flatMap((entry) => entry.files));
      inputRef.current?.focus();
    };
    take();
    return subscribeComposerInbox(context.objectiveId, take, activeServer ?? undefined);
  }, [context.objectiveId, addFiles, activeServer]);

  // 다른 표면(파일 문서)이 인용을 붙이면 커서가 이 입력창으로 온다 — 다음 할 일은 지시를 쓰는 것이다. 처음 서는 순간의
  // 이미 있던 칩은 초점을 가져가지 않는다.
  const quoteCount = React.useRef(quotes.length);
  React.useEffect(() => {
    if (quotes.length > quoteCount.current) inputRef.current?.focus({ preventScroll: true });
    quoteCount.current = quotes.length;
  }, [quotes.length]);

  const stop = React.useCallback(async () => {
    // ACK를 받은 중지만 focus를 돌려준다. 정상 완료는 작업 면이나 separator에서 사용자가 두고
    // 있던 초점을 빼앗지 않고, 실패는 false라 이 줄에서 멈춘다.
    if (await onStop()) inputRef.current?.focus();
  }, [onStop]);

  const cancelQueued = React.useCallback(async (queueId: string) => {
    // 같은 좌표로 두 번 보내지 않는다. 두 번째 요청은 첫 번째가 이미 거둔 좌표를 찾지 못해
    // `queue_not_found`를 받고, 그 거절은 "이미 시작했다"로 읽혀 **취소에 성공한** 사용자에게
    // 턴을 중지하라고 말한다 — 더블클릭 한 번이면 닿는 자리다.
    if (cancelsInFlight.current.has(queueId)) return;
    cancelsInFlight.current.add(queueId);
    setQueueRejection(null);
    // 칩은 낙관적으로 지우지 않는다. 목록의 권위는 서버이고, 거절은 사실이라 지웠다 되돌리면
    // 사용자가 취소를 두 번 읽는다 — 서버가 보낸 다음 목록이 칩을 내린다.
    try {
      const outcome = await onCancelQueued(queueId);
      if (outcome !== "canceled") setQueueRejection({ kind: outcome });
    } finally {
      // 좌표는 성공하면 서버가 보내는 다음 목록과 함께 사라진다. 실패했을 때만 다시 누를 수 있어야
      // 하므로 여기서 푼다 — 붙들어 두면 연결이 돌아와도 그 칩은 영영 취소되지 않는다.
      cancelsInFlight.current.delete(queueId);
    }
  }, [onCancelQueued]);

  // 발사 조건은 전송 경로와 같아야 한다 — 서버는 문면이나 첨부 중 하나라도 있으면 받으므로 버튼도
  // 같은 규칙으로 켠다. 둘 다 없으면(또는 첨부가 아직 올라가는 중이면) 눌러도 나갈 것이 없다.
  const uploading = attachments.some((attachment) => attachment.uploading);
  const canSend = !disabled && !cliBlocked && (draft.trim().length > 0 || attachments.length > 0 || quotes.length > 0) && !sending && !uploading;
  // 안내는 고정 문구다 — 세션 제목을 넣으면 긴 제목이 두 줄로 접혀 한 줄 상자에서 잘린다.
  // 실제 제목은 캡션이 이미 온전히 보여 준다.
  // 인용이 붙어 있으면 그 사실과 다음 할 일(지시 쓰기)을 빈 칸이 말한다.
  const placeholder = cliBlocked ? cliT("commodore.cli.gate.placeholder") : (composerQuotePlaceholder(quotes.length, ct) ?? t("terminal.chat.composerPlaceholder"));
  const notice = consoleNotice !== null
    ? consoleNotice
    : failed
    ? t("terminal.chat.composerSendFailed")
    : queueRejection !== null
      ? t(queueRejection.kind === "started"
        ? "terminal.chat.queueCancelFailed"
        : "terminal.chat.queueCancelUnreachable")
      : composerAttachmentNoticeText(attachmentNotice, ct);

  const hint = turnRunning
    ? `${t("terminal.chat.composerHintQueue")} · ${t("terminal.chat.composerHintStop")} · ${t("terminal.chat.composerHintNewline")}`
    : `${t("terminal.chat.composerHintEnter")} · ${t("terminal.chat.composerHintNewline")}`;

  // 모바일 독(impl-spec S-27): 좌표(모델·강도 알약)는 상자 안 아래 줄로 내려가고, 표시줄에는 알림과
  // 작업 선반만 남는다(없으면 표시줄 자체가 서지 않는다). 채팅 폭 글리프는 폰에서 뜻이 없어 서지 않는다.
  const mobileSurface = useMobileSurface();
  const attachmentEntry = (
    <span className="agent-chat-composer-plus-root" ref={plusRootRef}>
      {menuOpen ? (
        <ComposerMenu ref={menuRef} id={menuId} className="agent-chat-composer-plus-menu" aria-label={ct("composer.more")}>
          <ComposerMenuItem glyph={<AttachImageIcon />} onClick={() => { setMenuOpen(false); attachmentInput.pick(); }}>{ct("composer.attach.image")}</ComposerMenuItem>
        </ComposerMenu>
      ) : null}
      <ComposerPlusButton
        ref={plusRef}
        aria-label={ct("composer.more")}
        title={ct("composer.more")}
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        disabled={disabled || sending}
        onClick={() => setMenuOpen((open) => !open)}
      />
      {attachmentInput.fileInput}
    </span>
  );
  const ledgeNode = ledge !== undefined ? ledge(notice !== null) : null;
  return (
    <div className="agent-chat-composer" ref={composerRef}>
      {mobileSurface ? (
        notice !== null || ledgeNode !== null ? (
          <div className="agent-chat-composer-meta">
            {notice !== null ? <span className="agent-chat-composer-error" role="alert">{notice}</span> : null}
            {ledgeNode}
          </div>
        ) : null
      ) : (
      <>
      {/* 표시줄 — 상자 밖 한 줄. 좌표(읽기 전용 표식)와 채팅 폭 글리프가 여기 선다; 오류 알림은
          좌표 자리를 잠시 빌린다. */}
      {/* 표시줄은 세 칸이다: 좌표(또는 알림) · 선반 · 폭 글리프. 양 끝은 자기 크기만큼만 쓰고
          가운데가 남는 폭을 전부 가져간다 — 그래서 선반의 제목은 이 줄에서 가장 먼저 줄어드는
          글자이고, 좌표와 글리프의 과녁은 폭이 어떻든 움직이지 않는다. */}
      <div className="agent-chat-composer-meta">
        {notice !== null ? (
          <span className="agent-chat-composer-error" role="alert">{notice}</span>
        ) : coordinate}
        {ledgeNode ?? <span className="agent-chat-composer-gap" aria-hidden="true" />}
        {/* 자동 접기는 머리 pill 이 맡고, 입력창에는 읽기·쓰기 폭만 남긴다. */}
        <span className="agent-chat-composer-glyphs">
          {/* 채팅 폭 글리프 — 읽는 폭과 쓰는 폭을 함께 지는 하나의 문이다. 캡션에 있던 같은 순환을
              이 자리로 내렸다: 폭이 바뀌는 판면 바로 옆이라 결과가 같은 시야에 들어오고, 캡션이
              물러나는 좁은 패널에서도 남는 쪽이 여기다. 이 폭에서 세 단이 전부 같은 폭이면
              문을 지우는 대신 물러나 세운다 — 왜 아무 일도 없는지를 말풍선이 말한다. */}
          <button
            type="button"
            className="agent-chat-composer-width"
            onClick={() => {
              if (widthCollapsed) return;
              setChatReadingWidth(nextChatReadingWidth(readingWidth, widthChoices));
            }}
            aria-disabled={widthCollapsed || undefined}
            aria-label={widthCollapsed
              ? t("terminal.chat.widthSame")
              : t("terminal.chat.widthCycleAria", { current: t(READING_WIDTH_LABEL_KEY[readingWidth]) })}
            title={widthCollapsed
              ? t("terminal.chat.widthSame")
              : t("terminal.chat.widthCycleAria", { current: t(READING_WIDTH_LABEL_KEY[readingWidth]) })}
          >
            <CaptionReadingWidthGlyph preset={readingWidth} />
          </button>
        </span>
      </div>
      </>
      )}
      {cli.status ? <CommodoreCliGate t={cliT} status={cli.status} checking={cli.checking} recheck={cli.recheck} subject="commander" /> : null}
      <div
        className={`agent-chat-composer-frame${dragOver ? " is-drag-over" : ""}${cliBlocked ? " is-cli-blocked" : ""}${highlightSpans.length > 0 ? " is-mirrored" : ""}`}
        onKeyDown={(event) => {
          // 도는 턴을 끊는 키. 프레임 안에서만 듣는다 — 문서 전역에 걸면 한 화면에 열린 다른
          // 채팅 패널의 턴까지 함께 끊는다. 안내(`Esc 중지`)가 서는 구간과 정확히 같은 구간이다.
          //
          // 조합 중의 Esc는 IME가 후보를 물리는 키라 여기서 가로채지 않는다. 문맥 계기의 팝오버가
          // 열려 있으면 그쪽이 capture 단계에서 전파를 끊으므로 이 자리에 닿지 않는다 — 열린
          // 표면을 먼저 닫는 것이 Esc의 통상 위계이고, 그 위계가 저절로 지켜진다.
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          if (!turnRunning || stopping) return;
          event.preventDefault();
          void stop();
        }}
        onDragOver={attachmentInput.onDragOver}
        onDragLeave={attachmentInput.onDragLeave}
        onDrop={attachmentInput.onDrop}
      >
        {/* 예약 목록 — field 위 자기 자리에 선다. 바에 두면 좌표·계기와 폭을 다투다 한 줄로
            잘리고, 그 한 줄은 무엇이 밀려 있는지 말하지 못한다. 서버가 보내는 전량을 그대로 그린다. */}
        {queue.length > 0 ? (
          <div className="agent-chat-composer-queue" role="group" aria-label={t("terminal.chat.queueTitle")}>
            <p className="agent-chat-composer-queue-title">{t("terminal.chat.queueTitle")}</p>
            <ul className="agent-chat-composer-queue-list">
              {queue.map((entry, index) => (
                <li key={entry.id} className="agent-chat-composer-queue-item">
                  <span className="agent-chat-composer-queue-ord" aria-hidden="true">{index + 1}</span>
                  {/* 플러그인이 대신 보낸 말은 원장 줄과 같은 출처로 선다 — 문면이 비어도(목표의 지시) 칩이 빈칸이 되지 않는다. */}
                  {entry.by?.kind === "plugin"
                    ? <span className="agent-chat-composer-queue-text agent-chat-composer-queue-origin">
                        <OriginMark by={entry.by} language={language} className="agent-chat-tally-clause agent-chat-origin-source" />
                        {originExcerpt(entry.text) ? <><span className="agent-chat-tally-sep" aria-hidden="true">·</span><span className="agent-chat-composer-queue-excerpt">{originExcerpt(entry.text)}</span></> : null}
                      </span>
                    : <span className="agent-chat-composer-queue-text">{entry.text.trim().length > 0 || !entry.attachments ? entry.text : t("terminal.chat.queueAttachments", { count: String(entry.attachments) })}</span>}
                  <button
                    type="button"
                    className="agent-chat-composer-queue-cancel"
                    onClick={() => { void cancelQueued(entry.id); }}
                    aria-label={t("terminal.chat.queueCancel", { index: String(index + 1) })}
                    title={t("terminal.chat.queueCancel", { index: String(index + 1) })}
                  >
                    {t("terminal.chat.queueCancelLabel")}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {/* 한 줄 컴포저 — 첨부 트레이는 입력 위 자기 줄, 그 아래 [입력][첨부][계기][중지][전송]이 한 줄에 앉는다.
            입력이 여러 줄로 자라도 동작은 아래 변에 남는다(align-items: flex-end). 키 안내 줄은 전송 버튼의
            title로 옮겼다. */}
        <ComposerField className="agent-chat-composer-field">
          {/* 덱은 상자(field)에 걸린다 — 한 줄 컴포저에서 입력 래퍼는 동작 버튼만큼 좁으므로 상자가 기준이다.
              채팅을 담은 패널(대화 칸)의 overflow:hidden 안에 살므로, 덱이 상자 위·아래에 남은 공간을
              재서 높이를 맞추고 위가 모자라면 아래로 뒤집는다. */}
          {deckOpen ? (
            <ChatComposerDeck
              deckId={deckId}
              token={deckToken}
              sections={deckSections}
              rows={deckRows}
              activeIndex={deckIndex}
              pending={deckPending && !catalogTried}
              language={language}
              optionId={deckOptionId}
              onPick={pickDeckRow}
              onHover={setDeckIndex}
            />
          ) : null}
          <ComposerQuoteTray store={draftState.quotes} t={ct} disabled={disabled || sending} onDone={() => inputRef.current?.focus()} />
          <ComposerAttachmentTray store={draftState.attachments} t={ct} disabled={disabled || sending} />
          <div className="agent-chat-composer-row">
            {mobileSurface ? null : attachmentEntry}
            <span className="agent-chat-composer-input-wrap">
                {highlightSpans.length > 0 ? (
                <div className="agent-chat-composer-highlight" ref={highlightRef} aria-hidden="true">
                  {renderComposerSpans(draft, highlightSpans)}
                </div>
              ) : null}
              <ComposerInput
                ref={inputRef}
                className="agent-chat-composer-input"
                rows={1}
                value={draft}
                disabled={disabled}
                placeholder={placeholder}
                aria-label={t("terminal.chat.composerInputAria")}
                spellCheck={false}
                // 덱은 listbox이고 이 입력이 그 소유자다 — 활성 행을 aria로 잇지 않으면
                // 스크린리더에서 방향키 이동이 아무 말도 하지 않는다(QL 덱과 같은 계약).
                {...(deckOpen ? { "aria-controls": deckId, "aria-expanded": true } : {})}
                {...(deckOpen && deckRows.length > 0 ? { "aria-activedescendant": deckOptionId(deckIndex) } : {})}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setCaret(event.target.selectionStart ?? event.target.value.length);
                  // 친 글자가 곧 다음 지시다 — 앞 지시의 답과 무장은 여기서 함께 만료한다.
                  // 특히 무장이 남아 있으면 다른 문면을 친 Enter가 `/clear`로 나간다.
                  setConsoleNotice(null);
                  setClearArmed(false);
                }}
                onScroll={syncMirrorHighlight}
                onPaste={attachmentInput.onPaste}
                onKeyDown={(event) => {
                  // 덱 키 문법(SDK, 네 컴포저 공통) — 덱이 열려 있는 동안만 이동·확정 키를 가져간다. 매치가 0이면
                  // Enter를 잡지 않는다(쓴 문장이 그대로 나간다). Esc는 덱만 닫고 전파를 끊는다 — 여기서 멈추지 않으면
                  // 한 번의 Esc가 덱을 닫으면서 프레임의 Esc(도는 턴 중지)까지 올라간다.
                  if (deckOpen && composerDeckKeyDown(event, {
                    rows: deckRows,
                    activeIndex: deckIndex,
                    setActive: setDeckIndex,
                    pick: pickDeckRow,
                    dismiss: () => setDeckDismissed(true),
                  })) return;
                  if (consumeComposerSubmitKey(event)) void send();
                }}
                // 캐럿이 움직이면 `@` 토큰의 유효 구간도 움직인다 — 클릭·방향키 이동까지
                // 따라잡으려면 입력 이벤트만으로는 부족하다.
                onKeyUp={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
                onClick={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
              />
            </span>
            {mobileSurface ? null : (
            <span className="agent-chat-composer-actions">
              {turnRunning ? (
                // 중지와 다음 지시는 서로 배타적이지 않다. 현재 턴을 끊는 문과 그 뒤에 실행할 지시를
                // 예약하는 문을 함께 세워, 포인터와 Enter가 서로 다른 일을 하면서도 그 차이를 숨기지 않는다.
                <>
                  <button
                    type="button"
                    className="agent-chat-composer-stop"
                    disabled={stopping}
                    onClick={() => { void stop(); }}
                    aria-label={t("terminal.chat.stopAria")}
                    title={t("terminal.chat.stopTitle")}
                  >
                    <span className="agent-chat-composer-stop-mark" aria-hidden="true" />
                  </button>
                  <ComposerSubmitButton
                    className={`agent-chat-composer-send is-queue${canSend ? " is-armed" : ""}`}
                    disabled={!canSend}
                    onClick={() => { void send(); }}
                    aria-label={cliBlocked ? cliT("commodore.cli.gate.sendBlocked") : t("terminal.chat.composerQueue")}
                    title={cliBlocked ? cliT("commodore.cli.gate.sendBlocked") : hint}
                  />
                </>
              ) : (
                <ComposerSubmitButton
                  className={`agent-chat-composer-send${canSend ? " is-armed" : ""}`}
                  disabled={!canSend}
                  onClick={() => { void send(); }}
                  aria-label={cliBlocked ? cliT("commodore.cli.gate.sendBlocked") : t("terminal.chat.composerSend")}
                  title={cliBlocked ? cliT("commodore.cli.gate.sendBlocked") : hint}
                />
              )}
            </span>
            )}
          </div>
          {mobileSurface ? (
            // 아래 줄: [+ 첨부] [모델·강도 알약] · · · [멈춤] [보내기]. 진행 중에는 멈춤이 서고, 그 사이 친
            // 다음 지시는 보내기(예약)로 나간다 — 두 문은 서로 배타적이지 않다(데스크톱과 같은 계약).
            <div className="agent-chat-composer-tools">
              {attachmentEntry}
              {coordinate}
              <span className="agent-chat-composer-gap" aria-hidden="true" />
              {turnRunning ? (
                <button
                  type="button"
                  className="agent-chat-composer-stop"
                  disabled={stopping}
                  onClick={() => { void stop(); }}
                  aria-label={t("terminal.mobile.stop")}
                >
                  <MobileGlyph name="stop" />
                </button>
              ) : null}
              {!turnRunning || canSend ? (
                <ComposerSubmitButton
                  className={`agent-chat-composer-send${turnRunning ? " is-queue" : ""}${canSend ? " is-armed" : ""}`}
                  // 보내기 원은 늘 반전 활성 모양이다(FD-19). 보낼 것이 없을 때 누르면 보내지 않고 입력칸으로
                  // 초점을 옮긴다 — 손가락이 닿은 자리에서 바로 쓰기 시작하게.
                  aria-disabled={!canSend || undefined}
                  onClick={() => { if (canSend) void send(); else inputRef.current?.focus(); }}
                  // 폰에는 Enter 키 안내가 뜻이 없다 — 명세 이름(「보내기」·「멈춤」)만 싣는다(FD-30 ①).
                  aria-label={cliBlocked ? cliT("commodore.cli.gate.sendBlocked") : t(turnRunning ? "terminal.mobile.queue" : "terminal.mobile.send")}
                >
                  <MobileGlyph name="send" strokeWidth={2.2} />
                </ComposerSubmitButton>
              ) : null}
            </div>
          ) : null}
        </ComposerField>
      </div>
    </div>
  );
}
