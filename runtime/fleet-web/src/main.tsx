import "@fleet-console/screen/fonts";
import { mountScreen } from "@fleet-console/screen";
import { createWebSlots } from "./web-slots.js";

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  mountScreen(root, createWebSlots().slots);
}
