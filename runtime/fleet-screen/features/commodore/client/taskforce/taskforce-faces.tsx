import type { ReactNode } from "react";
import "./taskforce-faces.css";

/** 단체방의 얼굴. 앞선 구성원 넷까지 겹쳐 세운다. 얼굴을 어디서 읽어 그릴지는 쓰는 쪽이 정한다. */
export function TaskforceFaces({ members, size = 32, face }: {
  readonly members: readonly string[];
  readonly size?: number;
  readonly face: (commodoreId: string, size: number) => ReactNode;
}) {
  const shown = members.slice(0, 4);
  const avatarSize = size === 32 ? 18 : shown.length <= 1 ? size : Math.round(size * 0.6);
  const style = size !== 32 ? { ["--taskforce-stack-size" as string]: `${size}px` } : undefined;
  return (
    <span className="taskforce-stack" data-count={shown.length} style={style} aria-hidden="true">
      {shown.map((id) => face(id, avatarSize))}
    </span>
  );
}
