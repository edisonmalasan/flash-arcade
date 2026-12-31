// @vitest-environment happy-dom
import {
  DEFAULT_TITLE_CATALOG,
  type AdminGrantAuditRecord,
  type CatalogTitleSummary,
  type PlayerPublic,
} from "@flash-arcade/shared";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HubContext } from "../HubContext.js";
import { hubApi, type HubApi, type TitleGrantCapabilitiesResponse } from "../api.js";
import { AdminPanel } from "../components/AdminPanel.js";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sampleTitles: CatalogTitleSummary[] = DEFAULT_TITLE_CATALOG.map((entry) => ({
  ...entry,
  deliveryChannels: [...entry.deliveryChannels],
  desiredAvailability: "Online",
  effectiveAvailability: "Online",
  healthStatus: "ok",
  integrated: true,
  lastHealthCheckAt: null,
  adminGrantsSupported: true,
}));

const targetPlayer: PlayerPublic = {
  id: "11111111-1111-4111-8111-111111111111",
  username: "player_one",
  email: "player_one@gmail.com",
  emailVerified: true,
  role: "Player",
  banned: false,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const capsBySlug: Record<string, TitleGrantCapabilitiesResponse> = {
  "social-wars": {
    titleSlug: "social-wars",
    titleName: "Social Wars",
    integrated: true,
    adminGrants: {
      supported: true,
      endpoint: "/_fa/internal/admin-grant",
      activeSessionPolicy: "revoke_before_grant",
      requiresCharacterId: false,
      resources: [
        {
          key: "cash",
          label: "Cash",
          kind: "currency",
          mode: "add",
          minAmount: 1,
          maxAmount: 10_000_000,
          maxTotalBalance: 100_000_000,
          requiresItemId: false,
          requiresCharacterId: false,
          description: "Adds cash.",
        },
        {
          key: "level",
          label: "Player Level",
          kind: "stat",
          mode: "set",
          minAmount: 1,
          maxAmount: 99,
          maxTotalBalance: 99,
          requiresItemId: false,
          requiresCharacterId: false,
          description: "Sets the player's home map level (1-99) and syncs XP.",
        },
      ],
      excludedFields: ["xp"],
      safetyNotes: "Locked atomic JSON write.",
    },
  },
  "backyard-monsters": {
    titleSlug: "backyard-monsters",
    titleName: "Backyard Monsters",
    integrated: true,
    adminGrants: {
      supported: true,
      endpoint: "/_fa/internal/admin-grant",
      activeSessionPolicy: "revoke_before_grant",
      requiresCharacterId: false,
      resources: [
        {
          key: "shiny",
          label: "Shiny",
          kind: "currency",
          mode: "add",
          minAmount: 1,
          maxAmount: 10_000_000,
          maxTotalBalance: 100_000_000,
          requiresItemId: false,
          requiresCharacterId: false,
          description: "Adds shiny.",
        },
        {
          key: "level",
          label: "Yard Level",
          kind: "stat",
          mode: "set",
          minAmount: 1,
          maxAmount: 56,
          maxTotalBalance: 56,
          requiresItemId: false,
          requiresCharacterId: false,
          description: "Sets the main yard level (1-56) and syncs points.",
        },
      ],
      excludedFields: ["points", "basevalue"],
      safetyNotes: "Locked PostgreSQL write.",
    },
  },
};

let container: HTMLDivElement;
let root: Root;

async function render(element: ReactElement) {
  await act(async () => {
    root.render(element);
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setNativeValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

describe("AdminPanel moderation", () => {
  async function mount(adminId: string) {
    const api: HubApi = {
      ...hubApi,
      searchAdminPlayers: async () => ({ players: [targetPlayer] }),
      getTitleGrantCapabilities: async (slug) => capsBySlug[slug]!,
      listAdminGrants: async () => ({ grants: [] }),
      listAuditLogs: vi.fn(async () => ({ logs: [{
        id: "id", actorPlayerId: adminId, actorUsername: "operator", action: "player.banned",
        targetType: "player", targetId: targetPlayer.id, metadata: { reason: "Spam reports" },
        createdAt: targetPlayer.createdAt,
      }] })),
      banPlayer: vi.fn(async () => ({ player: { ...targetPlayer, banned: true } })),
      unbanPlayer: vi.fn(async () => ({ player: targetPlayer })),
      setPlayerRole: vi.fn(async (_id, role) => ({ player: { ...targetPlayer, role } })),
      revokePlayerTitleSession: vi.fn(async () => ({ ok: true as const, revoked: true })),
    };
    await render(
      <HubContext.Provider value={{ api, hostMode: "web" }}>
        <AdminPanel adminId={adminId} titles={sampleTitles.filter((title) => capsBySlug[title.slug])}
          onTitlesChanged={async () => {}} onStatus={() => {}} onError={() => {}} />
      </HubContext.Provider>,
    );
    await act(async () => container.querySelector<HTMLButtonElement>(".player-row button")!.click());
    return api;
  }

  function action(label: string) {
    return Array.from(container.querySelectorAll<HTMLButtonElement>(".moderation button"))
      .find((button) => button.textContent === label)!;
  }

  it("validates reasons, updates player status and roles, and revokes sessions independently of grant policy", async () => {
    const api = await mount("operator-id");
    const reason = container.querySelector<HTMLInputElement>(".moderation input")!;
    await act(async () => setNativeValue(reason, "  ab "));
    expect(action("Ban").disabled).toBe(true);
    await act(async () => setNativeValue(reason, " Spam reports "));
    await act(async () => action("Ban").click());
    expect(api.banPlayer).toHaveBeenCalledWith(targetPlayer.id, "Spam reports");
    expect(container.querySelector(".player-row")?.textContent).toContain("Banned");
    await act(async () => action("Unban").click());
    expect(api.unbanPlayer).toHaveBeenCalledWith(targetPlayer.id);
    expect(container.querySelector(".player-row")?.textContent).not.toContain("Banned");
    const role = container.querySelector<HTMLSelectElement>(".moderation select")!;
    await act(async () => setNativeValue(role, "Moderator"));
    await act(async () => action("Set role").click());
    expect(api.setPlayerRole).toHaveBeenCalledWith(targetPlayer.id, "Moderator");
    expect(container.querySelector(".player-row")?.textContent).toContain("Moderator");
    const title = container.querySelector<HTMLSelectElement>('[aria-label="Grant Title"]')!;
    await act(async () => setNativeValue(title, "backyard-monsters"));
    await act(async () => action("Revoke active Title Session").click());
    expect(api.revokePlayerTitleSession).toHaveBeenCalledWith(targetPlayer.id, "backyard-monsters");
    expect(container.querySelector('a[href="#audit-log"]')).toBeTruthy();
    const audit = container.querySelector("#audit-log")!;
    expect(audit.textContent).toContain("operator");
    expect(audit.textContent).toContain("Spam reports");
    expect(audit.textContent).toContain("player.banned");
    await act(async () => audit.querySelector("button")!.click());
    expect(api.listAuditLogs).toHaveBeenCalledTimes(6);
  });

  it("disables self-ban and self-demotion", async () => {
    await mount(targetPlayer.id);
    expect(action("Ban").disabled).toBe(true);
    expect(container.querySelector<HTMLSelectElement>(".moderation select")!.disabled).toBe(true);
    expect(action("Set role").disabled).toBe(true);
  });
});

describe("AdminPanel set-mode level configuration", () => {
  it("switches to level configuration UI, submits exact level, and formats receipt and audit row", async () => {
    const auditLog: AdminGrantAuditRecord[] = [];
    const submitAdminGrant = vi.fn(async (input) => {
      const record: AdminGrantAuditRecord = {
        id: "22222222-2222-4222-8222-222222222222",
        adminPlayerId: "33333333-3333-4333-8333-333333333333",
        adminUsername: "arcade_admin",
        targetPlayerId: input.targetPlayerId,
        targetUsername: "player_one",
        titleSlug: input.titleSlug,
        resourceKey: input.resourceKey,
        amount: input.amount,
        itemId: null,
        characterId: null,
        reason: input.reason,
        outcome: "succeeded",
        outcomeCode: "GRANT_APPLIED",
        outcomeMessage: `Player level set to ${input.amount}.`,
        beforeBalance: 1,
        afterBalance: input.amount,
        activeSessionRevoked: true,
        createdAt: "2026-01-01T12:00:00.000Z",
      };
      auditLog.unshift(record);
      return { grant: record, idempotentReplay: false };
    });

    const api: HubApi = {
      ...hubApi,
      listAuditLogs: async () => ({ logs: [] }),
      searchAdminPlayers: vi.fn(async () => ({ players: [targetPlayer] })),
      listAdminGrants: vi.fn(async () => ({ grants: [...auditLog] })),
      getTitleGrantCapabilities: vi.fn(async (slug) => capsBySlug[slug] ?? capsBySlug["social-wars"]!),
      submitAdminGrant,
    };

    const swFirstTitles = [
      sampleTitles.find((t) => t.slug === "social-wars")!,
      sampleTitles.find((t) => t.slug === "backyard-monsters")!,
    ];

    await render(
      <HubContext.Provider value={{ api, hostMode: "web" }}>
        <AdminPanel
          adminId="33333333-3333-4333-8333-333333333333"
          titles={swFirstTitles}
          onTitlesChanged={async () => {}}
          onStatus={() => {}}
          onError={() => {}}
        />
      </HubContext.Provider>,
    );
    await flush();

    // Select target player
    const selectPlayerBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Select",
    );
    expect(selectPlayerBtn).toBeTruthy();
    await act(async () => {
      selectPlayerBtn!.click();
    });

    // Switch resource from cash (add) to level (set)
    const resourceSelect = container.querySelector('select[aria-label="Safe Resource"]') as HTMLSelectElement;
    expect(resourceSelect).toBeTruthy();
    expect(resourceSelect.textContent).toContain("Player Level · set (1–99)");
    await act(async () => {
      setNativeValue(resourceSelect, "level");
    });

    const levelInput = container.querySelector('input[aria-label="Target Level"]') as HTMLInputElement;
    expect(levelInput).toBeTruthy();
    expect(levelInput.value).toBe("10");
    expect(levelInput.min).toBe("1");
    expect(levelInput.max).toBe("99");
    expect(container.querySelector("#grant-limits")?.textContent).toContain("Set exact value");
    expect(container.querySelector("#grant-limits")?.textContent).toContain("1–99");

    const submitBtn = container.querySelector('button[type="submit"].primary-btn') as HTMLButtonElement;
    expect(submitBtn.textContent).toBe("Set Player Level");

    // Set target level to 45 and enter audit reason
    const reasonInput = container.querySelector('input[aria-label="Grant Reason"]') as HTMLInputElement;
    await act(async () => {
      setNativeValue(levelInput, "45");
      setNativeValue(reasonInput, "Configure player level for testing");
    });
    expect(container.querySelector(".submit-line")?.textContent).toContain("Player Level → 45");

    const form = submitBtn.closest("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(submitAdminGrant).toHaveBeenCalledWith({
      targetPlayerId: targetPlayer.id,
      titleSlug: "social-wars",
      resourceKey: "level",
      amount: 45,
      itemId: null,
      characterId: null,
      reason: "Configure player level for testing",
    });

    const receipt = container.querySelector(".grant-receipt");
    expect(receipt?.textContent).toContain("Admin Level Config · succeeded");
    expect(receipt?.textContent).toContain("Player Level → 45");
    expect(receipt?.textContent).toContain("1 → 45");

    const auditTable = container.querySelector(".audit-table");
    expect(auditTable?.textContent).toContain("level → 45");
    expect(auditTable?.textContent).toContain("1 → 45");

    // Switch Title to Backyard Monsters and verify Yard Level (1-56)
    const titleSelect = container.querySelector('select[aria-label="Grant Title"]') as HTMLSelectElement;
    await act(async () => {
      setNativeValue(titleSelect, "backyard-monsters");
    });
    await flush();

    const bymResourceSelect = container.querySelector('select[aria-label="Safe Resource"]') as HTMLSelectElement;
    expect(bymResourceSelect.textContent).toContain("Yard Level · set (1–56)");
    await act(async () => {
      setNativeValue(bymResourceSelect, "level");
    });
    const bymLevelInput = container.querySelector('input[aria-label="Target Level"]') as HTMLInputElement;
    expect(bymLevelInput.max).toBe("56");
    expect(container.querySelector('button[type="submit"].primary-btn')?.textContent).toBe("Set Yard Level");
  });
});
