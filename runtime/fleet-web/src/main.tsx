import "@fleet-console/screen/fonts";
import { mountScreen } from "@fleet-console/screen";
import { selectWebSlots } from "./select-slots.js";

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  mountScreen(root, selectWebSlots().slots);
}
