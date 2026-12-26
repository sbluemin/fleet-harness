import type { ConsoleLocale } from "@fleet-console/i18n";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { getGroupT } from "./group-chat-i18n.js";
import "./jump-to-latest.css";

export function JumpToLatest({ language, onClick }: { language: ConsoleLocale | undefined; onClick: () => void }) {
  return <button type="button" className="group-chat-latest" onClick={onClick}>
    <ChevronGlyph direction="down" />{getGroupT(language)("group.latest")}
  </button>;
}
