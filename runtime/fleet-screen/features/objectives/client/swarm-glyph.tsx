import type { ConsoleLocale } from "@fleet-console/i18n";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { useCallback, useSyncExternalStore } from "react";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getT } from "./i18n/index.js";
import { referenceModes } from "./reference-modes.js";

function isSwarm(mode: ExecutionMode | null | undefined) {
  return mode === "swarm";
}

export function swarmLabel(mode: ExecutionMode | null | undefined, language: ConsoleLocale) {
  return isSwarm(mode) ? getT(language)("objectives.swarm") : null;
}

export function SwarmGlyph({ mode, referenceId, server, language }: {
  readonly server?: ServerStore | null | undefined;
  readonly language?: ConsoleLocale | undefined;
  readonly mode?: ExecutionMode | undefined;
  readonly referenceId?: string | null | undefined;
}) {
  return referenceId && mode === undefined
    ? <ReferenceGlyph id={referenceId} server={server} language={language} />
    : isSwarm(mode) ? (language ? <Glyph language={language} /> : <LocalizedGlyph />) : null;
}

function ReferenceGlyph({ id, server: owner, language }: { id: string; server: ServerStore | null | undefined; language: ConsoleLocale | undefined }) {
  const mode = useReferenceMode(id, owner);
  return <SwarmGlyph mode={mode ?? undefined} language={language} />;
}

export function useReferenceMode(id?: string | null, owner?: ServerStore | null) {
  const active = useOptionalActiveServerStore();
  const server = owner === undefined ? active : owner;
  const modes = server && id ? referenceModes(server) : null;
  const subscribe = useCallback((notify: () => void) => modes?.subscribe(id!, notify) ?? (() => {}), [modes, id]);
  return useSyncExternalStore(subscribe, () => modes?.entries.get(id!)?.mode, () => undefined);
}

function LocalizedGlyph() {
  return <Glyph language={useConsoleLocale()} />;
}

function Glyph({ language }: { language: ConsoleLocale }) {
  const label = getT(language)("objectives.swarm");
  return (
    <span className="objectives-swarm-glyph" role="img" aria-label={label} title={label}
      style={{ display: "inline-flex", flex: "none", verticalAlign: "-0.16em", marginInlineEnd: "0.24em" }}>
      <svg width="1.12em" height="1.12em" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
        <path d="M10 1.5 14 8l-4-1.5L6 8zM5 10l3.6 6.5L5 15l-3.6 1.5zm10 0 3.6 6.5L15 15l-3.6 1.5z" />
      </svg>
    </span>
  );
}
