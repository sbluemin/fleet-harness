import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { AdmiralPortrait, type AdmiralPortraitProps } from "../../character/portrait/admiral-portrait.js";
import { useAdmiralOutfit, useServerAdmiralOutfit, useWorldCollection } from "../../the-world/client/world-store.js";
import { useAdmiralStyle, useServerAdmiralStyle } from "./admiral-state.js";

export type { AdmiralAttentionTone } from "../../character/look/admiral-glsl.js";

export type AdmiralAvatarProps = AdmiralPortraitProps;

/** 지금 보고 있는 서버의 제독 얼굴. `hat`, `tone`, `cape`를 넘기면 저장된 스타일보다 앞선다. */
export function AdmiralAvatar(props: AdmiralAvatarProps) {
  const style = useAdmiralStyle();
  const worn = useAdmiralOutfit();
  const collection = useWorldCollection();
  return <AdmiralPortrait {...props} style={style} worn={worn} collection={collection} />;
}

/** 한 함대의 제독 얼굴. 지금 보고 있지 않은 서버의 외형으로 그린다. */
export function ServerAdmiralAvatar({ server, ...props }: AdmiralAvatarProps & { readonly server: ServerStore }) {
  const style = useServerAdmiralStyle(server);
  const { worn, collection } = useServerAdmiralOutfit(server);
  return <AdmiralPortrait {...props} style={style} worn={worn} collection={collection} />;
}
