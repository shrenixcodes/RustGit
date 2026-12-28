import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { applyPreferences, usePreferences } from "./stores/preferences";
import { followPixels } from "./styles/pixels";
import { initialTheme } from "./styles/theme";
import "./styles/index.css";

// Theme, motion and personality are stored locally, so they apply before the
// first paint. App applies the theme again once settings have loaded.
document.documentElement.dataset.theme = initialTheme();
applyPreferences(usePreferences.getState(), document.documentElement);
followPixels(document.documentElement);

const container: HTMLElement | null = document.getElementById("root");
if (!container) {
  throw new Error("Root element #root is missing from index.html");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
