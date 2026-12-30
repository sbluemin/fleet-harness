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
export { createMachineConnections, type MachineConnections } from "./machines.js";
export { beginAgentAction, currentActor, isAgentActing, keepActor, notePerson, PERSON_EVENTS, type Actor, type ActorInit } from "./actor.js";
export { drainResponse, releaseFailedResponse } from "./response-body.js";
export { createPresenceSurfaces } from "./presence-surface.js";
export {
  createPresenceClient,
  type CreatePresenceClientOptions,
  type PresenceActivityInput,
  type PresenceActivityView,
  type PresenceClickSendInput,
  type PresenceClient,
  type PresenceClientTimers,
  type PresenceCursorSendInput,
  type PresenceDeviceView,
  type PresenceListSnapshot,
} from "./presence-client.js";
export type {
  ClosedFlag,
  ConnectionTransport,
  CreateConnection,
  CreateConnectionOptions,
  JoinCause,
  JoinOutcome,
  ManagedConnection,
  TransportError,
} from "./transport.js";
