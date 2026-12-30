import type { CatalogTitleSummary, DeliveryChannel, PlayerRole } from "@flash-arcade/shared";

export function canPlayerLaunchTitle(title: CatalogTitleSummary, role?: PlayerRole): boolean {
  if (title.wave === "deferred" || !title.deliveryChannels.length) return false;
  if (title.effectiveAvailability === "Online") return true;
  return title.desiredAvailability === "Maintenance" && (role === "Admin" || role === "Moderator");
}

export function selectPreferredChannel(title: CatalogTitleSummary): DeliveryChannel {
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

export function featuredTitle(titles: readonly CatalogTitleSummary[], selectedSlug?: string) {
  const online = (t: CatalogTitleSummary) =>
    t.effectiveAvailability === "Online" && canPlayerLaunchTitle(t);
  return (
    titles.find((t) => t.slug === selectedSlug) ??
    titles.find((t) => online(t) && t.deliveryChannels.includes("Web")) ??
    titles.find(online) ??
    titles[0]
  );
}
