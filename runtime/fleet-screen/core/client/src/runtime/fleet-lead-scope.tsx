// MIGRATION: `MachineScope`로 바꾸고 이 파일을 지운다.
import type { ReactNode } from "react";
import { useFleetLead } from "./fleet.js";
import { MachineScope } from "./machine-scope.js";
export const FleetLeadScope = ({ children }: { readonly children: ReactNode }) => <MachineScope machine={useFleetLead()}>{children}</MachineScope>;
