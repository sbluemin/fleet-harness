// Two Your turn items: a Swarm report for review and a separate Commodore question.
import { commanderTool } from "./commander.mjs";
import { addSeedObjectives } from "./commodore.mjs";

export async function seedInbox({ api, make, commodoreId, theaterId, fakeDir, turn }) {
  const [review, question] = await addSeedObjectives(turn, make, commodoreId, theaterId, ["Inbox review", "Inbox question"]);
  const started = await make.commence(review.id);
  if (started?.failed?.length) throw new Error(`commence refused: ${started.failed.map((item) => item.error).join(", ")}`);
  const tool = await commanderTool(fakeDir, review.id);
  tool("swarm_report", { summary: ["Measured the fixture contrast at 4.5:1."] });

  await turn.call([
    { server: "fleet-commodore", tool: "objective_review", args: { action: "hand_to_person", objectiveId: review.id, target: "review", reason: "Review the contrast result." } },
    { server: "fleet-commodore", tool: "ask", args: {
      action: "send", objectiveId: question.id, reason: "The release note needs a scope decision.",
      questions: [{ header: "Scope", text: "Include internal refactors in the note?", options: [{ label: "Include", description: "List every change" }, { label: "Omit", description: "User-facing only" }] }],
    } },
  ], "Hand inbox items");

  const row = (await make.objectives(commodoreId)).find((item) => item.id === review.id);
  if (!row?.awaitingReview || row.done || !row.personHolds?.some((hold) => hold.target === "review" && !hold.settled)) {
    throw new Error("inbox: review hold is not standing");
  }
  const view = await api("POST", "/api/v1/commodore/state", { commodoreId });
  const openAsks = (view?.state?.asks ?? []).filter((ask) => !ask.settled);
  if (openAsks.length !== 1 || openAsks[0].objectiveId !== question.id) throw new Error("inbox: expected one open ask on Inbox question");
  return {
    objectives: [
      { objectiveId: review.id, title: review.title, kind: "review" },
      { objectiveId: question.id, title: question.title, kind: "question" },
    ],
    askOpen: openAsks.length,
  };
}
