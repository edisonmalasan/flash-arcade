import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";

if (
  "serviceWorker" in navigator &&
  (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1") &&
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
