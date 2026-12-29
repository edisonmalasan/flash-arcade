import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LauncherApp } from "./App.js";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LauncherApp />
  </StrictMode>,
);
