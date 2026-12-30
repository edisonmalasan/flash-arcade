import { DEFAULT_TITLE_CATALOG } from "@flash-arcade/shared";
import { expect, it } from "vitest";
import manifest from "../../artwork.json";
import { titleArtwork } from "../artwork.js";

it("only declares pinned artwork for known Titles, with source and intrinsic dimensions", () => {
  const slugs = DEFAULT_TITLE_CATALOG.map((t) => t.slug);
  for (const [slug, art] of Object.entries(manifest)) {
    expect(slugs).toContain(slug);
    for (const image of Object.values(art)) {
      expect(new URL(image.source).protocol).toBe("https:");
      expect(new URL(image.url).protocol).toBe("https:");
      expect(image.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(Math.min(image.width, image.height)).toBeGreaterThanOrEqual(300);
    }
  }
});

it("uses a scene only for the spotlight, falling back to the cover and finally text", () => {
  const slug = "empires-and-allies";
  const { cover, scene } = manifest[slug];
  const available = { ["../assets-cache/" + cover.sha256 + ".jpg"]: "/cover.jpg" };
  expect(titleArtwork(slug, true, {})).toBeUndefined();
  expect(titleArtwork("neon-nights-club")).toBeUndefined();
  expect(titleArtwork("constructor")).toBeUndefined();
  expect(titleArtwork(slug, true, available)).toMatchObject({ src: "/cover.jpg", scene: false });
  available["../assets-cache/" + scene.sha256 + ".jpg"] = "/scene.jpg";
  expect(titleArtwork(slug, false, available)?.src).toBe("/cover.jpg");
  expect(titleArtwork(slug, true, available)).toMatchObject({
    src: "/scene.jpg",
    scene: true,
    width: 1920,
    height: 960,
  });
});
