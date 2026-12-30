import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";

// Only the Web Hub runs this entry point. Both native shells import App directly.
if (
  import.meta.env.PROD &&
  "serviceWorker" in navigator &&
  window.isSecureContext &&
  !location.hostname.includes(".play.") &&
  !("__TAURI_INTERNALS__" in window) &&
  !("Capacitor" in window)
) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => {
      // Ignore registration failures in unsupported contexts
    });
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
