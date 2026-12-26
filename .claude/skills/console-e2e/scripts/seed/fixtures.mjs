// Declarative seed profiles. Counts are overridable with --commodores / --theaters / --objectives.
// Objectives are created without a Commander model; it is chosen at commencement. See ../../references/seed.md for fake-backed profiles.
const objectives = {
  commodores: 1, theaters: 1, objectives: 2,
  missions: [{ text: "Fixture mission one" }, { text: "Fixture mission two" }],
};

/** Sidebar section created by the `activity` profile. Local `commodore/sidebar` only — not a remote host. */
export const ACTIVITY_SECTION = "Seed section";
/** Commodore transcript line produced by the live fake-claude turn (`reply-<sessionId>.md`), not a restored file. */
export const ACTIVITY_REPLY = "Synthetic commodore reply (no provider).";

export const PROFILES = {
  empty: { commodores: 0, theaters: 0, objectives: 0 },
  basic: { commodores: 1, theaters: 1, objectives: 0 },
  multi: { commodores: 3, theaters: 2, objectives: 0 },
  objectives,
  // Same board as `objectives`, then a live no-provider commander, the commodore's synthetic reply, and one sidebar section.
  activity: { ...objectives, activity: true },
  // Voyage with one sealed criterion, one open criterion and shared files.
  details: {
    commodores: 1, theaters: 1, objectives: 1, activity: true, details: true,
    criteria: [
      { text: "Attach fixture evidence", evidence: { type: "text", what: "Synthetic log with a sample image" } },
      { text: "Review the shared notes", evidence: { type: "text", what: "Review summary" } },
    ],
  },
  // Person inbox: one Swarm review and one open Commodore question.
  inbox: { commodores: 1, theaters: 1, objectives: 0, inbox: true },
  admiral: { commodores: 1, theaters: 0, objectives: 0, offline: true },
  // Restored reply links in both conversations; two unlaunched boards, no agent turn.
  replies: { commodores: 2, theaters: 0, objectives: 0, offline: true },
  // Two commodores, one taskforce, no theater. Creation wakes members, so the owned fake agent is required.
  taskforce: { commodores: 2, theaters: 0, objectives: 0, taskforce: true },
  // Fixed shape: 1 commodore, 1 theater, commenced objectives with synthetic commander turns (ledger.mjs). No count overrides.
  ledger: { commodores: 1, theaters: 1, objectives: 0, ledger: true },
};

/** Taskforce fixture. Ids come from the run; do not hardcode a commodore. */
export const TASKFORCE_NAME = "Seed taskforce";
export const TASKFORCE_TOPIC = "Seed topic";
