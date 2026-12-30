import { DEFAULT_TITLE_CATALOG } from "@flash-arcade/shared";
import { cabinetNumber } from "../catalog-helpers.js";

// Two seven-segment digits on the cabinet selector. These are controls, independent of the artwork.
const segments = [
  "M36 12h56",
  "M100 20v36",
  "M100 72v36",
  "M36 116h56",
  "M28 72v36",
  "M28 20v36",
  "M36 64h56",
];
const digits = ["012345", "12", "01643", "01623", "5612", "05623", "056234", "012", "0123456", "012356"];

export function CabinetArt({
  slug,
  index = DEFAULT_TITLE_CATALOG.findIndex((t) => t.slug === slug),
}: {
  slug: string;
  index?: number;
}) {
  if (index < 0) return null;
  const number = cabinetNumber(index);
  return (
    <svg
      className="dial"
      aria-hidden="true"
      viewBox="0 0 256 128"
      width="32"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="15"
    >
      {[...number].map((digit, i) => (
        <g key={i} transform={`translate(${128 * i} 0)`}>
          {segments.map((path, part) => (
            <path key={part} d={path} opacity={digits[Number(digit)].includes(String(part)) ? 1 : 0.12} />
          ))}
        </g>
      ))}
    </svg>
  );
}
