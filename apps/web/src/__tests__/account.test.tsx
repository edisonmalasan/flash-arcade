// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HubContext } from "../HubContext.js";
import { createHubApi } from "../api.js";
import { CheckIn, Profile, type AuthMode } from "../components/PlayerViews.js";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const player = {
  id: "11111111-1111-4111-8111-111111111111", username: "atlas", email: "atlas@gmail.com",
  emailVerified: true, role: "Player" as const, banned: false, createdAt: "2026-01-01T00:00:00Z",
};
const token = "a".repeat(48);
const password = "replacement-password";
const onReset = vi.fn();
const request = vi.fn(async (_url: RequestInfo | URL, _options?: RequestInit) =>
  Response.json({ ok: true, devResetToken: token, devVerificationToken: token, player }));
const api = createHubApi({ fetchImpl: request });
let container: HTMLDivElement;
let root: Root;

function Account({ initial }: { initial: AuthMode }) {
  const [mode, setMode] = useState(initial);
  return (
    <CheckIn mode={mode} setMode={setMode} token={initial === mode ? token : ""}
      onLogin={() => {}} onPasswordReset={onReset} turnstileSiteKey={null} />
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

async function mount(mode: AuthMode | "profile") {
  await act(async () => root.render(
    <HubContext.Provider value={{ api, hostMode: "web" }}>
      {mode === "profile" ? <Profile player={player} onFriends={() => {}} /> : <Account initial={mode} />}
    </HubContext.Provider>,
  ));
}

function input(name: string) {
  return container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
}

async function fill(name: string, value: string) {
  await act(async () => {
    const el = input(name);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!;
  await act(async () => button.click());
}

function expectPost(route: string, body: object) {
  expect(request).toHaveBeenLastCalledWith("/api/auth/" + route,
    expect.objectContaining({ method: "POST", body: JSON.stringify(body) }));
}

it("resends a verification token, verifies it and returns to sign-in", async () => {
  await mount("login");
  await fill("identifier", player.username);
  await click("Resend verification");
  await click("Resend verification");
  expectPost("resend-verification", { identifier: player.username });
  expect(input("token").value).toBe(token);
  await click("Verify email");
  expectPost("verify-email", { token });
  expect(input("identifier").value).toBe(player.username);
});

it("walks from sign-in through recovery, uses the local token and prompts for a fresh login", async () => {
  await mount("login");
  await click("Forgot password?");
  await fill("identifier", player.email);
  await click("Send reset link");
  expectPost("forgot-password", { identifier: player.email });
  expect(input("token").value).toBe(token);
  await fill("newPassword", password);
  await click("Reset password");
  expectPost("reset-password", { token, newPassword: password });
  expect(onReset).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("Sign in with your new password");
});

it("prefills a token from a reset link without automatically using it", async () => {
  await mount("reset-password");
  expect(input("token").value).toBe(token);
  expect(request).not.toHaveBeenCalled();
});

it("clears both password fields after a successful profile change", async () => {
  await mount("profile");
  await fill("currentPassword", "original-password");
  await fill("newPassword", password);
  await click("Change password");
  expectPost("change-password", { currentPassword: "original-password", newPassword: password });
  expect(input("currentPassword").value).toBe("");
  expect(input("newPassword").value).toBe("");
  expect(container.textContent).toContain("Password changed.");
});
