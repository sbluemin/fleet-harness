import { serverOfObjective } from "../../../core/client/src/integration/fleet-machines.js";
import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { ConsoleLocale } from "@fleet-console/i18n";
import type { OpenUIOpenPort } from "@fleet-console/markdown/openui";
import { useAdmiralOpenUIPort } from "../../admiral/client/openui-ports.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { useCommodoreOpenUIPort } from "../../commodore/client/openui-ports.js";
import { OpenUIPluginBoundary } from "../../execution/client/agent/openui-boundary.js";
import { readGroupClusters, subscribeGroupClusters } from "../../execution/client/agent/chat/group-timeline-store.js";
import { machineOfObjective } from "../../../core/client/src/integration/store.js";
import { MachineScope } from "../../../core/client/src/runtime/machine-scope.js";
import { serverOfCommodore } from "../../commodore/client/commodore-list.js";
import type { FleetFeedEntry } from "../shared/feed.js";

type Origin = NonNullable<FleetFeedEntry["openUIOrigin"]>;
interface BoundaryProps {
  readonly id: string;
  readonly language: ConsoleLocale;
  /** 여는 동작을 감싼다. 더 월드는 화면을 내린 뒤 연다. */
  readonly through?: ((port: OpenUIOpenPort) => OpenUIOpenPort) | undefined;
  readonly children: ReactNode;
}

function Boundary({ port, through, language, children }: Omit<BoundaryProps, "id"> & { readonly port: OpenUIOpenPort | undefined }) {
  const opens = useMemo(() => port && through ? through(port) : port, [port, through]);
  return <OpenUIPluginBoundary port={opens} language={language}>{children}</OpenUIPluginBoundary>;
}

function CommodoreBoundary({ id, ...rest }: BoundaryProps) {
  return <Boundary {...rest} port={useCommodoreOpenUIPort(id, undefined, openCommodoreConversation)} />;
}

function ObjectiveBoundary({ id, ...rest }: BoundaryProps) {
  const read = () => readGroupClusters(machineOfObjective(id));
  const port = useSyncExternalStore(subscribeGroupClusters, read, read).find((cluster) => cluster.conversation?.objectiveId === id)?.conversation?.openUIOpen;
  return <Boundary {...rest} port={port} />;
}

function AdmiralBoundary({ id: _id, ...rest }: BoundaryProps) {
  return <Boundary {...rest} port={useAdmiralOpenUIPort(rest.language, null)} />;
}

/** 섞인 대화에서도 답 속의 카드는 그 말이 나온 대화의 것을 연다. */
export function FeedOpenUIBoundary({ origin, ...rest }: Omit<BoundaryProps, "id"> & { readonly origin: Origin }) {
  const Kind = origin.kind === "commodore" ? CommodoreBoundary : origin.kind === "admiral" ? AdmiralBoundary : ObjectiveBoundary;
  // 사령관과 목표는 저마다의 머신에서 읽는다.
  const home = origin.kind === "commodore" ? serverOfCommodore(origin.id) : origin.kind === "objective" ? serverOfObjective(origin.id) : null;
  const body = <Kind id={origin.id} {...rest} />;
  return home ? <MachineScope machine={home}>{body}</MachineScope> : body;
}

/** 이 말에 카드가 들었는가. */
export const hasOpenUI = (entry: Pick<FleetFeedEntry, "openUIOrigin" | "text">): boolean => Boolean(entry.openUIOrigin) && /openui/i.test(entry.text);
