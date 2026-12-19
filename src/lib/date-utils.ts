export function parseTimestampMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Computes elapsed minutes between an observation timestamp and a reference clock.
 * Clamps negative drift (e.g. slight client clock skew) to 0.
 */
export function getElapsedMinutes(
  observedAtIso: string | null | undefined,
  referenceIso: string | number = Date.now()
): number | null {
  const observedMs = parseTimestampMs(observedAtIso);
  if (observedMs === null) return null;

  const refMs =
    typeof referenceIso === "number"
      ? referenceIso
      : parseTimestampMs(referenceIso);
  if (refMs === null) return null;

  return Math.max(0, Math.round((refMs - observedMs) / 60000));
}

export function formatRelativeMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || Number.isNaN(minutes)) {
    return "Unknown";
  }
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${Math.round(minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  const rem = Math.round(minutes % 60);
  if (hours < 24) {
    return rem > 0 ? `${hours}h ${rem}m ago` : `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h ago`;
}

export function formatTimestamp(
  iso: string | null | undefined,
  timeFormat: "12h" | "24h" = "24h"
): string {
  if (!iso) return "Unavailable";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: timeFormat === "12h",
  });
}
