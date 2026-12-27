import { createRoot } from "react-dom/client";
import "@fleet-console/screen/theme.css";

import { HarnessApp } from "./harness-app";

const rootEl = document.getElementById("harness-root");
if (rootEl) {
  createRoot(rootEl).render(<HarnessApp />);
}
