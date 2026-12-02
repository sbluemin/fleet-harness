/**
 * Fleet Mobile embedded web entry point (mobile-internal-spec §4–§5, §7).
 *
 * Mounts inside the native single-origin HTTPS gateway at `/console/`.
 * Screen mounting (`mountScreen`) and shared connection orchestration (`createConnection`)
 * wire onto these slots and lower-layer transport modules once `@fleet-console/screen` exports them.
 */
export const MOBILE_ROUTE_BASE = "/console" as const;
