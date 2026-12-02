import type { DesktopBrowserChromeTab } from "@fleet-console/protocol/desktop/browser-chrome";
import { chromeViewLocked, type ChromeUiState } from "../contract.js";
import { agentGlyph, appendTabFavicon, clear, G, glyph, h, hostOf, keyed } from "./dom.js";
import { paintColors, post, shownSpace, spaceName, syncShellMotion, tr, type T } from "./shared.js";

const LEAVE_MS = 160;
/** 접힘 전환이 끝났다고 보는 여유 — 전환 시간 뒤 이만큼 더 기다렸다가 main 에 뷰 폭을 줄여 달라고 한다. */
const SETTLE_MS = 30;

/**
 * 탭 표시줄 문서. 세로 레일(접힘·호버 펼침·고정)과 가로 표시줄(주소줄 위 한 줄)을 이 한 문서가 그린다 — 뷰의 자리와 크기만 main 이 바꾼다.
 * 표시줄은 지금 띄운 스페이스 하나의 탭만 그린다. 어느 스페이스인지는 주소줄의 스페이스 단추가 말한다 — 표시줄에는 스페이스 머리가 없다.
 * 세로 레일의 폭은 CSS 전환으로 이어져 변한다: 펼칠 때는 main 이 뷰를 먼저 넓히고, 접을 때는 전환이 끝난 뒤에 뷰를 줄여 달라고 한다.
 */
export function mountRail(): (state: ChromeUiState) => void {
  const root = h("div", { class: "rail", attrs: { role: "group" } });
  document.body.append(root);
  const pinButton = h("button", { class: "row rail-pin", type: "button", on: { click: () => post("rail", "pin", { pinned: !last?.pinned }) } });
  const pinLabel = h("span", { class: "label" });
  pinButton.append(h("span", { class: "glyph" }, glyph(G.pin)), pinLabel);
  const scroll = h("div", { class: "scroll" });
  const tabsBox = h("div", { class: "tabs", attrs: { role: "tablist" } });
  const newButton = h("button", { class: "row new", type: "button", on: { click: () => post("rail", "new-tab") } });
  // Chrome 의 새 탭 단추처럼 글자 없이 가운데 「+」 하나 — 「새 탭」은 접근성 이름(aria-label·title)으로 남는다.
  newButton.append(h("span", { class: "glyph", text: "+" }));
  scroll.append(tabsBox, newButton);
  // 가로 표시줄이 맨 위 줄일 때 신호등·캡션 버튼 자리를 비우는 여백 — 세로 레일에서는 자리를 차지하지 않는다.
  // 앞 여백은 문서에서 스크롤 영역 뒤에 두고 CSS order 로 맨 앞에 세운다. 창 끌기 영역은 문서 순서로 겹쳐져 뒤의 것이 이기는데,
  // 줄을 넘기면 왼쪽으로 밀려난 탭의 끌기 제외 자리가 스크롤 영역에 잘리지 않고 앞 여백 위에 남아 그 자리를 끌 수 없게 된다.
  const leading = h("span", { class: "pad lead" });
  const trailing = h("span", { class: "pad" });
  root.append(pinButton, h("div", { class: "divider", attrs: { role: "separator" } }), scroll, leading, trailing);

  let last: ChromeUiState | null = null;
  let hovered = false;
  let keyboard = false;
  let leave: ReturnType<typeof setTimeout> | null = null;
  let settle: ReturnType<typeof setTimeout> | null = null;
  const tabCache = new Map<string, HTMLElement>();

  const horizontal = (): boolean => last?.orientation === "horizontal";
  const open = (): boolean => !horizontal() && (last?.pinned === true || hovered || keyboard);
  const syncOpen = (): void => { root.classList.toggle("open", open()); };
  /** 폭 전환이 도는 시간(ms). 동작 줄이기에서는 0 이다 — CSS 가 정한 값을 그대로 읽는다. */
  const widthMotionMs = (): number => {
    const first = getComputedStyle(root).transitionDuration.split(",")[0]?.trim() ?? "";
    const value = Number.parseFloat(first);
    return Number.isFinite(value) ? value * (first.endsWith("ms") ? 1 : 1000) : 0;
  };
  const expand = (): void => {
    if (settle !== null) { clearTimeout(settle); settle = null; }
    syncOpen();
    post("rail", "expand", { expanded: true });
  };
  /** 접는다 — 클래스를 먼저 내려 폭이 줄어드는 것을 보이고, 전환이 끝난 뒤에 main 이 뷰를 줄인다(먼저 줄이면 접히는 모습이 잘린다). */
  const collapse = (): void => {
    syncOpen();
    if (settle !== null) clearTimeout(settle);
    const done = (): void => { settle = null; if (!open()) post("rail", "expand", { expanded: false }); };
    const ms = widthMotionMs();
    if (ms <= 0) done(); else settle = setTimeout(done, ms + SETTLE_MS);
  };

  // 호버는 표시줄 몸이 직접 받는다. 펼치면 main 이 뷰 폭을 키우므로 펼친 영역 안에 머무는 포인터는 떠나지 않은 것이고,
  // 접히는 동안 뷰의 빈 자리(이미 줄어든 몸 바깥)를 지나는 포인터는 다시 펼치지 않는다.
  root.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "touch" || horizontal() || last?.autoExpand === false) return;
    if (leave !== null) { clearTimeout(leave); leave = null; }
    if (!hovered) { hovered = true; expand(); }
  });
  root.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "touch" || !hovered) return;
    if (leave !== null) clearTimeout(leave);
    leave = setTimeout(() => { leave = null; hovered = false; if (!keyboard) collapse(); }, LEAVE_MS);
  });
  root.addEventListener("focusin", (event) => { if (!horizontal() && (event.target as HTMLElement).matches(":focus-visible")) { keyboard = true; expand(); } });
  root.addEventListener("focusout", (event) => {
    const next = (event as FocusEvent).relatedTarget as Node | null;
    if (next && root.contains(next)) return;
    if (!keyboard) return;
    keyboard = false; if (!hovered) collapse();
  });
  // 표시줄 어디서든 우클릭하면 표시줄 메뉴가 뜬다 — 메뉴는 주소줄 문서가 그리므로 자리만 알린다.
  document.addEventListener("contextmenu", (event) => { event.preventDefault(); post("rail", "tabs-menu", { x: event.clientX, y: event.clientY }); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && last?.overlay?.kind === "tabs-menu") post("rail", "overlay", { kind: null }); });
  // 가로 표시줄은 주소줄 뷰 위에 있어 메뉴의 바깥 누름이 여기로 온다 — 다른 곳을 누르면 메뉴를 닫는다.
  document.addEventListener("pointerdown", (event) => { if (event.button !== 2 && last?.overlay?.kind === "tabs-menu") post("rail", "overlay", { kind: null }); });
  // 가로 표시줄은 세로 휠로도 옆으로 넘긴다.
  scroll.addEventListener("wheel", (event) => { if (horizontal() && event.deltaX === 0 && event.deltaY !== 0) { scroll.scrollLeft += event.deltaY; event.preventDefault(); } }, { passive: false });

  /** 가로 표시줄의 탭이 좁아졌는가 — 닫기 단추를 접을지 CSS 가 이 표식으로 정한다. 탭 폭은 닫기 단추와 무관하게 정해지므로 표식이 폭을 되먹이지 않는다. */
  const TIGHT_TAB_PX = 112;
  const fitTabs = (): void => {
    const first = tabsBox.firstElementChild;
    tabsBox.classList.toggle("tight", horizontal() && first !== null && first.getBoundingClientRect().width < TIGHT_TAB_PX);
  };
  new ResizeObserver(fitTabs).observe(tabsBox);
  /**
   * 가로 표시줄의 탭 묶음이 탭들의 최소 폭 합보다 줄지 않게 붙든다. 묶음이 그보다 줄면 탭이 묶음 밖으로 넘쳐 묶음의 폭과 탭의 자리가 어긋난다.
   * 붙들면 넘치는 만큼 줄이 옆으로 넘어가고(휠로 넘긴다), 새 탭 단추와 끝 여백의 끌 자리는 스크롤 영역 밖에 그대로 남는다.
   */
  const holdTabsMinimum = (): void => {
    if (!horizontal()) { tabsBox.style.minWidth = ""; return; }
    const tabs = [...tabsBox.children] as HTMLElement[];
    const box = getComputedStyle(tabsBox);
    const gap = Number.parseFloat(box.columnGap) || 0;
    const edges = (Number.parseFloat(box.paddingInlineStart) || 0) + (Number.parseFloat(box.paddingInlineEnd) || 0);
    const floor = tabs.reduce((sum, tab) => sum + (Number.parseFloat(getComputedStyle(tab).minWidth) || 0), 0) + gap * Math.max(0, tabs.length - 1) + edges;
    tabsBox.style.minWidth = `${Math.ceil(floor)}px`;
  };

  /**
   * 가로 표시줄에서 보는 탭이 스크롤 영역 밖에 걸쳐 있으면 그 탭 전체가 보이는 데까지만 넘긴다. 이미 다 보이면 그대로 둔다 —
   * Chrome 이 보는 탭이 바뀔 때 하는 일(TabContainerImpl::ScrollTabToVisible)과 같다. 새로 연 탭도 보는 탭이 되므로 같은 길로 보인다.
   */
  const revealActive = (animate = true): void => {
    const tab = tabsBox.querySelector<HTMLElement>(".tab.active");
    if (!tab) return;
    const view = scroll.getBoundingClientRect();
    const box = tab.getBoundingClientRect();
    // 마지막 탭은 그 뒤의 끝 패딩(새 탭 단추까지의 틈)까지 보여 탭이 단추에 맞붙지 않게 한다.
    const right = tab === tabsBox.lastElementChild ? box.right + (Number.parseFloat(getComputedStyle(tabsBox).paddingInlineEnd) || 0) : box.right;
    const delta = box.left < view.left - 0.5 ? box.left - view.left : right > view.right + 0.5 ? right - view.right : 0;
    if (delta === 0) return;
    const still = !animate || matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroll.scrollBy({ left: delta, behavior: still ? "auto" : "smooth" });
  };
  // 창 폭이 바뀌어 스크롤 영역이 줄면 보는 탭이 끝에서 잘릴 수 있다 — 크기를 바꾸는 동안이므로 애니메이션 없이 다시 맞춘다.
  new ResizeObserver(() => { if (horizontal()) revealActive(false); }).observe(scroll);

  const makeTab = (): HTMLElement => {
    const icon = h("span", { class: "tab-icon" });
    const title = h("span", { class: "tab-title" });
    const agent = h("span", { class: "tab-agent", attrs: { role: "img" } }, agentGlyph());
    const close = h("button", { class: "tab-close", type: "button", text: "×" });
    const tab = h("div", { class: "tab", role: "tab", tabindex: 0 }, icon, title, agent, close);
    tab.addEventListener("mousedown", (event) => { if (event.button === 1 && !chromeViewLocked(last?.viewOnly)) { event.preventDefault(); post("rail", "close-tab", { id: tab.dataset.id }); } });
    tab.addEventListener("click", () => { if (tab.getAttribute("aria-selected") !== "true") post("rail", "select-tab", { id: tab.dataset.id }); });
    tab.addEventListener("keydown", (event) => { if (event.target === tab && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); tab.click(); } });
    close.addEventListener("click", (event) => { event.stopPropagation(); if (!chromeViewLocked(last?.viewOnly)) post("rail", "close-tab", { id: tab.dataset.id }); });
    return tab;
  };
  const updateTab = (t: T, active: string | null, agentIds: ReadonlySet<string>) => (element: HTMLElement, tab: DesktopBrowserChromeTab): void => {
    const title = tab.title || hostOf(tab.url) || t("newTab");
    const isActive = tab.id === active;
    const agent = agentIds.has(tab.id);
    element.dataset.id = tab.id;
    element.setAttribute("aria-selected", String(isActive));
    element.setAttribute("aria-label", title);
    element.title = agent ? `${title} — ${tab.url} · ${t("space.agentTab")}` : `${title} — ${tab.url}`;
    element.classList.toggle("active", isActive);
    element.classList.toggle("loading", tab.loading);
    (element.querySelector(".tab-title") as HTMLElement).textContent = title;
    const iconBox = element.querySelector(".tab-icon") as HTMLElement;
    const favicon = tab.favicon;
    if (iconBox.dataset.favicon !== (favicon ?? "")) {
      iconBox.dataset.favicon = favicon ?? "";
      clear(iconBox);
      appendTabFavicon(iconBox, favicon);
    }
    element.classList.toggle("is-agent", agent);
    (element.querySelector(".tab-agent") as HTMLElement).hidden = !agent;
    (element.querySelector(".tab-agent") as HTMLElement).setAttribute("aria-label", t("space.agentTab"));
    (element.querySelector(".tab-close") as HTMLElement).setAttribute("aria-label", t("closeTab"));
  };

  const render = (state: ChromeUiState): void => {
    const previous = last;
    last = state;
    paintColors(state.colors);
    syncShellMotion(state.shellClosing);
    document.documentElement.lang = state.lang;
    document.documentElement.dataset.platform = state.platform;
    const t = tr(state);
    const chrome = state.chrome;
    const flat = state.orientation === "horizontal";
    document.documentElement.dataset.orientation = state.orientation;
    root.classList.toggle("horizontal", flat);
    root.classList.toggle("pinned", state.pinned && !flat);
    // 보기 전용에서는 탭을 고르기만 한다. 원격 조작은 새 탭과 닫기를 로컬과 같이 둔다.
    const viewLocked = chromeViewLocked(state.viewOnly);
    root.classList.toggle("viewing", viewLocked);
    // 가로 표시줄의 바탕은 창 끌기 영역이라 누름이 문서에 오지 않는다. 표시줄 메뉴가 떠 있는 동안만 끌기를 내려, 바탕을 눌러도 메뉴가 닫히게 한다.
    root.classList.toggle("menu-open", state.overlay?.kind === "tabs-menu");
    newButton.hidden = viewLocked;
    // 가로 표시줄의 새 탭 단추는 Chrome 처럼 스크롤 영역 밖, 탭 줄 끝에 선다 — 탭이 넘쳐도 밀려나지 않는다. 세로 레일에서는 탭 목록 끝에 그대로 둔다.
    if (flat && newButton.parentElement !== root) root.insertBefore(newButton, trailing);
    else if (!flat && newButton.parentElement !== scroll) scroll.append(newButton);
    tabsBox.setAttribute("aria-orientation", state.orientation);
    leading.style.width = `${flat ? state.leading : 0}px`; trailing.style.width = `${flat ? state.trailing : 0}px`;
    if (flat && (hovered || keyboard)) { hovered = false; keyboard = false; }
    // 조작 중임은 페이지 위 화면(가드)이 보인다 — 표시줄은 물들지 않고 접근성 이름으로만 알린다.
    const shownDriving = shownSpace(state)?.driving === true && shownSpace(state)?.control !== "user";
    root.setAttribute("aria-label", shownDriving ? t("driving") : t("tabs"));
    // 고정을 풀면(메뉴의 「탭 접기」) 포인터가 레일 밖에 있으니 접히는 것을 보인 뒤에 뷰를 줄인다 — main 은 그동안 뷰를 펼친 폭으로 둔다.
    if (previous?.orientation !== state.orientation || previous?.pinned !== state.pinned) { if (previous?.pinned === true && !state.pinned && !flat && !hovered && !keyboard) collapse(); else syncOpen(); }
    if (previous && previous.autoExpand !== state.autoExpand && !state.autoExpand && hovered) { hovered = false; if (!keyboard) collapse(); }
    const pinText = t(state.pinned ? "rail.unpin" : "rail.pin");
    pinButton.title = pinText; pinButton.setAttribute("aria-label", pinText); pinButton.setAttribute("aria-pressed", String(state.pinned));
    pinButton.classList.toggle("set", state.pinned);
    pinLabel.textContent = pinText;
    newButton.title = t("newTab"); newButton.setAttribute("aria-label", t("newTab"));
    const space = shownSpace(state);
    const name = spaceName(t, space);
    const tabs = chrome ? chrome.tabs.filter((tab) => tab.spaceId === state.spaceId) : [];
    if (!chrome) { tabsBox.hidden = true; return; }
    const ready = chrome.available;
    newButton.disabled = !ready || state.busy;
    tabsBox.hidden = tabs.length === 0;
    tabsBox.setAttribute("aria-label", `${name} — ${t("tabs")}`);
    keyed(tabsBox, tabs, (tab) => tab.id, makeTab, updateTab(t, chrome.activeTabId, new Set(space?.agentTabIds ?? [])), tabCache);
    holdTabsMinimum();
    fitTabs();
    if (flat && (previous?.chrome?.activeTabId !== chrome.activeTabId || previous?.orientation !== state.orientation || previous?.spaceId !== state.spaceId)) revealActive();
  };

  return render;
}
