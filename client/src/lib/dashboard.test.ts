import { describe, expect, it } from "vitest";
import type { Track } from "../../../shared/dashboard";
import {
  activeLrcIndex,
  artifactUrl,
  count,
  duration,
  filterTracks,
  formatDate,
  formatLrcTimestamp,
  freshness,
  humanize,
  isArabicText,
  isFlagged,
  pageTracks,
  parseDashboard,
  parseLrc,
  scheduleRange,
  statusToken,
} from "./dashboard";

const track = (overrides: Partial<Track> = {}): Track => ({
  id: "id-1",
  title: "A song",
  artist: "An artist",
  state: "pending",
  source: "current-wrapper",
  ...overrides,
});

describe("unknown values are not zero", () => {
  it("distinguishes zero from null, missing and malformed counts", () => {
    expect(count(0)).toBe("0");
    expect(count(null)).toBe("—");
    expect(count(undefined)).toBe("—");
    expect(count(NaN)).toBe("—");
    expect(count(Infinity)).toBe("—");
    expect(count(12345)).toBe("12,345");
  });
  it("preserves recorded zero duration and declines invalid durations", () => {
    expect(duration(0)).toBe("0:00");
    expect(duration(125)).toBe("2:05");
    expect(duration(undefined)).toBe("Not recorded");
    expect(duration(null)).toBe("Not recorded");
    expect(duration(-1)).toBe("Not recorded");
    expect(duration(NaN)).toBe("Not recorded");
  });
  it("uses explicit unknown or missing labels", () => {
    expect(humanize(null)).toBe("Unknown");
    expect(humanize("staged_review")).toBe("Staged review");
    expect(formatDate(null)).toBe("Not recorded");
    expect(formatDate("not-a-date")).toBe("Not recorded");
    expect(formatDate("2026-12-15T10:00:00Z")).toContain("2026");
    expect(formatDate("2026-12-15T10:00:00Z", "Invalid/Timezone")).toBe(
      "2026-12-15T10:00:00.000Z"
    );
  });
});

describe("LRC synchronization and Arabic RTL support", () => {
  it("parses LRC timestamps and detects Arabic RTL lines", () => {
    const lines = parseLrc("[00:03.51] يحيولي دت لمسان\n[01:05.20] Hello world\n");
    expect(lines).toHaveLength(2);
    expect(lines[0].timeSec).toBeCloseTo(3.51, 2);
    expect(lines[0].isRtl).toBe(true);
    expect(lines[1].timeSec).toBeCloseTo(65.2, 2);
    expect(lines[1].isRtl).toBe(false);
    expect(activeLrcIndex(lines, 1.0)).toBe(-1);
    expect(activeLrcIndex(lines, 4.0)).toBe(0);
    expect(activeLrcIndex(lines, 70.0)).toBe(1);
    expect(formatLrcTimestamp(65.25)).toBe("[01:05.25]");
    expect(isArabicText("موسيقى")).toBe(true);
    expect(isArabicText("Bryan Adams")).toBe(false);
  });

  it("maps service and review states to exact Linux terminal status tokens", () => {
    expect(statusToken("running")).toEqual({ label: "[RUNNING]", tone: "green" });
    expect(statusToken("active")).toEqual({ label: "[ACTIVE]", tone: "green" });
    expect(statusToken("idle")).toEqual({ label: "[IDLE]", tone: "yellow" });
    expect(statusToken("processing")).toEqual({ label: "[PROCESSING]", tone: "blue" });
    expect(statusToken("deferred")).toEqual({ label: "[DEFERRED]", tone: "yellow" });
    expect(statusToken("failed")).toEqual({ label: "[FAILED]", tone: "red" });
    expect(statusToken("disabled")).toEqual({ label: "[DISABLED]", tone: "grey" });
    expect(statusToken("staged_review_required")).toEqual({ label: "[REVIEW]", tone: "yellow" });
    expect(statusToken("approved")).toEqual({ label: "[APPROVED]", tone: "green" });
    expect(statusToken("rejected")).toEqual({ label: "[REJECTED]", tone: "red" });
    expect(statusToken("published")).toEqual({ label: "[PUBLISHED]", tone: "green" });
    expect(statusToken("awaiting_publication")).toEqual({ label: "[AWAITING PUBLICATION]", tone: "yellow" });
    expect(statusToken("publication_failed")).toEqual({ label: "[PUBLICATION FAILED]", tone: "red" });
    expect(statusToken("source_unavailable")).toEqual({ label: "[SOURCE UNAVAILABLE]", tone: "grey" });
  });
});

describe("collection freshness", () => {
  const collected = "2026-12-15T10:00:00.000Z";
  const timestamp = Date.parse(collected);
  it("becomes stale only when the source age exceeds 90 seconds", () => {
    expect(freshness(collected, timestamp + 90_000).stale).toBe(false);
    expect(freshness(collected, timestamp + 90_001).stale).toBe(true);
    expect(freshness(collected, timestamp + 91_000)).toMatchObject({
      stale: true,
      ageSeconds: 91,
      label: "Collected 1m 31s ago",
    });
  });
});

describe("read-only artifact URLs", () => {
  it("requires both live transport and explicit artifact availability", () => {
    const available = track({
      artifact_available: true,
      artifact_id: "opaque-token",
    });
    expect(artifactUrl(available, "live")).toBe("/api/artifacts/opaque-token");
    expect(artifactUrl(available, "snapshot")).toBeNull();
  });
});

describe("track searching and paging", () => {
  const tracks = [
    track(),
    track({
      id: "id-2",
      title: "NIGHT",
      artist: "Other",
      state: "staged_review_required",
      review_state: "approved",
      language: "fr",
      method: "whisper",
    }),
  ];
  it("searches across title, artist, ID, method, language, source and review state", () => {
    for (const query of ["night", " OTHER ", "id-2", "fr", "WHISPER", "approved"])
      expect(filterTracks(tracks, query, "all").map(item => item.id)).toEqual([
        "id-2",
      ]);
    expect(filterTracks(tracks, "", "approved")).toHaveLength(1);
  });
  it("clamps pages when refreshed data shrinks", () => {
    expect(pageTracks([1, 2, 3, 4, 5], 2, 2)).toEqual({
      page: 2,
      pages: 3,
      items: [3, 4],
    });
    expect(pageTracks([], 10, 8)).toEqual({ page: 1, pages: 1, items: [] });
  });
});

describe("review classification and schedule rail", () => {
  it("includes explicit review statuses and quality signals", () => {
    expect(isFlagged(track({ state: "staged_review" }))).toBe(true);
    expect(isFlagged(track({ signals: ["low coverage"] }))).toBe(true);
    expect(isFlagged(track({ state: "completed" }))).toBe(false);
  });
  it("positions the 00:00-06:00 Edmonton window on a 24-hour rail", () => {
    expect(scheduleRange("00:00", "06:00")).toEqual({ left: 0, width: 25 });
    expect(scheduleRange("07:00", "03:00")).toBeNull();
  });
});

describe("status response boundary", () => {
  const envelope = {
    transport: "snapshot",
    collected_utc: "2026-12-15T10:00:00Z",
    service: {},
    schedule: {},
    counts: {},
    last_run: {},
    lrclib: {},
    policy: {},
    pending: [],
    ledger: [],
    history: [],
    health: [],
    warnings: [],
  };
  it("rejects invalid and malformed envelopes", () => {
    expect(() => parseDashboard(null)).toThrow();
    expect(() => parseDashboard({ ...envelope, transport: "fake" })).toThrow();
    expect(() =>
      parseDashboard({ ...envelope, system_resources: { cpu_percent: "busy" } })
    ).toThrow(/malformed/);
  });
  it("accepts extended publications and activity_log fields", () => {
    const parsed = parseDashboard({
      ...envelope,
      publications: [{ id: "pub_1", status: "written", track_id: "t1", timestamp_utc: "2026-12-16T00:00:00Z" }],
      activity_log: [{ id: "log_1", timestamp_utc: "2026-12-16T00:00:00Z", severity: "DONE", service: "ai-worker", event: "finished" }],
    });
    expect(parsed.publications).toHaveLength(1);
    expect(parsed.activity_log).toHaveLength(1);
  });
});
