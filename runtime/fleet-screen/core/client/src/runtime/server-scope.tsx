// MIGRATION: `MachineScope`로 바꾸고 이 파일을 지운다.
import type { ReactNode } from "react";
import { MachineScope } from "./machine-scope.js";
import type { ServerStore } from "./server-store.js";
export const ServerScope = ({ server, children }: { readonly server: ServerStore | null; readonly children: ReactNode }) => <MachineScope machine={server}>{children}</MachineScope>;
