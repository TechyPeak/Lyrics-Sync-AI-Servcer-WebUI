import type { DashboardData, Track } from "@shared/dashboard";

export const REFRESH_INTERVAL_MS = 15_000;
export const STALE_AFTER_SECONDS = 90;
export const LAN_URL = "http://192.168.1.200:8791";

export function count(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? new Intl.NumberFormat("en-CA").format(value)
    : "—";
}

export function humanize(value?: string | null): string {
  if (!value?.trim()) return "Unknown";
  return value.replace(/[_-]+/g, " ").replace(/^\w/, s => s.toUpperCase());
}

export function formatDate(
  value?: string | null,
  timezone = "America/Edmonton"
): string {
  if (!value || !Number.isFinite(Date.parse(value))) return "Not recorded";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZone: timezone,
      timeZoneName: "short",
    }).format(new Date(value));
  } catch {
    return new Date(value).toISOString();
  }
}

export function duration(value?: number | null): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    return "Not recorded";
  const seconds = Math.round(value);
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export function freshness(collected: string | null | undefined, now: number) {
  const timestamp = collected ? Date.parse(collected) : NaN;
  if (!Number.isFinite(timestamp))
    return { stale: true, ageSeconds: null, label: "Collection time unknown" };
  const ageSeconds = Math.floor((now - timestamp) / 1000);
  if (ageSeconds < -60)
    return { stale: true, ageSeconds, label: "Collection clock is ahead" };
  const age = Math.max(0, ageSeconds);
  const elapsed =
    age < 60
      ? `${age}s`
      : age < 3600
        ? `${Math.floor(age / 60)}m ${age % 60}s`
        : `${Math.floor(age / 3600)}h ${Math.floor((age % 3600) / 60)}m`;
  return {
    stale: now - timestamp > STALE_AFTER_SECONDS * 1000,
    ageSeconds: age,
    label: `Collected ${elapsed} ago`,
  };
}

export function isFlagged(track: Track): boolean {
  return (
    /review|flag|uncertain/i.test(track.state) ||
    Boolean(
      track.signals?.length ||
        track.phrase_hits?.length ||
        track.manual_checks?.length
    )
  );
}

export function filterTracks<T extends Track>(
  tracks: T[],
  query: string,
  status: string
): T[] {
  const needle = query.trim().toLocaleLowerCase();
  return tracks.filter(
    track =>
      (status === "all" || track.state === status) &&
      (!needle ||
        [
          track.title,
          track.artist,
          track.id,
          track.language,
          track.method,
          track.source,
        ].some(value => value?.toLocaleLowerCase().includes(needle)))
  );
}

export function artifactUrl(
  track: Track,
  transport: DashboardData["transport"]
): string | null {
  return transport === "live" &&
    track.artifact_available === true &&
    Boolean(track.artifact_id)
    ? `/api/artifacts/${encodeURIComponent(track.artifact_id!)}`
    : null;
}

export function pageTracks<T>(
  items: T[],
  requestedPage: number,
  pageSize: number
) {
  const size =
    Number.isFinite(pageSize) && pageSize >= 1 ? Math.floor(pageSize) : 8;
  const requested = Number.isFinite(requestedPage)
    ? Math.floor(requestedPage)
    : 1;
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(Math.max(1, requested), pages);
  return { page, pages, items: items.slice((page - 1) * size, page * size) };
}

export function scheduleRange(start: string, end: string) {
  const minutes = (value: string) => {
    const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value || "");
    if (!match) return NaN;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    return hour <= 24 && minute < 60 && (hour !== 24 || minute === 0)
      ? hour * 60 + minute
      : NaN;
  };
  const from = minutes(start);
  const to = minutes(end);
  return Number.isFinite(from) && Number.isFinite(to) && to > from
    ? { left: (from / 1440) * 100, width: ((to - from) / 1440) * 100 }
    : null;
}

export function parseDashboard(value: unknown): DashboardData {
  if (!value || typeof value !== "object")
    throw new Error("The status endpoint returned an invalid response.");
  const data = value as Record<string, unknown>;
  const objects = [
    "service",
    "schedule",
    "counts",
    "last_run",
    "lrclib",
    "policy",
  ];
  const arrays = ["pending", "ledger", "history", "health", "warnings"];
  const stringList = (field: unknown) =>
    field == null ||
    (Array.isArray(field) && field.every(item => typeof item === "string"));
  const validTrack = (row: unknown) => {
    if (!row || typeof row !== "object") return false;
    const track = row as Record<string, unknown>;
    return (
      ["id", "title", "artist", "state", "source"].every(
        key => typeof track[key] === "string"
      ) &&
      ["signals", "phrase_hits", "manual_checks"].every(key =>
        stringList(track[key])
      )
    );
  };
  if (
    (data.transport !== "live" && data.transport !== "snapshot") ||
    typeof data.collected_utc !== "string" ||
    objects.some(
      key =>
        !data[key] || typeof data[key] !== "object" || Array.isArray(data[key])
    ) ||
    arrays.some(key => !Array.isArray(data[key]))
  ) {
    throw new Error(
      "The status response is incomplete. No missing values have been replaced with zero."
    );
  }
  if (
    ["pending", "ledger", "history"].some(
      key => !(data[key] as unknown[]).every(validTrack)
    ) ||
    !(data.health as unknown[]).every(
      row =>
        row &&
        typeof row === "object" &&
        ["name", "state", "detail"].every(
          key => typeof (row as Record<string, unknown>)[key] === "string"
        )
    ) ||
    !stringList(data.warnings) ||
    !stringList((data.policy as Record<string, unknown>).manual_checks) ||
    !stringList((data.policy as Record<string, unknown>).escalation)
  ) {
    throw new Error(
      "The status source contains malformed report rows. The previous collection is retained, if available."
    );
  }
  return value as DashboardData;
}
