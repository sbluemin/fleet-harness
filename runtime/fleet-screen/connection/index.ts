// @fleet-console/screen/connection — the connection behaviour all three runtimes share (contract sections 7.1 and 7.2).
// For now this exports the transport seam only; `createConnection` lands with the implementation.
export type {
  ClosedFlag,
  ConnectionTransport,
  CreateConnection,
  CreateConnectionOptions,
  JoinCause,
  JoinOutcome,
  ManagedConnection,
  TransportError,
  TransportEventStream,
} from "./transport.js";
