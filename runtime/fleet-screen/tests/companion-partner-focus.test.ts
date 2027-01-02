// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";

import { focusPartnerComposer } from "../core/client/src/app/companion-admiral.js";

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));

/** The desktop center is itself a dialog around the conversation. */
it("gives the composer focus after a press inside the desktop center, but leaves a dialog opened on top alone", async () => {
  document.body.innerHTML = `
    <div role="dialog">
      <button id="back"></button>
      <section id="stage"><footer class="taskforce-foot"><textarea></textarea></footer></section>
      <div role="dialog"><button id="confirm"></button></div>
    </div>`;
  const stage = document.getElementById("stage")!;
  const composer = stage.querySelector("textarea")!;
  document.getElementById("back")!.focus();
  focusPartnerComposer(stage);
  await settle();
  expect(document.activeElement).toBe(composer);

  const confirm = document.getElementById("confirm")!;
  confirm.focus();
  focusPartnerComposer(stage);
  await settle();
  expect(document.activeElement).toBe(confirm);
});
