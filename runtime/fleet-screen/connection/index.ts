// @fleet-console/screen/connection — the connection behaviour all three runtimes share (contract sections 7.1 and 7.2).
export {
  ConnectionClosedError,
  createConnection,
  createSocketOpenError,
  createTransportError,
} from "./create-connection.js";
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
