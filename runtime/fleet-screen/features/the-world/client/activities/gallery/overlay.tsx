import { useEffect, useRef, useState } from "react";
import type { WorldProp } from "../../props/contract.js";
import { getWorldProp, getWorldPropLevel, getWorldSetProgress } from "../../props/index.js";
import { largestFish } from "../../../shared/world-fish-catalog.js";
import { getWorldT } from "../../i18n/index.js";
import { WorldPanelSelect } from "../../surfaces/world-panel-controls.js";
import { PropArt } from "../../surfaces/world-prop-art.js";
import { setWorldExhibits, useWorldStore } from "../../world-store.js";
import type { WorldActivityOverlayProps } from "../activity-contract.js";
import { useFleetLead } from "../../../../../core/client/src/runtime/fleet.js";
import { readAlbum, readPrint } from "../../surfaces/photo-album.js";
import { CAPACITY, firstPage, wallPages, type GalleryView } from "./layout.js";
import "./gallery.css";

function GalleryArt({ prop, color }: { prop: WorldProp; color: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const target = ref.current;
    if (!target) return;
    const controller = new AbortController();
    void import("../../../../character/props/paint-choices.js")
      .then(({ paintPropThumbnail }) => paintPropThumbnail(prop, color, target, controller.signal))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [prop, color]);
  if (failed) return <PropArt prop={prop} />;
  return <canvas aria-hidden="true" ref={ref} width={112} height={112} />;
}

export function GalleryOverlay({ ctx, onClose }: WorldActivityOverlayProps) {
  const { wardrobe: { owned }, collection } = useWorldStore();
  const [draft, setDraft] = useState<readonly string[]>();
  const [page, setPage] = useState(() => firstPage(owned));
  const [wall, setWall] = useState(false);
  const [photo, setPhoto] = useState(false);
  const [hasPhoto, setHasPhoto] = useState(false);
  const server = useFleetLead();
  const [tank, setTank] = useState(false);
  const fish = largestFish(ctx.storage.records);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const panel = useRef<HTMLElement>(null);
  const send = useRef(ctx.sendEngineCommand);
  send.current = ctx.sendEngineCommand;
  useEffect(() => {
    if (!server) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readAlbum(server, signal).then(async album => {
      if (!album.exhibited) return;
      const jpeg = await readPrint(server, album.exhibited, signal);
      if (!signal.aborted) {
        send.current("photograph", jpeg);
        setHasPhoto(true);
      }
    }).catch(() => undefined);
    return () => controller.abort();
  }, [server]);
  const exhibits = draft ?? collection?.exhibits;
  const en = ctx.locale === "en";
  const lang = en ? "en" : "ko";
  const current = wallPages[page]!;
  const progress = getWorldSetProgress(current.set, owned);

  useEffect(() => {
    const sidebar = panel.current;
    const stage = sidebar?.parentElement;
    if (!sidebar || !stage || !exhibits) return;
    const frame = () => {
      const { clientWidth: width, clientHeight: height } = stage;
      if (!width || !height) return;
      const stacked = sidebar.offsetWidth > width * .65;
      send.current("preview", {
        page, wall, photo, tank, exhibits, aspect: width / height,
        left: (Number.parseFloat(getComputedStyle(stage).getPropertyValue("--world-sidebar-inset")) || 0) / width,
        sidebar: stacked ? 0 : (width - sidebar.offsetLeft) / width,
        bottom: stacked ? (height - sidebar.offsetTop) / height : 0,
      } satisfies GalleryView);
    };
    const observer = new ResizeObserver(frame);
    observer.observe(stage);
    observer.observe(sidebar);
    frame();
    return () => observer.disconnect();
  }, [page, wall, photo, tank, exhibits]);
  useEffect(() => () => send.current("leave"), []);
  useEffect(() => {
    if (!collection) onClose();
  }, [collection, onClose]);
  if (!collection || !exhibits) return null;

  function toggle(id: string) {
    if (saving || !exhibits || !owned.includes(id)) return;
    const selected = exhibits.includes(id);
    if (!selected && exhibits.length === CAPACITY) return;
    setDraft(selected ? exhibits.filter(item => item !== id) : [...exhibits, id]);
    setMessage("");
    setWall(false);
  }

  async function save() {
    if (!draft || saving) return;
    setSaving(true);
    try {
      const result = await setWorldExhibits(draft);
      if (result.applied) {
        setDraft(undefined);
        setMessage(en ? "Display saved" : "진열을 저장했어요");
        ctx.playSfx("chime");
      } else if (result.reason === "not_owned") {
        setMessage(en ? "Check your collection and try again." : "가진 소품을 확인하고 다시 시도해 주세요.");
      } else {
        setMessage(en ? "Couldn’t save. Try again." : "저장하지 못했어요. 다시 시도해 주세요.");
      }
    } catch {
      setMessage(en ? "Couldn’t save. Try again." : "저장하지 못했어요. 다시 시도해 주세요.");
    } finally {
      setSaving(false);
    }
  }

  const art = (prop: WorldProp) => <GalleryArt key={prop.id} prop={prop} color={collection.colors[prop.id] ?? 0} />;
  const full = exhibits.length === CAPACITY;
  const changed = draft && (draft.length !== collection.exhibits.length || draft.some((id, i) => id !== collection.exhibits[i]));
  return (
    <div className="the-world-gallery" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <section ref={panel} aria-label={en ? "Gallery" : "소품 전시관"}>
        <header>
          <h2>{en ? "Gallery" : "소품 전시관"}</h2>
          <button onClick={onClose} aria-label={en ? "Close" : "닫기"}>×</button>
        </header>
        <nav>
          <button aria-pressed={tank} onClick={() => { setPhoto(false); setTank(true); }}>{en ? "Aquarium" : "수조"}</button>
          <button aria-pressed={!wall && !tank && !photo} onClick={() => { setPhoto(false); setTank(false); setWall(false); }}>{en ? "My display" : "내 진열대"} · {exhibits.length}/{CAPACITY}</button>
          <button aria-pressed={wall && !tank && !photo} onClick={() => { setPhoto(false); setTank(false); setWall(true); }}>{en ? "Set wall" : "세트 벽"}</button>
          {hasPhoto && <button aria-pressed={photo} onClick={() => { setTank(false); setPhoto(true); }}>{en ? "Photo" : "사진 벽"}</button>}
        </nav>
        {tank ? (
          <p>{fish
            ? <>{getWorldT(ctx.locale)(`theWorld.fishing.fish.${fish.id}.title`)} · {fish.length} cm</>
            : en ? "The biggest fish you catch swims here." : "낚시로 잡은 가장 큰 물고기가 여기서 헤엄쳐요."}</p>
        ) : photo ? <p>{en ? "Choose another photo from the album in Photo Mode." : "사진 모드의 사진첩에서 다른 사진으로 바꿀 수 있어요."}</p> : <>
        <div className="gallery-scroll">
          {!wall && <div className="gallery-slots">
            {Array.from({ length: CAPACITY }, (_, i) => {
              const prop = getWorldProp(exhibits[i] ?? "");
              return prop && owned.includes(prop.id)
                ? <button key={i} disabled={saving} aria-label={en ? 'Remove ' + prop.name.en : prop.name.ko + ' 내리기'}
                    onClick={() => toggle(prop.id)}>{art(prop)}<small>{i + 1}</small></button>
                : <span key={i}>{i + 1}</span>;
            })}
          </div>}
          <div className="gallery-pager">
            <button aria-label={en ? "Previous page" : "이전 장"} onClick={() => setPage((page + wallPages.length - 1) % wallPages.length)}>‹</button>
            <div aria-live="polite">
              <WorldPanelSelect
                kind="outfit" ariaLabel={en ? "Collection" : "세트 선택"}
                value={current.set.id} disabled={saving}
                options={wallPages.filter(row => row.page === 0).map(({ set }) => ({ value: set.id, label: set.name[lang] }))}
                onChange={id => setPage(wallPages.findIndex(row => row.set.id === id))}
              />
              <div className="gallery-count">{progress.complete ? (en ? "★ Complete" : "★ 세트 완성") : progress.count + " / " + progress.total}
                {current.set.props.length > CAPACITY && '  ·  ' + (current.page + 1) + ' / ' + Math.ceil(current.set.props.length / CAPACITY) + (en ? " pages" : "장")}</div>
            </div>
            <button aria-label={en ? "Next page" : "다음 장"} onClick={() => setPage((page + 1) % wallPages.length)}>›</button>
          </div>
          <div className="gallery-pieces">
            {current.pieces.map((prop, i) => {
              const selected = exhibits.includes(prop.id);
              if (!owned.includes(prop.id)) return <span key={prop.id}>#{current.page * CAPACITY + i + 1}</span>;
              return <button key={prop.id} aria-pressed={selected} disabled={saving || (full && !selected)}
                onClick={() => toggle(prop.id)}>
                {art(prop)}
                <span>{prop.name[lang]}</span>
                <small>{selected ? "✓ " : ""}{en ? "Lv. " : ""}{getWorldPropLevel(prop.id, collection)}{en ? "" : "단계"}</small>
              </button>;
            })}
          </div>
        </div>
        <p role="status">{message || (full
          ? (en ? "Remove a piece to make room." : "진열한 소품을 눌러 자리를 비워 주세요.")
          : (en ? "Choose pieces in display order. Tap again to remove." : "고른 순서로 놓여요. 한 번 더 누르면 내려요."))}</p>
        <footer>
          <button disabled={!changed || saving} onClick={() => { setDraft(undefined); setMessage(""); }}>{en ? "Undo" : "되돌리기"}</button>
          <button disabled={!changed || saving} onClick={save}>{saving ? (en ? "Saving…" : "저장 중…") : (en ? "Save display" : "진열 저장")}</button>
        </footer>
        </>}
      </section>
    </div>
  );
}
