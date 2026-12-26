import "@fleet-console/screen/fonts";
import { mountScreen } from "@fleet-console/screen";
import { createWebSlots } from "./web-slots.js";

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  const mobile = window.matchMedia("(pointer: coarse) and (max-width: 960px)").matches
    || new URLSearchParams(window.location.search).get("layout") === "mobile";
  if (mobile) {
    const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (viewport) viewport.content += ", interactive-widget=resizes-content";
  }
  mountScreen(root, createWebSlots({ mobile }).slots);
}
