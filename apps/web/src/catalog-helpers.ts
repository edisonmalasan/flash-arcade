import type { CatalogTitleSummary, DeliveryChannel, PlayerRole } from "@flash-arcade/shared";

export function canPlayerLaunchTitle(title: CatalogTitleSummary, role?: PlayerRole): boolean {
  if (title.wave === "deferred" || !title.deliveryChannels.length) return false;
  if (title.effectiveAvailability === "Online") return true;
  return title.desiredAvailability === "Maintenance" && (role === "Admin" || role === "Moderator");
}

export function selectPreferredChannel(
  title: CatalogTitleSummary,
  preferred: DeliveryChannel = "Web",
): DeliveryChannel {
  if (title.deliveryChannels.includes(preferred)) return preferred;
  if (title.deliveryChannels.includes("Web")) return "Web";
  if (title.deliveryChannels.includes("Desktop")) return "Desktop";
  return title.deliveryChannels[0] ?? "Desktop";
}

export function filterCatalogTitles(
  titles: readonly CatalogTitleSummary[],
  channelFilter: "All" | DeliveryChannel,
  query = "",
): CatalogTitleSummary[] {
  const search = query.trim().toLowerCase();
  return titles.filter(
    (t) =>
      (channelFilter === "All" || t.deliveryChannels.includes(channelFilter)) &&
      (t.name.toLowerCase().includes(search) || t.slug.includes(search)),
  );
}

export function featuredTitle(
  titles: readonly CatalogTitleSummary[],
  selectedSlug?: string,
  preferred: DeliveryChannel = "Web",
) {
  const online = (t: CatalogTitleSummary) => t.effectiveAvailability === "Online" && canPlayerLaunchTitle(t);
  return (
    titles.find((t) => t.slug === selectedSlug) ??
    titles.find((t) => online(t) && t.deliveryChannels.includes(preferred)) ??
    titles.find(online) ??
    titles[0]
  );
}

const PORTRAIT_COLUMNS = 4;
export const ROSTER_SIZE = PORTRAIT_COLUMNS * 2;

export function cabinetNumber(index: number) {
  return String(index + 1).padStart(2, "0");
}

// A step across the end of the roster keeps travelling in the same direction.
export function stageDirection(from: number, to: number, count: number) {
  if (count > 2 && Math.abs(to - from) === count - 1) return to === 0 ? "next" : "prev";
  return to > from ? "next" : "prev";
}

// Keep the roster, rail and catalog on the same stable numbering, even on a partial last page.
export function rosterPosition(index: number, count: number) {
  const slot = index % ROSTER_SIZE;
  const start = index - slot;
  return {
    start,
    end: Math.min(count, start + ROSTER_SIZE),
    column: slot % PORTRAIT_COLUMNS,
    row: Math.floor(slot / PORTRAIT_COLUMNS),
  };
}

// Arrow keys stay in the current column unless the last row has fewer portraits.
export function verticalStep(index: number, count: number, down: boolean) {
  const { row, end } = rosterPosition(index, count);
  if (down) return row === 0 ? Math.min(PORTRAIT_COLUMNS, end - 1 - index) : 0;
  return row === 1 ? -PORTRAIT_COLUMNS : 0;
}

export function swipeStep(dx: number, dy: number, velocity: number) {
  if (Math.abs(dx) < Math.max(12, Math.abs(dy) * 1.5)) return 0;
  // A quick reversal just before lifting cancels a long swipe.
  const speed = velocity * Math.sign(dx);
  if (speed < -0.5 || (Math.abs(dx) < 48 && speed < 0.5)) return 0;
  return dx < 0 ? 1 : -1;
}
