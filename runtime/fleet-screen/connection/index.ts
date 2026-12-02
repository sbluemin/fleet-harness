// @fleet-console/screen/connection — the connection behaviour all three runtimes share (contract sections 7.1 and 7.2).
export {
  ConnectionHaltedError,
  createConnection,
  createSocketOpenError,
  createTransportError,
  REQUIRED_API_MINOR,
} from "./create-connection.js";
export {
  bufferRawSocket,
  openTicketedSocket,
  type RawSocket,
  type TicketedSocketDeps,
} from "./ticketed-socket.js";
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
