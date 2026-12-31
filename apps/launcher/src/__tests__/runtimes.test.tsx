// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ClientRuntimes } from "../App.js";

it("inspects native statuses, distinguishes unpinned files, and recovers after a failed refresh", async () => {
  const installed = {
    runner: "ppapi-kiosk", installed: true, verified: true,
    executable: "C:\\runtimes\\ppapi-kiosk\\flash-arcade-ppapi.exe",
    expectedSha256: "a".repeat(64), actualSha256: "a".repeat(64), message: "Ready",
  };
  const invoke = vi.fn()
    .mockResolvedValueOnce([
      installed,
      { ...installed, runner: "flash-projector", expectedSha256: null, message: "Unpinned" },
      { ...installed, runner: "adobe-air", installed: false, verified: false, message: "Missing" },
    ])
    .mockRejectedValueOnce(new Error("IPC unavailable"))
    .mockResolvedValueOnce([{ ...installed, verified: false, message: "Hash mismatch" }]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const container = document.createElement("div");
  const root = createRoot(container);
  const refresh = () => act(async () => container.querySelector("button")!.click());
  try {
    await act(async () => root.render(<ClientRuntimes />));
    expect(invoke).toHaveBeenCalledExactlyOnceWith("inspect_runtimes");
    const rows = container.querySelectorAll(".runtime-row");
    expect(rows[0].textContent).toContain("SHA-256 verified");
    expect(rows[0].textContent).toContain(installed.executable);
    expect(rows[1].textContent).toContain("SHA-256 unchecked");
    expect(rows[2].textContent).toContain("Not installed");
    await refresh();
    expect(container.querySelector("[role=alert]")?.textContent).toContain("IPC unavailable");
    expect(container.textContent).not.toContain("SHA-256 verified");
    await refresh();
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(container.textContent).toContain("Verification failed");
    expect(container.textContent).toContain("Hash mismatch");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
