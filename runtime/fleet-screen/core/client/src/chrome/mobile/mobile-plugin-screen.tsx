import { subscribeViewedTheater, useViewedCommodoreId, useViewedTheaterId } from "../../integration/viewed-theater.js";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";

import { isKnownTheater } from "../../../../../features/commodore/client/theater-owner.js";
import { useHostCapabilities } from "../../integration/use-host-capabilities.js";
import { serverOfCommodore } from "../../../../../features/commodore/client/commodore-list.js";
import { getFleetLead } from "../../runtime/fleet.js";
import { MachineScope } from "../../runtime/machine-scope.js";
import { machineOfGoal } from "./mobile-fleet.js";
import { primaryPaneOf, useRailEntries } from "../pane/pane-registry.js";
import { RailSurface } from "../pane/rail-surface.js";
import { closeRailPanel, useRailActivePanelId } from "../rail/rail-store.js";
import { getPaneParams, usePaneParams } from "../pane/pane-store.js";
import { getMobileDestination, setMobileDestination, useMobileDestination } from "./mobile-store.js";
import { MobileBarContext, useMobilePluginBar } from "./mobile-bar-context.js";
import "../../styles/rail.css";

/** 사령관이나 목표를 다루는 화면을 그 사령관의 머신으로 감싼다. */
function MobileEntryScope({ entryId, children }: { readonly entryId: string; readonly children: ReactNode }) {
  const destination = useMobileDestination();
  const params = destination.kind === "plugin" && destination.entryId === entryId ? destination.params : undefined;
  const viewedCommodoreId = useViewedCommodoreId();
  const commodoreId = params?.commodoreId ?? viewedCommodoreId;
  const read = () => (params?.objectiveId ? machineOfGoal(params.objectiveId) : null)
    ?? (commodoreId ? serverOfCommodore(commodoreId) : null)
    ?? getFleetLead();
  return <MachineScope machine={useSyncExternalStore(subscribeViewedTheater, read, read)}>{children}</MachineScope>;
}

/**
 * 엔트리가 홈 바로가기로 올린 화면. 본문은 엔트리의 primary 페인 그대로이고, 상단 막대는 호스트가 그린다. 페인은 `ctx.mobileBar`로 제목·깊이·⋮ 항목만 선언한다.
 * 컨테이너의 `data-host-surface="mobile-screen"`은 플러그인 CSS가 「시트」와 「전체 화면」을 가르는 공개 신호다.
 */
export function MobilePluginScreen(props: MobilePluginScreenProps) {
  // 사령관 대화는 셸의 대화 자리가 이미 그 머신으로 감쌌다.
  if (props.entryId === "commodore") return <PluginScreen {...props} />;
  return <MobileEntryScope entryId={props.entryId}><PluginScreen {...props} /></MobileEntryScope>;
}

interface MobilePluginScreenProps {
  readonly entryId: string;
  readonly language: "ko" | "en";
  /** False when kept alive in an off-screen primary tab slot. */
  readonly active?: boolean;
  /** True when mounted inside the primary tab pager so mounting does not hijack mobile destination before activation. */
  readonly passive?: boolean;
}

function PluginScreen({ entryId, language, active = true, passive = false }: MobilePluginScreenProps) {
  const capabilities = useHostCapabilities();
  const bindings = useRailEntries();
  const binding = bindings.find((item) => item.entry.id === entryId);
  const theaterId = useViewedTheaterId();
  const commodoreId = useViewedCommodoreId();
  // 사령관 페인의 정체는 UUID다. 첫 폴더 추가로 Theater 문맥이 달라져도 설정의 깊이를 재마운트로 잃지 않는다.
  const paneTheaterId = entryId === "commodore" ? null : theaterId;
  const activeRail = useRailActivePanelId();
  const title = binding ? resolveLocalizedText(binding.entry.mobile?.destination?.label ?? binding.entry.title, language) : "";
  const bar = useMobilePluginBar({ title });

  // 주소의 Theater가 아직 상태에 없으면(첫 로드에서 Theater 목록이 오기 전) 아래 열기를 미룬다. 그때 열면 착지가 Theater를
  // 찾지 못해(not_found) 아무것도 열지 않고 효과도 다시 돌지 않아, 새로고침·딥링크가 실어 온 params가 버려진다.
  // 한 번 서면 그대로 둔다 — 재연결로 목록이 잠시 비어도 화면을 닫았다 다시 열지 않는다.
  const addressTheaterKnown = useSyncExternalStore(subscribeViewedTheater, () => {
    const current = getMobileDestination();
    const params = current.kind === "plugin" && current.entryId === entryId ? current.params : undefined;
    const addressed = params?.theaterId;
    // 공유 폴더도 있는 폴더다 — 주인 하나를 고르지 않고, 어느 사령관이든 가지고 있으면 연다.
    return addressed === undefined || isKnownTheater(addressed);
  });
  const [theaterReady, setTheaterReady] = useState(addressTheaterKnown);
  if (addressTheaterKnown && !theaterReady) setTheaterReady(true);

  // 페인이 서려면 레일 스토어가 이 엔트리를 열어 둔 상태여야 한다. 화면을 떠나면 닫는다.
  // 주소에 primary 페인의 params가 남아 있으면(새로고침·딥링크) 그 params로 연다.
  // 레이아웃 효과다: 같은 커밋에 마운트하는 페인 본문의 효과보다 먼저 돌아야 한다. 본문이 마운트에서 params를 고쳐 적으면
  // (`panes.replaceParams` — 목표 화면이 착지한 목표를 적는 자리) 뒤늦은 이 열기가 그것을 주소의 문맥(theaterId)만으로 통째로 덮는다.
  const openedRailRef = useRef(false);
  useLayoutEffect(() => {
    if (!binding || (binding.panes.length === 0) || !theaterReady) return;
    if (passive && !active) return;
    const current = getMobileDestination();
    const params = current.kind === "plugin" && current.entryId === entryId ? current.params : undefined;
    openedRailRef.current = true;
    if (params) capabilities.rail.open(entryId, params);
    else capabilities.rail.open(entryId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryId, binding === undefined, theaterReady, passive, active]);

  useEffect(() => () => {
    if (openedRailRef.current) {
      openedRailRef.current = false;
      closeRailPanel(entryId);
    }
  }, [entryId]);

  // primary 페인이 `panes.replaceParams`로 대상을 바꾸면 그 params를 목적지 주소에 옮겨 적는다(SDK: 「주소도 함께 바뀐다」).
  // 호스트가 열 때 붙이는 일회성 `requestId`는 주소가 아니다. 페인의 주소가 아직 없으면(여는 중) 쓰지 않는다 — 복원할 params를 지우지 않게.
  const primaryId = primaryPaneOf(binding ?? null)?.id;
  const primaryParams = usePaneParams(primaryId);
  useEffect(() => {
    if (!active) return;
    const current = getMobileDestination();
    if (activeRail !== entryId || current.kind !== "plugin" || current.entryId !== entryId) return;
    // 앞의 열기 효과가 복원한 params를 읽는다 — 이전 Theater의 같은 primary를 렌더가 포착했을 수 있다.
    const params = primaryId === undefined ? undefined : getPaneParams(primaryId);
    if (params === undefined) return;
    const paneParams = Object.fromEntries(Object.entries(params).filter(([key]) => key !== "requestId"));
    // 페인의 주소 교체는 전체 params를 바꾸므로, Theater를 생략한 교체에서도 목적지의 문맥은 지킨다.
    // 사령관 화면은 문맥을 commodoreId로 바꾸며 Theater를 일부러 빼므로, 옛 theaterId를 다시 붙이지 않는다.
    const dropsTheater = typeof paneParams.commodoreId === "string" && paneParams.theaterId === undefined;
    const kept = {
      ...(current.params?.theaterId && !dropsTheater ? { theaterId: current.params.theaterId } : {}),
      ...paneParams,
    };
    setMobileDestination(Object.keys(kept).length > 0 ? { kind: "plugin", entryId, params: kept } : { kind: "plugin", entryId });
  }, [active, activeRail, entryId, primaryId, primaryParams]);

  // 보이는 페인의 본문이 막대 뒤로 흐르는가(data-mobile-chrome="flow") — 화면 루트의 속성으로 옮겨 CSS 가 읽는다. 루트에서
  // `:has()` 로 고르면 문서 어디의 자식 변화(입력창 한 글자)에도 스타일을 넓게 다시 계산한다. 본문 교체·페인 숨김을 따라 다시 잰다.
  const screenRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const screen = screenRef.current;
    if (!screen) return;
    const read = () => screen.toggleAttribute("data-chrome-flow", screen.querySelector('.rail-pane [data-mobile-chrome="flow"]') !== null);
    read();
    const observer = new MutationObserver(read);
    observer.observe(screen, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "data-mobile-chrome"] });
    return () => observer.disconnect();
  });

  if (!binding || binding.panes.length === 0) return null;
  return (
    <section ref={screenRef} className="mobile-plugin-screen" data-host-surface="mobile-screen" aria-label={title}>
      <FeatureErrorBoundary>
        <MobileBarContext.Provider value={bar}>
          {activeRail === entryId || passive ? (
            <RailSurface key={entryId} binding={binding} theaterId={paneTheaterId} commodoreId={commodoreId} language={language} />
          ) : null}
        </MobileBarContext.Provider>
      </FeatureErrorBoundary>
    </section>
  );
}
