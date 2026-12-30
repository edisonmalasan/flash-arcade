import { useState, type ReactNode } from "react";
import { titleArtwork } from "../artwork.js";

// A failed wide shot can still fall back to the verified cover. Never substitute unrelated art.
export function TitleImage({
  slug,
  large = false,
  priority = false,
  fill = false,
  fallback,
}: {
  slug: string;
  large?: boolean;
  priority?: boolean;
  fill?: boolean;
  fallback?: ReactNode;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const shot = titleArtwork(slug, large);
  const art = shot?.scene && failed.includes(shot.src) ? titleArtwork(slug) : shot;
  if (!art || failed.includes(art.src)) {
    const initials = slug
      .split("-")
      .slice(0, 3)
      .map((word) => word[0])
      .join("")
      .toUpperCase();
    return (
      fallback ?? (
        <span aria-hidden="true" className="title-monogram">
          <b>{initials}</b>
        </span>
      )
    );
  }
  return (
    <img
      alt=""
      draggable={false}
      src={art.src}
      data-scene={art.scene}
      fetchPriority={priority ? "high" : large ? "low" : "auto"}
      style={
        fill ? undefined : { maxWidth: Math.floor(art.width / 2), maxHeight: Math.floor(art.height / 2) }
      }
      onError={() => setFailed((prev) => [...prev, art.src])}
    />
  );
}
