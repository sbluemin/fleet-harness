// Public addresses a screen document may read without going through a server.
// See docs/arch-transition-contract.md, section 7, relay rule 2. Adding an entry is a contract revision.

/**
 * Each entry is one absolute https URL without a query string. A runtime gate opens it for GET only, by exact match
 * (no sub-path, no query string, no other method), with no cookie and no credential. A server's `connect-src`
 * policy and every runtime gate take their entries from this list and from nowhere else.
 */
export const PUBLIC_READ_ADDRESSES = [
  /** Star count of the project, shown in the top band. */
  "https://api.github.com/repos/sbluemin/fleet-harness",
] as const;

export type PublicReadAddress = (typeof PUBLIC_READ_ADDRESSES)[number];
