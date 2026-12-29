import type { CatalogTitleSummary, DeliveryChannel, PlayerRole } from "@flash-arcade/shared";

export function canPlayerLaunchTitle(
  title: CatalogTitleSummary,
  role?: PlayerRole,
): boolean {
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
): CatalogTitleSummary[] {
  if (channelFilter === "All") return [...titles];
  return titles.filter((t) => t.deliveryChannels.includes(channelFilter));
}
