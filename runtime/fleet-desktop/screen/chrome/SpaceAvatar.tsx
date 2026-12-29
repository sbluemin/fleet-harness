import type { ReactElement } from "react";

import "@fleet-console/screen/mongle-avatar.css";
import { MongleAvatar } from "@fleet-console/screen/mongle-avatar";
import type { ResolvedSpaceAvatar } from "./model.js";

export interface SpaceAvatarProps {
  readonly avatar: ResolvedSpaceAvatar;
  readonly size: number;
  readonly className?: string;
}

/**
 * Renders the owning commodore's Console Mongle avatar (base, tone, promoted form,
 * and commodore brass-star badge) inside Fleet Browser chrome surfaces.
 */
export function SpaceAvatar({ avatar, size, className }: SpaceAvatarProps): ReactElement {
  return (
    <span
      className={`fc-space-avatar${className ? ` ${className}` : ""}`}
      data-fc-space-avatar="true"
      data-commodore-id={avatar.commodoreId ?? ""}
      data-avatar-base={String(avatar.base)}
      data-avatar-tone={avatar.tone ?? ""}
      data-avatar-promoted={avatar.promoted ? "true" : "false"}
      data-avatar-fallback={avatar.fallback ? "true" : "false"}
    >
      <MongleAvatar
        base={avatar.base}
        tone={avatar.tone}
        role="commodore"
        state="idle"
        size={size}
        label=""
        decorative
      />
    </span>
  );
}
