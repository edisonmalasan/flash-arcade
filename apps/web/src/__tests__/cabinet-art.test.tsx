import { DEFAULT_TITLE_CATALOG } from "@flash-arcade/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CabinetArt } from "../components/CabinetArt.js";

it("gives each catalog Title a distinct self-contained marquee", () => {
  const fallback = renderToStaticMarkup(<CabinetArt slug="unknown-title" />);
  const art = DEFAULT_TITLE_CATALOG.map(({ slug }) => {
    const svg = renderToStaticMarkup(<CabinetArt slug={slug} />);
    expect(svg, slug).not.toBe(fallback);
    expect(svg).toContain('viewBox="0 0 256 128"');
    expect(svg).not.toMatch(/<image|href=|url\(/);
    return svg;
  });
  expect(new Set(art).size).toBe(DEFAULT_TITLE_CATALOG.length);
});
