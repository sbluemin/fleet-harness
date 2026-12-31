import { CommodoreAvatar } from "../commodore-avatar.js";
import { TaskforceFaces } from "./taskforce-faces.js";

/** 화면이 아는 구성원의 모습으로 그린 단체방의 얼굴. */
export function TaskforceStack({ members, size = 32 }: { readonly members: readonly string[]; readonly judging?: readonly string[]; readonly size?: number }) {
  return <TaskforceFaces members={members} size={size} face={(id, avatarSize) => <CommodoreAvatar key={id} commodoreId={id} state="idle" size={avatarSize} label="" decorative hideBadge />} />;
}
