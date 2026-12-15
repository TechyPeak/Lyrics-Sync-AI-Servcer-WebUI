import { describe, expect, it } from "vitest";
import type { Track } from "../../../shared/dashboard";
import {
  artifactUrl,
  count,
  duration,
  filterTracks,
  formatDate,
  freshness,
  humanize,
  isFlagged,
  pageTracks,
  parseDashboard,
  scheduleRange,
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
  it("does not reset freshness to request time for a saved snapshot", () => {
    expect(freshness(collected, timestamp + 7_200_000)).toMatchObject({
      stale: true,
      ageSeconds: 7200,
      label: "Collected 2h 0m ago",
    });
  });
  it("does not label invalid dates or a substantially future clock fresh", () => {
    expect(freshness(null, timestamp)).toMatchObject({
      stale: true,
      ageSeconds: null,
    });
    expect(freshness("invalid", timestamp).stale).toBe(true);
    expect(freshness(collected, timestamp - 120_000)).toMatchObject({
      stale: true,
      label: "Collection clock is ahead",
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
    expect(
      artifactUrl(track({ artifact_id: "opaque-token" }), "live")
    ).toBeNull();
    expect(
      artifactUrl(
        track({ artifact_available: false, artifact_id: "opaque-token" }),
        "live"
      )
    ).toBeNull();
    expect(artifactUrl(track({ artifact_available: true }), "live")).toBeNull();
  });
  it("encodes the opaque identifier rather than constructing a filesystem path", () => {
    expect(
      artifactUrl(
        track({ artifact_available: true, artifact_id: "a/b?c#d" }),
        "live"
      )
    ).toBe("/api/artifacts/a%2Fb%3Fc%23d");
  });
});

describe("track searching and paging", () => {
  const tracks = [
    track(),
    track({
      id: "id-2",
      title: "NIGHT",
      artist: "Other",
      state: "staged_review",
      language: "fr",
      method: "whisper",
    }),
  ];
  it("searches case-insensitively across title, artist, ID, method, language and source", () => {
    for (const query of ["night", " OTHER ", "id-2", "fr", "WHISPER"])
      expect(filterTracks(tracks, query, "all").map(item => item.id)).toEqual([
        "id-2",
      ]);
    expect(filterTracks(tracks, "wrapper", "all")).toHaveLength(2);
  });
  it("combines status and search and does not merge statuses", () => {
    expect(filterTracks(tracks, "night", "pending")).toHaveLength(0);
    expect(filterTracks(tracks, "night", "staged_review")).toHaveLength(1);
  });
  it("preserves provenance fields and leaves the source unchanged", () => {
    const original = [{ ...tracks[0], provenance: "Historical pilot" }];
    expect(filterTracks(original, "", "all")[0].provenance).toBe(
      "Historical pilot"
    );
    expect(tracks).toHaveLength(2);
  });
  it("clamps pages when refreshed data shrinks, including empty results", () => {
    expect(pageTracks([1, 2, 3, 4, 5], 2, 2)).toEqual({
      page: 2,
      pages: 3,
      items: [3, 4],
    });
    expect(pageTracks([1, 2], 10, 8)).toEqual({
      page: 1,
      pages: 1,
      items: [1, 2],
    });
    expect(pageTracks([], 10, 8)).toEqual({ page: 1, pages: 1, items: [] });
    expect(pageTracks([1, 2], -2, 1)).toMatchObject({ page: 1, items: [1] });
    expect(pageTracks([1], NaN, 0)).toEqual({ page: 1, pages: 1, items: [1] });
  });
});

describe("review classification", () => {
  it("includes explicit review statuses and recorded quality or manual signals", () => {
    for (const item of [
      track({ state: "staged_review" }),
      track({ signals: ["low coverage"] }),
      track({ phrase_hits: ["<script>alert(1)</script>"] }),
      track({ manual_checks: ["Listen to the ending"] }),
    ])
      expect(isFlagged(item)).toBe(true);
    expect(
      isFlagged(
        track({
          state: "completed",
          signals: [],
          phrase_hits: [],
          manual_checks: [],
        })
      )
    ).toBe(false);
  });
});

describe("schedule rail", () => {
  it("positions the 03:00–07:00 Edmonton window on a 24-hour rail", () => {
    expect(scheduleRange("03:00", "07:00")?.left).toBe(12.5);
    expect(scheduleRange("03:00", "07:00")?.width).toBeCloseTo(100 / 6);
    expect(scheduleRange("03:30", "07:30")?.left).toBeCloseTo(14.583333);
  });
  it("does not invent a window when source values are malformed", () => {
    for (const [start, end] of [
      ["", "07:00"],
      ["03:60", "07:00"],
      ["25:00", "26:00"],
      ["07:00", "03:00"],
    ])
      expect(scheduleRange(start, end)).toBeNull();
    expect(scheduleRange("00:00", "24:00")).toEqual({ left: 0, width: 100 });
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
  it("rejects invalid and incomplete envelopes rather than fabricating values", () => {
    for (const value of [
      null,
      [],
      "invalid",
      {},
      { ...envelope, transport: "pretend-live" },
      { ...envelope, pending: null },
      { ...envelope, service: null },
    ])
      expect(() => parseDashboard(value)).toThrow();
  });
  it("rejects malformed track, health and review fields without rendering them", () => {
    for (const value of [
      { ...envelope, pending: [null] },
      { ...envelope, ledger: [{ ...track(), signals: "not-an-array" }] },
      { ...envelope, health: [{}] },
      { ...envelope, warnings: [42] },
      { ...envelope, policy: { manual_checks: "not-an-array" } },
    ])
      expect(() => parseDashboard(value)).toThrow(/malformed/);
  });
  it("passes through null source counts without coalescing them", () => {
    const value = { ...envelope, counts: { completed: null } };
    expect(parseDashboard(value).counts.completed).toBeNull();
    expect(parseDashboard(value).transport).toBe("snapshot");
  });
});
