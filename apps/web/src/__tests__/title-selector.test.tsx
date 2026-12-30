import { DEFAULT_TITLE_CATALOG, type CatalogTitleSummary } from "@flash-arcade/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TitleSelector } from "../components/TitleSelector.js";
import { AvailabilityBoard } from "../components/AvailabilityBoard.js";

const titles: CatalogTitleSummary[] = DEFAULT_TITLE_CATALOG.map((title) => ({
  ...title,
  integrated: false,
  healthStatus: "unknown",
  lastHealthCheckAt: null,
  adminGrantsSupported: false,
  effectiveAvailability: "Offline",
  desiredAvailability: "Online",
}));

it("keeps one keyboard stop on the active portrait and names the text-only Title", () => {
  const index = titles.findIndex((title) => title.slug === "neon-nights-club");
  const html = renderToStaticMarkup(
    <TitleSelector titles={titles} index={index} busy={false} select={() => {}} />,
  );
  expect(html.match(/class="portrait"/g)).toHaveLength(5);
  expect(html.match(/tabindex="0"/gi)).toHaveLength(1);
  expect(html).toContain('aria-label="Select 13 Neon Nights Club"');
  expect(html).toContain("<strong>Neon Nights Club</strong>");
  expect(html).toContain('aria-hidden="false">Neon Nights Club</span>');
  expect(html).not.toContain("Select 01 ");
});

it("shows effective availability separately from the requested state during an update", () => {
  const html = renderToStaticMarkup(
    <AvailabilityBoard
      titles={titles}
      updating
      onChange={() => {}}
      onRefresh={() => {}}
      onHistory={() => {}}
    />,
  );
  expect(html).toContain('aria-label="Desired availability for Empires &amp; Allies"');
  expect(html).toContain('class="pill status-offline">Offline');
  expect(html).toContain("Requested Online");
  expect(html).toContain('disabled="" aria-pressed="true">Online');
});
