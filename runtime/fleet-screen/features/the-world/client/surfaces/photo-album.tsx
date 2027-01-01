import { useEffect, useRef, useState } from "react";
import {
  WORLD_ALBUM_LIMIT, WORLD_ALBUM_PATH, WORLD_PHOTO_MISSIONS,
  type WorldAlbum, type WorldAlbumAction, type WorldPhotoMission,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { useFleetLead } from "../../../../core/client/src/runtime/fleet.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { WorldIcon } from "./world-icons.js";
import "./photo-album.css";

const tasks = {
  harbor: ["해군기지 시계와 정문", "The clock and entrance of the naval base"],
  campfire: ["모닥불 옆 벤치", "A bench beside the campfire"],
  maple: ["단풍나무와 천문대를 한 장에", "A maple tree and the observatory"],
};
type Save = Extract<WorldAlbumAction, { kind: "save" }>;

async function printCopy(data: string) {
  const image = new Image();
  image.src = data;
  await image.decode();
  const canvas = document.createElement("canvas");
  const factor = Math.min(1, 1280 / Math.max(image.width, image.height));
  canvas.width = Math.max(1, Math.round(image.width * factor));
  canvas.height = Math.max(1, Math.round(image.height * factor));
  const g = canvas.getContext("2d");
  if (!g) throw new Error("canvas");
  g.drawImage(image, 0, 0, canvas.width, canvas.height);
  for (const q of [.88, .7, .48]) {
    const jpeg = canvas.toDataURL("image/jpeg", q);
    if (jpeg.length <= 980_000) return jpeg;
  }
  throw new Error("photo_size");
}

export async function readAlbum(server: ServerStore, signal: AbortSignal): Promise<WorldAlbum> {
  const response = await server.request(WORLD_ALBUM_PATH, { signal });
  if (!response.ok) throw new Error("album");
  return response.json();
}

export async function readPrint(server: ServerStore, id: string, signal: AbortSignal): Promise<string> {
  const response = await server.request(WORLD_ALBUM_PATH + "?id=" + encodeURIComponent(id), { signal });
  if (!response.ok) throw new Error("photo");
  return (await response.json()).jpeg;
}

function Print({ server, id, label }: { server: ServerStore; id: string; label: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    void readPrint(server, id, controller.signal).then(setSrc, () => setSrc(undefined));
    return () => controller.abort();
  }, [server, id]);
  return src ? <img src={src} alt={label} /> : <WorldIcon name="camera" size={24} />;
}

export function usePhotoAlbum(active: boolean, en: boolean, onVisitGallery?: () => void) {
  const server = useFleetLead();
  const [album, setAlbum] = useState<WorldAlbum>();
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState<Save>();
  const [deleting, setDeleting] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const generation = useRef(0);
  const error = en ? "Album unavailable. Try again." : "사진첩을 열 수 없어요. 다시 시도해 주세요.";
  useEffect(() => {
    if (!active || !server) { setVisible(false); return; }
    const controller = new AbortController();
    const at = generation.current;
    void readAlbum(server, controller.signal).then(data => {
      if (at === generation.current) setAlbum(data);
    }, () => { if (!controller.signal.aborted) setMessage(error); });
    return () => controller.abort();
  }, [active, server, error, visible]);

  async function change(action: WorldAlbumAction) {
    if (!server || server.isReadOnly()) throw new Error("no_console");
    const at = ++generation.current;
    const response = await server.request(WORLD_ALBUM_PATH, {
      method: action.kind === "remove" ? "DELETE" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action),
    });
    if (!response.ok && response.status !== 409) throw new Error("album_write");
    const next: WorldAlbum = await response.json();
    if (at !== generation.current) return;
    setAlbum(next);
    setDeleting(undefined);
    if (!response.ok && action.kind === "save") {
      setPending(action);
      setVisible(true);
      setMessage(en ? "Remove a photo to keep the new one." : "새 사진을 담으려면 한 장을 골라 지워 주세요.");
      return;
    }
    if (!response.ok) { setMessage(en ? "Photo already removed." : "이미 지운 사진이에요."); return; }
    if (action.kind === "save") setPending(undefined);
    setMessage(action.kind === "hang" && action.id
      ? (en ? "On the gallery wall" : "전시관 벽에 걸었어요.")
      : action.kind === "save" ? (en ? "In your album" : "사진첩에 담았어요.") : "");
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    try { await action(); } catch { setMessage(error); } finally { setBusy(false); }
  }
  const selected = album?.exhibited;
  const next = WORLD_PHOTO_MISSIONS.find(id => !album?.completed.includes(id));
  const label = en ? "Album" : "사진첩";
  const hint = next ? tasks[next][en ? 1 : 0] : (en ? "All photo missions complete" : "사진 미션을 모두 마쳤어요");
  return {
    busy, pending,
    save: (data: string, place: string, missions: readonly WorldPhotoMission[]) =>
      run(async () => change({ kind: "save", jpeg: await printCopy(data), place: place.slice(0, 96), missions })),
    panel: (
      <div className="the-world-album" onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
        <button className="the-world-photo-studio-btn" type="button" aria-expanded={visible}
          onClick={() => { setVisible(!visible); setDeleting(undefined); setMessage(""); }}>
          <WorldIcon name="camera" size={16} tone="amber" />
          <strong>{label} · {album?.photos.length ?? 0}/{WORLD_ALBUM_LIMIT}</strong>
          <span>{visible ? (en ? "Close" : "닫기") : hint}</span>
        </button>
        {message && <div role="status">{message}</div>}
        {visible && <section aria-label={label}>
          <header>{en ? "Photo missions" : "사진 미션"} · {album?.completed.length ?? 0}/3</header>
          {WORLD_PHOTO_MISSIONS.map(id =>
            <div key={id}>{album?.completed.includes(id) ? "✓" : "○"} {tasks[id][en ? 1 : 0]}</div>)}
          {selected && onVisitGallery && <button disabled={busy} onClick={onVisitGallery}>
            {en ? "Visit the gallery" : "전시관으로 이동"} →</button>}
          {pending && <div className="album-pending">
            <img src={pending.jpeg} alt={en ? "New photo" : "새 사진"} />
            <button disabled={busy || album?.photos.length === WORLD_ALBUM_LIMIT} onClick={() => void run(() => change(pending))}>
              {en ? "Keep new photo" : "새 사진 보관"}</button>
            <button onClick={() => { setPending(undefined); setMessage(""); }}>{en ? "Skip" : "건너뛰기"}</button>
          </div>}
          {album?.photos.length === 0 && <p>{en ? "Take a photo to start your album." : "촬영을 누르면 여기에 사진이 쌓여요."}</p>}
          <div className="album-prints">
            {server && album?.photos.map((p, i) => {
              const title = p.place || (en ? "The World" : "더 월드");
              const hung = selected === p.id;
              return <figure key={p.id}>
                <Print id={p.id} server={server} label={title} />
                <figcaption>{title} · {new Date(p.at).toLocaleDateString(en ? "en" : "ko")}</figcaption>
                <div>
                  {deleting === p.id
                    ? <><button data-person-only disabled={busy} onClick={() => void run(() => change({ kind: "remove", id: p.id }))}>
                      {en ? "Delete permanently" : "영구 삭제"}</button>
                      <button onClick={() => setDeleting(undefined)}>{en ? "Cancel" : "취소"}</button></>
                    : <><button disabled={busy} aria-pressed={hung}
                        onClick={() => void run(() => change({ kind: "hang", id: hung ? null : p.id }))}>
                        {hung ? (en ? "Take down" : "벽에서 내리기") : (en ? "Exhibit" : "전시관에 걸기")}</button>
                      <button disabled={busy} aria-label={en ? `Delete photo ${i + 1}` : `사진 ${i + 1} 지우기`}
                        onClick={() => setDeleting(p.id)}>{en ? "Delete" : "지우기"}</button></>}
                </div>
              </figure>;
            })}
          </div>
        </section>}
      </div>
    ),
  };
}
