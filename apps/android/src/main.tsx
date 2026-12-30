import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AndroidApp } from "./App.js";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AndroidApp />
  </StrictMode>,
);
