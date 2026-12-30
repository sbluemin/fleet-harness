import { useEffect, useReducer } from "react";

/**
 * 확대되는 동영상의 재생 조작. 브라우저의 재생 막대는 동영상 안에 있어 함께 커지고 화면 밖으로 밀린다.
 * 그래서 확대 칸 밖에 따로 둔다.
 */

const COPY = {
  en: { play: "Play", pause: "Pause", seek: "Seek", mute: "Mute", unmute: "Unmute" },
  ko: { play: "재생", pause: "일시정지", seek: "재생 위치", mute: "소리 끄기", unmute: "소리 켜기" },
} as const;

const EVENTS = ["play", "pause", "ended", "timeupdate", "seeking", "durationchange", "loadedmetadata", "volumechange"] as const;

export function toggleVideo(video: HTMLVideoElement | null): void {
  if (!video) return;
  if (video.paused) void video.play().catch(() => undefined);
  else video.pause();
}

function clock(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.floor(seconds) : 0;
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(whole / 3600);
  return `${hours ? `${hours}:${pad(Math.floor(whole / 60) % 60)}` : Math.floor(whole / 60)}:${pad(whole % 60)}`;
}

export function VideoControls({ video, language }: { readonly video: HTMLVideoElement | null; readonly language: "en" | "ko" }) {
  const copy = COPY[language];
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!video) return;
    refresh();
    for (const name of EVENTS) video.addEventListener(name, refresh);
    return () => { for (const name of EVENTS) video.removeEventListener(name, refresh); };
  }, [video]);
  const playing = video ? !video.paused : false;
  const muted = video?.muted ?? false;
  const now = video?.currentTime ?? 0;
  const length = video && Number.isFinite(video.duration) ? video.duration : 0;
  const time = `${clock(now)} / ${clock(length)}`;
  return (
    <div className="fc-video-controls">
      <button type="button" aria-label={playing ? copy.pause : copy.play} title={playing ? copy.pause : copy.play} onClick={() => toggleVideo(video)}>
        <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d={playing ? "M4 3h3v10H4zM9 3h3v10H9z" : "M4.5 2.8v10.4L13 8z"} /></svg>
      </button>
      <input
        type="range" min={0} max={length || 1} step="any" value={Math.min(now, length || 1)} disabled={!length}
        aria-label={copy.seek} aria-valuetext={time}
        style={{ "--fc-video-played": `${length ? now / length * 100 : 0}%` } as React.CSSProperties}
        onChange={(event) => { if (video) video.currentTime = event.currentTarget.valueAsNumber; }}
      />
      <span className="fc-video-time">{time}</span>
      <button type="button" aria-label={muted ? copy.unmute : copy.mute} title={muted ? copy.unmute : copy.mute} onClick={() => { if (video) video.muted = !muted; }}>
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 6v4H5l3.5 3V3L5 6z" fill="currentColor" /><path d={muted ? "m11 6.2 3.6 3.6m0-3.6L11 9.8" : "M11 5.8a3.2 3.2 0 0 1 0 4.4M12.8 4a5.8 5.8 0 0 1 0 8"} />
        </svg>
      </button>
    </div>
  );
}
