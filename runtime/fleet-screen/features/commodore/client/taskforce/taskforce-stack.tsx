import { CommodoreAvatar } from "../commodore-avatar.js";
import { useOtherFaces } from "./room-members.js";

/** 태스크포스 얼굴 — 앞선 구성원 넷까지 겹쳐 세운다. 모양은 `taskforce.css`가 정한다. */
export function TaskforceStack({ members, size = 32 }: { readonly members: readonly string[]; readonly judging?: readonly string[]; readonly size?: number }) {
  const shown = members.slice(0, 4);
  useOtherFaces(shown);
  const avatarSize = size === 32 ? 18 : shown.length <= 1 ? size : Math.round(size * 0.6);
  const style = size !== 32 ? { ["--taskforce-stack-size" as string]: `${size}px` } : undefined;
  return (
    <span className="taskforce-stack" data-count={shown.length} style={style} aria-hidden="true">
      {shown.map((id) => <CommodoreAvatar key={id} commodoreId={id} state="idle" size={avatarSize} label="" decorative hideBadge />)}
    </span>
  );
}
