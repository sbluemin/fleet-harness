import { useEffect, useRef, useState } from "react";
import { ADMIRAL_API_PATHS, ADMIRAL_CHANNEL } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { COMMODORE_CHANNEL } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { OBJECTIVE_CHANNEL } from "@fleet-console/protocol/features/objectives/shared/types";
import { APPROVAL_CHANNEL, APPROVAL_LIST_ROUTE } from "@fleet-console/protocol/foundation/approval/contract";

import type { AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { createCompanionNoticeCollector } from "../../../../features/companion/client/companion-notices.js";
import { useServerStores, useSlotValue } from "../runtime/screen-context.js";
import type { ServerStore } from "../runtime/server-store.js";

const NOTICE_EVENTS = [ADMIRAL_CHANNEL, COMMODORE_CHANNEL, OBJECTIVE_CHANNEL, APPROVAL_CHANNEL, "objective:archived", "objective:purged"] as const;

interface OtherServer {
  /** 제독을 꺼 둔 서버로는 옮겨 갈 대화가 없다. */
  readonly admiral: boolean;
  readonly waiting: number;
}

/** 보고 있지 않은 서버에서 기다리는 일의 수. 바탕화면의 배지와 같은 방법으로 센다. */
function useOtherServer(store: ServerStore, watching: boolean): OtherServer | null {
  const [state, setState] = useState<OtherServer | null>(null);
  useEffect(() => {
    if (!watching) return undefined;
    let disposed = false;
    const request = async (path: string, body?: unknown): Promise<unknown> => {
      try {
        const response = await store.request(path, body === undefined ? undefined : {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        });
        return response.ok ? await response.json() as unknown : null;
      } catch {
        return null;
      }
    };
    const collector = createCompanionNoticeCollector(request);
    let admiral: boolean | null = null;
    let reading = 0;
    const publish = (): void => {
      if (disposed || admiral === null) return;
      const next = { admiral, waiting: admiral ? collector.read().length : 0 };
      setState((current) => current?.admiral === next.admiral && current.waiting === next.waiting ? current : next);
    };
    const read = async (): Promise<void> => {
      const current = ++reading;
      const settings = await request("/api/v1/settings/global") as { readonly experiments?: { readonly admiral?: unknown } } | null;
      if (disposed || current !== reading || !settings) return;
      admiral = settings.experiments?.admiral === true;
      publish();
      if (!admiral) return;
      collector.invalidate();
      const applyAdmiral = collector.beginAdmiralState();
      const [admiralState, approvals] = await Promise.all([
        request(ADMIRAL_API_PATHS.state, {}),
        request(`/api/v1/${APPROVAL_LIST_ROUTE}`, {}),
        collector.hydrate(),
      ]);
      if (disposed || current !== reading) return;
      applyAdmiral(admiralState);
      if (approvals) collector.handleEvent(APPROVAL_CHANNEL, approvals);
      publish();
    };
    const stream = store.events();
    const offs = NOTICE_EVENTS.map((name) => stream.on(name, (raw) => {
      try {
        if (collector.handleEvent(name, JSON.parse(raw))) publish();
      } catch {
        // 읽을 수 없는 소식은 건너뛴다.
      }
    }));
    offs.push(stream.on("settings:experiments", () => void read()));
    // 처음 붙을 때와 끊겼다 다시 붙을 때마다 전체를 새로 읽는다.
    let wasOpen = false;
    const sync = (): void => {
      const open = stream.state.get() === "open";
      if (open && !wasOpen) void read();
      wasOpen = open;
    };
    offs.push(stream.state.subscribe(sync));
    sync();
    return () => {
      disposed = true;
      for (const off of offs) off();
      stream.close();
    };
  }, [store, watching]);
  return watching ? state : null;
}

function ServerChip({ store, active, language, onSelect }: {
  readonly store: ServerStore;
  readonly active: boolean;
  readonly language: AdmiralLanguage;
  readonly onSelect: (connectionId: string) => void;
}) {
  const label = useSlotValue(store.connection.label) || store.id;
  const other = useOtherServer(store, !active);
  const ref = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (active) ref.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); }, [active]);
  if (other?.admiral === false) return null;
  const waiting = other?.waiting ?? 0;
  return (
    <button
      ref={ref}
      type="button"
      className="companion-server-chip"
      data-companion-server={store.id}
      aria-pressed={active}
      title={label}
      aria-label={waiting > 0 ? (language === "ko" ? `${label}, 기다리는 일 ${waiting}건` : `${label}, ${waiting} waiting`) : label}
      onClick={() => { if (!active) onSelect(store.id); }}
    >
      <span className="companion-server-chip-name">{label}</span>
      {waiting > 0 ? <span className="companion-server-chip-count">{`(${waiting})`}</span> : null}
    </button>
  );
}

/** 연결된 서버가 둘 이상일 때만 제독 이름 아래에 선다. */
export function CompanionServerSwitch({ active, language, onSelect, onShown }: {
  readonly active: ServerStore;
  readonly language: AdmiralLanguage;
  readonly onSelect: (connectionId: string) => void;
  readonly onShown: (shown: boolean) => void;
}) {
  const stores = useServerStores();
  const [connected, setConnected] = useState<readonly ServerStore[]>([]);
  useEffect(() => {
    const sync = (): void => {
      const next = stores.filter((store) => {
        const status = store.connection.status.get();
        return store === active || status === "open" || status === "reconnecting";
      });
      setConnected((current) => current.length === next.length && current.every((store, index) => store === next[index]) ? current : next);
    };
    const offs = stores.map((store) => store.subscribeStatus(sync));
    sync();
    return () => { for (const off of offs) off(); };
  }, [active, stores]);
  const shown = connected.length > 1;
  useEffect(() => {
    onShown(shown);
    return () => onShown(false);
  }, [onShown, shown]);
  if (!shown) return null;
  return (
    <div className="companion-server-switch" role="group" aria-label={language === "ko" ? "서버 전환" : "Switch server"}>
      {connected.map((store) => (
        <ServerChip key={store.id} store={store} active={store === active} language={language} onSelect={onSelect} />
      ))}
    </div>
  );
}
