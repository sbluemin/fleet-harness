import { useEffect, useRef, useState, type PointerEvent } from "react";
import { TASKFORCE_ROUTES, type TaskforceLedgerEntry, type TaskforceState } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { CompanionActorSpec, CompanionAnchorPoint, CompanionHostTransport, CompanionOverlayHostCallbacks, CompanionWorkArea } from "../shared/companion-types.js";
import type { CompanionRoom } from "./companion-rooms.js";
import { getCompanionT } from "./i18n.js";
import "./companion-roundtables.css";

const WIDTH = 104;
const HEIGHT = 68;
const MARGIN = 8;
const STORAGE_KEY = "fleet.companion.roundtables.v1";
type Placement = { x: number; y: number };
type Positions = Record<string, Placement>;
const roomKey = (connectionId: string, taskforceId: string) => connectionId + "::" + taskforceId;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const extent = (area: CompanionWorkArea) => ({
  x: Math.max(1, area.width - WIDTH - MARGIN * 2),
  y: Math.max(1, area.height - HEIGHT - MARGIN * 2),
});

function restore(storage: CompanionOverlayHostCallbacks["roomStorage"]): Positions {
  try {
    const saved = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "{}") as Positions;
    return Object.fromEntries(Object.entries(saved).filter(([, p]) => Number.isFinite(p?.x) && Number.isFinite(p?.y)));
  } catch { return {}; }
}

function freePosition(area: CompanionWorkArea, positions: Positions): Placement {
  const size = extent(area);
  const occupied = Object.values(positions);
  for (let y = Math.max(0, size.y - 80); y >= 0; y -= HEIGHT + 12) {
    for (let x = 20; x <= size.x; x += WIDTH + 12) {
      if (occupied.every((p) => Math.abs(p.x * size.x - x) >= WIDTH || Math.abs(p.y * size.y - y) >= HEIGHT)) {
        return { x: x / size.x, y: y / size.y };
      }
    }
  }
  return { x: 0.5, y: 0.5 };
}

function tableAnchor(size: ReturnType<typeof extent>, position: Placement): CompanionAnchorPoint {
  return {
    x: MARGIN + clamp(position.x) * size.x + WIDTH / 2,
    y: MARGIN + clamp(position.y) * size.y + HEIGHT / 2,
  };
}

export function resolveCompanionRoomAnchor(
  area: CompanionWorkArea,
  storage: CompanionOverlayHostCallbacks["roomStorage"],
  room: { readonly connectionId: string; readonly taskforceId: string },
): CompanionAnchorPoint {
  // Direct entry can precede the room list. Borrow a free spot without saving a table.
  const positions = restore(storage);
  return tableAnchor(extent(area), positions[roomKey(room.connectionId, room.taskforceId)] ?? freePosition(area, positions));
}

export function useRoundtables(area: CompanionWorkArea, callbacks: CompanionOverlayHostCallbacks | undefined, transport: CompanionHostTransport) {
  const [rooms, setRooms] = useState<readonly CompanionRoom[]>([]);
  const [actors, setActors] = useState<readonly CompanionActorSpec[]>([]);
  const [positions, setPositions] = useState(() => restore(callbacks?.roomStorage));
  function place(key: string, position?: Placement, persist = true) {
    const next = { ...positions };
    if (position) next[key] = position;
    else delete next[key];
    setPositions(next);
    if (persist) {
      try { callbacks?.roomStorage?.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* session only */ }
    }
  }
  return {
    setRooms, setActors, rooms,
    menu(target: { connectionId: string; commodoreId: string }, locale: string) {
      const joined = rooms.filter((room) => room.connectionId === target.connectionId && room.members.includes(target.commodoreId));
      if (!joined.length) return null;
      return <div role="group" className="companion-table-menu">
        <div className="companion-overlay-menu-header">{getCompanionT(locale)("companion.rooms")}</div>
        {joined.map((room) => {
          const key = roomKey(room.connectionId, room.id);
          return <button key={key} type="button" role="menuitemcheckbox" aria-checked={!!positions[key]}
            className="companion-overlay-menu-item" onClick={() => place(key, positions[key] ? undefined : freePosition(area, positions))}>
            <span>{room.name}</span><span className="companion-overlay-menu-check">{positions[key] ? "✓" : ""}</span>
          </button>;
        })}
      </div>;
    },
    render(locale: string, hover: (active: boolean) => void) {
      return rooms.map((room) => {
        const key = roomKey(room.connectionId, room.id);
        const position = positions[key];
        if (!position) return null;
        return <Roundtable key={key} room={room} transport={transport} area={area} position={position} locale={locale}
          actors={actors.filter((actor) => actor.connectionId === room.connectionId)} hover={hover}
          move={(next, save) => place(key, next, save)} open={callbacks?.onSelectRoom} />;
      });
    },
  };
}

// A system entry can be the newest ledger row. Look behind it only for tables
// actually on the desktop. Older Consoles also omit pause state from the list.
function useRoomPreview(room: CompanionRoom, transport: CompanionHostTransport) {
  const [recent, setRecent] = useState<{ paused: boolean; speech?: TaskforceLedgerEntry | undefined }>();
  const needsSpeech = room.preview?.speaker.kind === "system" || !room.preview?.text.trim();
  const missingPause = room.chainPaused === undefined;
  useEffect(() => {
    if (!missingPause && !needsSpeech) return;
    const controller = new AbortController();
    async function read() {
      const response = await transport.request(room.connectionId, TASKFORCE_ROUTES.read, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ taskforceId: room.id, limit: needsSpeech ? 32 : 1 }),
      });
      if (!response.ok) return;
      const { taskforce, entries } = await response.json() as { taskforce: TaskforceState; entries: TaskforceLedgerEntry[] };
      if (controller.signal.aborted || taskforce.id !== room.id) return;
      const speech = entries.findLast((entry) => entry.speaker.kind !== "system" && (entry.text.trim() || entry.images?.length));
      setRecent({ paused: taskforce.chain.paused, speech });
    }
    void read().catch(() => {});
    return () => controller.abort();
  }, [room.connectionId, room.id, transport, missingPause, needsSpeech, needsSpeech ? room.preview?.seq : null]);
  return {
    paused: room.chainPaused ?? recent?.paused ?? false,
    speech: needsSpeech ? recent?.speech : room.preview,
  };
}

function Roundtable({ room, transport, position, actors, area, locale, hover, move, open }: {
  transport: CompanionHostTransport;
  room: CompanionRoom;
  position: Placement;
  actors: readonly CompanionActorSpec[];
  area: CompanionWorkArea;
  locale: string;
  hover: (active: boolean) => void;
  move: (next: Placement, save: boolean) => void;
  open: CompanionOverlayHostCallbacks["onSelectRoom"];
}) {
  const size = extent(area);
  const anchor = tableAnchor(size, position);
  const x = anchor.x - WIDTH / 2;
  const y = anchor.y - HEIGHT / 2;
  const t = getCompanionT(locale);
  const drag = useRef<{ id: number; x: number; y: number; start: Placement } | null>(null);
  // Removing a hovered room unmounts its button without a pointerleave.
  const inside = useRef(false);
  useEffect(() => () => {
    if (inside.current) hover(false);
  }, [hover]);
  const [moving, setMoving] = useState(false);
  const lastPulse = useRef(room.pulse);
  const [pulses, setPulses] = useState<number[]>([]);
  useEffect(() => {
    const seq = room.pulse;
    if (seq === undefined || seq === lastPulse.current) return;
    lastPulse.current = seq;
    setPulses((active) => [...active, seq]);
  }, [room.pulse]);
  const { paused, speech } = useRoomPreview(room, transport);
  const speaker = speech?.speaker;
  const author = speaker?.kind === "commodore"
    ? actors.find((actor) => actor.commodoreId === speaker.commodoreId)?.name ?? t("companion.roomMember")
    : t("companion.roomYou");
  const preview = speaker && speaker.kind !== "system"
    ? author + " · " + (speech?.text.trim() || t("companion.roomPhoto")) : room.name;
  const previewWidth = Math.min(300, area.width - 16);
  const inset = previewWidth / 2 + MARGIN;
  const moved = useRef(false);
  const track = (event: PointerEvent<HTMLButtonElement>, finish: boolean) => {
    const gesture = drag.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const dx = (event.clientX - gesture.x) * WIDTH / rect.width;
    const dy = (event.clientY - gesture.y) * HEIGHT / rect.height;
    if (Math.hypot(dx, dy) >= 4) moved.current = true;
    if (moved.current) {
      move({ x: clamp(gesture.start.x + dx / size.x), y: clamp(gesture.start.y + dy / size.y) }, finish);
    }
    if (finish) drag.current = null;
    setMoving(!finish && moved.current);
  };
  return (
    <button type="button" aria-label={room.name} data-companion-room={room.id}
      className="companion-table" style={{ left: x, top: y, width: WIDTH, height: HEIGHT }}
      data-moving={moving}
      onPointerEnter={() => { inside.current = true; hover(true); }}
      onPointerLeave={() => {
        if (drag.current) return;
        inside.current = false;
        hover(false);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        moved.current = false;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start: position };
      }}
      onPointerMove={(event) => {
        // Closing the native chat resets passthrough even with the cursor still above this table.
        hover(true);
        track(event, false);
      }}
      onPointerUp={(event) => track(event, true)}
      onPointerCancel={() => {
        if (drag.current) move(drag.current.start, false);
        drag.current = null;
        setMoving(false);
      }}
      // On macOS the capture loss can carry the release point before pointerup.
      onLostPointerCapture={(event) => track(event, true)}
      onClick={(event) => {
        if (event.detail && moved.current) return;
        open?.({ taskforceId: room.id, connectionId: room.connectionId, displayLabel: room.name, anchor });
      }}>
      <span className="companion-table-top">
        {pulses.map((seq) => (
          <svg key={seq} viewBox="0 0 96 48" aria-hidden="true"
            onAnimationEnd={() => setPulses((active) => active.filter((value) => value !== seq))}>
            <ellipse cx="48" cy="24" rx="46" ry="22" pathLength="100" />
          </svg>
        ))}
      </span>
      <span className="companion-table-label">
        {paused ? <strong aria-label={t("companion.roomPaused")}>Ⅱ</strong> : room.judging.length > 0 && <i aria-label={t("companion.roomJudging")} />}
        {room.name}
      </span>
      <span className="companion-table-preview" data-below={y + HEIGHT + 40 < area.height} style={{
        maxWidth: previewWidth,
        left: Math.min(area.width - inset, Math.max(inset, anchor.x)) - x,
      }}>{preview}</span>
    </button>
  );
}
