import "@fleet-console/screen/fonts";
import { mountScreen } from "@fleet-console/screen";

import { createMultiServerSlots, fetchMultiServerBootstrap } from "./multi-slots.js";

async function bootMultiServerHarness(): Promise<void> {
  const root = document.querySelector<HTMLElement>("#app");
  if (!root) return;
  const bootstrap = await fetchMultiServerBootstrap();
  const handle = createMultiServerSlots({
    initialServers: bootstrap.servers,
    preferred: bootstrap.preferred,
  });
  mountScreen(root, handle.slots);
}

void bootMultiServerHarness().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("[dev-multi] failed to mount multi-server harness:", message);
});
