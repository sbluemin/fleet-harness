/**
 * Single import gate for the shared screen slot contract.
 *
 * Currently re-exports the verbatim temporary copy in `../.slots-contract/index.ts`
 * (Contract v0.24/v0.25). When the buildable base commit lands on `arch/desktop`,
 * replace the line below with the `@fleet-console/screen` export and delete
 * `screen/.slots-contract/`.
 */
export * from "../.slots-contract/index.js";
export type { ApiContractInfo } from "@fleet-console/protocol/api/contract";
