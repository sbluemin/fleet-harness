import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";

import { useT } from "../../../../core/client/src/i18n/index.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { CommodoreAvatar } from "../../../commodore/client/commodore-avatar.js";
import { CommodoreComposer } from "../../../commodore/client/commodore-inbox-section.js";
import { getT as getCommodoreT } from "../../../commodore/client/i18n/index.js";
import { useAvatarToneOf } from "../avatar-accent.js";
import type { CommandBoardCommodore } from "./command-board-data.js";
import "./command-board-composer.css";

/** 보드 카드 드래그 시 하단 상시 입력창으로 `@목표` 참조를 넘기기 위한 전용 MIME 타입. */
export const BOARD_CARD_DRAG_MIME = "application/x-fleet-board-card";

/** 보드 상시 입력창의 사령관별 초안 분리 키 — 사령관 대화 초안·전역 브리지와 분리한다. */
export function boardComposerDraftKey(commodoreId: string): string {
  return `board:${commodoreId}`;
}

export interface CommandBoardComposerSendInput {
  readonly text: string;
  readonly attachmentIds: readonly string[];
  readonly references: readonly (string | { readonly kind: "commodore"; readonly id: string })[];
}

export interface CommandBoardComposerProps {
  readonly commodores: readonly CommandBoardCommodore[];
  readonly selectedCommodoreId: string;
  readonly onSelectCommodore: (commodoreId: string) => void;
  readonly language: "en" | "ko";
  readonly dragCardId: string | null;
  readonly onDropCard: (cardId: string) => void;
  readonly onSend: (commodoreId: string, input: CommandBoardComposerSendInput) => Promise<void>;
  readonly viewDock: ReactNode;
}

function isBoardCardDrag(event: DragEvent<HTMLElement>, dragCardId: string | null): boolean {
  if (dragCardId !== null) return true;
  return Array.from(event.dataTransfer.types).includes(BOARD_CARD_DRAG_MIME);
}

/**
 * 보드 하단 상시 입력창 래퍼 — 기존 `CommodoreComposer`를 그대로 재사용하면서
 * 무팝오버 가로 스크롤 사령관 칩 레일, 보드 카드 드래그-투-`@목표` 드롭 영역,
 * 그리고 하단 보기 전환 알약(`viewDock`)과의 비겹침 배치를 소유한다.
 */
export function CommandBoardComposer({
  commodores,
  selectedCommodoreId,
  onSelectCommodore,
  language,
  dragCardId,
  onDropCard,
  onSend,
  viewDock,
}: CommandBoardComposerProps) {
  const t = useT();
  const toneOf = useAvatarToneOf();
  const commodoreT = useMemo(() => getCommodoreT(language), [language]);

  const activeCommodore = useMemo(
    () => commodores.find((comm) => comm.id === selectedCommodoreId) ?? commodores[0] ?? null,
    [commodores, selectedCommodoreId],
  );

  const [dragOver, setDragOver] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [scrollEdge, setScrollEdge] = useState<{ readonly left: boolean; readonly right: boolean }>({ left: false, right: false });

  const railRef = useRef<HTMLDivElement | null>(null);
  const chipRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  useEffect(() => {
    if (dragCardId === null) setDragOver(false);
  }, [dragCardId]);

  useEffect(() => {
    setFailure(null);
  }, [activeCommodore?.id]);

  const updateScrollEdges = useCallback(() => {
    const node = railRef.current;
    if (!node) return;
    const left = node.scrollLeft > 2;
    const right = node.scrollLeft + node.clientWidth < node.scrollWidth - 2;
    setScrollEdge((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    const node = railRef.current;
    if (!node) return;
    updateScrollEdges();
    const onScroll = () => updateScrollEdges();
    node.addEventListener("scroll", onScroll, { passive: true });
    if (typeof ResizeObserver === "undefined") {
      return () => node.removeEventListener("scroll", onScroll);
    }
    const observer = new ResizeObserver(updateScrollEdges);
    observer.observe(node);
    return () => {
      node.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [commodores.length, updateScrollEdges]);

  useEffect(() => {
    if (!activeCommodore) return;
    const chip = chipRefs.current.get(activeCommodore.id);
    if (chip && typeof chip.scrollIntoView === "function") {
      chip.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    }
    const raf = requestAnimationFrame(updateScrollEdges);
    return () => cancelAnimationFrame(raf);
  }, [activeCommodore, updateScrollEdges]);

  const scrollRailBy = useCallback((direction: -1 | 1) => {
    const node = railRef.current;
    if (!node) return;
    const delta = Math.max(140, Math.round(node.clientWidth * 0.65)) * direction;
    if (typeof node.scrollBy === "function") {
      node.scrollBy({ left: delta, behavior: "smooth" });
    } else {
      node.scrollLeft += delta;
    }
  }, []);

  const handleFail = useCallback((error: unknown) => {
    const code = error instanceof Error && error.message ? error.message : "failed";
    setFailure(t("commandBoard.error.sendFailed", { code }));
  }, [t]);

  const handleDragOverCapture = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!isBoardCardDrag(event, dragCardId)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    if (!dragOver) setDragOver(true);
  }, [dragCardId, dragOver]);

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  }, []);

  const handleDropCapture = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!isBoardCardDrag(event, dragCardId)) return;
    event.preventDefault();
    event.stopPropagation();
    const droppedId = dragCardId ?? event.dataTransfer.getData(BOARD_CARD_DRAG_MIME);
    setDragOver(false);
    if (droppedId) onDropCard(droppedId);
  }, [dragCardId, onDropCard]);

  if (!activeCommodore) return null;

  return (
    <footer
      className={[
        "command-board-footer",
        dragCardId !== null ? "is-card-dragging" : "",
        dragOver ? "is-drop-active" : "",
      ].filter(Boolean).join(" ")}
      data-command-board-composer="1"
      onDragOverCapture={handleDragOverCapture}
      onDragLeave={handleDragLeave}
      onDropCapture={handleDropCapture}
    >
      <div className="command-board-footer-bar">
        <div
          className={[
            "command-board-composer-rail-wrap",
            scrollEdge.left ? "has-scroll-left" : "",
            scrollEdge.right ? "has-scroll-right" : "",
          ].filter(Boolean).join(" ")}
        >
          {scrollEdge.left ? (
            <button
              type="button"
              className="command-board-composer-scroll-btn is-left"
              aria-label={t("commandBoard.composer.scrollLeft")}
              onClick={() => scrollRailBy(-1)}
            >
              <ChevronGlyph direction="left" />
            </button>
          ) : null}

          <div
            ref={railRef}
            className="command-board-composer-rail"
            role="group"
            aria-label={t("commandBoard.composer.targetCommodoreAria")}
          >
            {commodores.map((comm) => {
              const selected = comm.id === activeCommodore.id;
              const tone = toneOf(commodoreAvatarKey(comm.id));
              return (
                <button
                  key={comm.id}
                  ref={(node) => {
                    if (node) chipRefs.current.set(comm.id, node);
                    else chipRefs.current.delete(comm.id);
                  }}
                  type="button"
                  className={`command-board-composer-chip${selected ? " is-active" : ""}`}
                  aria-pressed={selected}
                  data-command-board-composer-commodore={comm.id}
                  style={{ "--cb-tone-ink": `var(--id-${tone})` } as CSSProperties}
                  onClick={() => onSelectCommodore(comm.id)}
                >
                  <CommodoreAvatar
                    commodoreId={comm.id}
                    state={comm.running ? "running" : "idle"}
                    size={15}
                    label=""
                    decorative
                  />
                  <span className="command-board-composer-chip-name">{comm.name}</span>
                </button>
              );
            })}
          </div>

          {scrollEdge.right ? (
            <button
              type="button"
              className="command-board-composer-scroll-btn is-right"
              aria-label={t("commandBoard.composer.scrollRight")}
              onClick={() => scrollRailBy(1)}
            >
              <ChevronGlyph direction="right" />
            </button>
          ) : null}
        </div>

        {dragCardId !== null ? (
          <span className="command-board-composer-drop-hint" role="status">
            {t("commandBoard.composer.dropHint")}
          </span>
        ) : null}

        <div className="command-board-footer-dock">
          {viewDock}
        </div>
      </div>

      {failure ? (
        <p className="command-board-composer-error" role="alert">{failure}</p>
      ) : null}

      <div className="command-board-composer-capsule-host">
        <CommodoreComposer
          t={commodoreT}
          theaterId={activeCommodore.id}
          draftKey={boardComposerDraftKey(activeCommodore.id)}
          active
          running={activeCommodore.running}
          placeholder={t("commandBoard.composer.placeholder", { name: activeCommodore.name })}
          ariaLabel={t("commandBoard.composer.aria", { name: activeCommodore.name })}
          sender={(input) => onSend(activeCommodore.id, input)}
          onFail={handleFail}
          onClear={() => setFailure(null)}
        />
      </div>
    </footer>
  );
}
