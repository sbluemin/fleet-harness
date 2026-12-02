import "@fleet-console/screen/theme.css";
import { createRoot } from "react-dom/client";

import { ChromePreviewApp } from "./ChromePreviewApp.js";

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(<ChromePreviewApp />);
}
