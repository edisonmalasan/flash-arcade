/// <reference types="vite/client" />
import manifest from "../artwork.json";

const files = import.meta.glob<string>("../assets-cache/*.{jpg,jpeg,webp,png}", {
  eager: true,
  import: "default",
  query: "?url",
});

interface ImageFile {
  sha256: string;
  url: string;
  width: number;
  height: number;
}
interface Artwork {
  cover: ImageFile;
  scene?: ImageFile;
}

export function titleArtwork(slug: string, featured = false, available = files) {
  const entry: Artwork | undefined = Object.hasOwn(manifest, slug)
    ? manifest[slug as keyof typeof manifest]
    : undefined;
  if (!entry) return;
  function resolve(asset: ImageFile, scene: boolean) {
    const extension = asset.url.substring(asset.url.lastIndexOf("."));
    const src = available["../assets-cache/" + asset.sha256 + extension];
    if (src) return { src, scene, width: asset.width, height: asset.height };
  }
  return (featured && entry.scene && resolve(entry.scene, true)) || resolve(entry.cover, false);
}
