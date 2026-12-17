import type {
  ActivityLogEntry,
  DashboardData,
  PublicationRecord,
  Track,
} from "@shared/dashboard";

export const REFRESH_INTERVAL_MS = 3_000;
export const STALE_AFTER_SECONDS = 90;
export const LAN_URL =
  typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8791";

export type LrcLine = {
  index: number;
  timeSec: number | null;
  tag: string | null;
  text: string;
  isRtl: boolean;
  raw: string;
};

export type BadgeTone = "green" | "blue" | "yellow" | "red" | "grey";

const LRC_LINE_RE = /^\s*\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)$/;
const ARABIC_SCRIPT_RE =
  /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

export function count(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? new Intl.NumberFormat("en-CA").format(value)
    : "—";
}

export function formatGiB(mib: number | null | undefined): string {
  if (typeof mib !== "number" || !Number.isFinite(mib)) return "—";
  return `${(mib / 1024).toFixed(2)} GB`;
}

export function humanize(value?: string | null): string {
  if (!value?.trim()) return "Unknown";
  return value.replace(/[_-]+/g, " ").replace(/^\w/, s => s.toUpperCase());
}

export function isArabicText(text: string): boolean {
  return ARABIC_SCRIPT_RE.test(text || "");
}

export function parseLrc(content: string): LrcLine[] {
  const lines = (content || "").replace(/\r\n/g, "\n").split("\n");
  const parsed: LrcLine[] = [];
  lines.forEach((raw, idx) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const m = LRC_LINE_RE.exec(trimmed);
    if (m) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      const fracRaw = m[3] || "0";
      const frac =
        fracRaw.length === 1
          ? Number(fracRaw) / 10
          : fracRaw.length === 2
            ? Number(fracRaw) / 100
            : Number(fracRaw) / 1000;
      const timeSec = min * 60 + sec + frac;
      const text = (m[4] || "").trim();
      parsed.push({
        index: idx,
        timeSec,
        tag: `[${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}${m[3] ? "." + m[3] : ""}]`,
        text,
        isRtl: isArabicText(text),
        raw: trimmed,
      });
    } else {
      parsed.push({
        index: idx,
        timeSec: null,
        tag: null,
        text: trimmed,
        isRtl: isArabicText(trimmed),
        raw: trimmed,
      });
    }
  });
  return parsed;
}

export function activeLrcIndex(lines: LrcLine[], currentTime: number): number {
  if (!Number.isFinite(currentTime) || currentTime < 0) return -1;
  let active = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].timeSec;
    if (t != null && t <= currentTime + 0.15) {
      active = i;
    }
  }
  return active;
}

export function formatLrcTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const hundredths = Math.floor((safe - Math.floor(safe)) * 100);
  return `[${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(hundredths).padStart(2, "0")}]`;
}

export function statusToken(state?: string | null): {
  label: string;
  tone: BadgeTone;
} {
  const raw = (state || "").trim().toLowerCase();
  if (!raw || raw === "unknown") return { label: "[UNKNOWN]", tone: "grey" };
  if (raw === "running") return { label: "[RUNNING]", tone: "green" };
  if (raw === "active" || raw === "healthy" || raw === "enabled" || raw === "ok")
    return { label: "[ACTIVE]", tone: "green" };
  if (raw === "processing" || raw === "activating" || raw === "worker_running")
    return { label: "[PROCESSING]", tone: "blue" };
  if (raw === "idle" || raw === "inactive" || raw === "waiting")
    return { label: "[IDLE]", tone: "yellow" };
  if (raw === "deferred" || raw === "deferred_resource_conflict")
    return { label: "[DEFERRED]", tone: "yellow" };
  if (raw === "disabled" || raw === "static")
    return { label: "[DISABLED]", tone: "grey" };
  if (
    raw === "review" ||
    raw === "staged_review_required" ||
    raw === "review_required"
  )
    return { label: "[REVIEW]", tone: "yellow" };
  if (raw === "approved") return { label: "[APPROVED]", tone: "green" };
  if (raw === "published" || raw === "written" || raw === "completed")
    return { label: "[PUBLISHED]", tone: "green" };
  if (raw === "publication_failed") return { label: "[PUBLICATION FAILED]", tone: "red" };
  if (raw === "awaiting_publication") return { label: "[AWAITING PUBLICATION]", tone: "yellow" };
  if (raw === "source_unavailable") return { label: "[SOURCE UNAVAILABLE]", tone: "grey" };
  if (raw === "rejected" || raw === "rejected_instrumental")
    return { label: "[REJECTED]", tone: "red" };
  if (
    raw.includes("fail") ||
    raw.includes("error") ||
    raw === "down" ||
    raw === "unhealthy" ||
    raw === "timeout"
  )
    return { label: "[FAILED]", tone: "red" };
  if (raw === "rolled_back") return { label: "[ROLLED BACK]", tone: "yellow" };
  if (raw === "blocked") return { label: "[BLOCKED]", tone: "red" };
  if (raw === "dry_run") return { label: "[DRY RUN]", tone: "blue" };
  return { label: `[${raw.replace(/[_-]+/g, " ").toUpperCase()}]`, tone: "grey" };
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

export function formatClockShort(
  value: number | string | null | undefined,
  timezone = "America/Edmonton"
): string {
  const ts =
    typeof value === "number"
      ? value
      : value
        ? Date.parse(value)
        : Number.NaN;
  if (!Number.isFinite(ts)) return "--:--:--";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZone: timezone,
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(11, 19);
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
  return tracks.filter(track => {
    const statusMatch =
      status === "all" ||
      track.state === status ||
      track.review_state === status;
    return (
      statusMatch &&
      (!needle ||
        [
          track.title,
          track.artist,
          track.id,
          track.language,
          track.method,
          track.source,
          track.review_state,
        ].some(value => value?.toLocaleLowerCase().includes(needle)))
    );
  });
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
  const validSystemResources = (field: unknown) => {
    if (field === null) return true;
    if (!field || typeof field !== "object" || Array.isArray(field))
      return false;
    const resources = field as Record<string, unknown>;
    return [
      "cpu_percent",
      "ram_used_mib",
      "ram_total_mib",
      "ram_used_percent",
    ].every(key => {
      const val = resources[key];
      return (
        val === null ||
        val === undefined ||
        (typeof val === "number" && Number.isFinite(val))
      );
    });
  };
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
  const validPub = (row: unknown): row is PublicationRecord => {
    if (!row || typeof row !== "object") return false;
    const p = row as Record<string, unknown>;
    return typeof p.id === "string" && typeof p.status === "string";
  };
  const validLog = (row: unknown): row is ActivityLogEntry => {
    if (!row || typeof row !== "object") return false;
    const e = row as Record<string, unknown>;
    return (
      typeof e.id === "string" &&
      typeof e.severity === "string" &&
      typeof e.event === "string"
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
    (data.system_resources !== undefined &&
      !validSystemResources(data.system_resources)) ||
    (data.publications !== undefined &&
      (!Array.isArray(data.publications) ||
        !(data.publications as unknown[]).every(validPub))) ||
    (data.activity_log !== undefined &&
      (!Array.isArray(data.activity_log) ||
        !(data.activity_log as unknown[]).every(validLog))) ||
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
