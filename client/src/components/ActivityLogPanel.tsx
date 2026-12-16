import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ActivityLogEntry, ActivityLogSeverity } from "@shared/dashboard";
import { formatClockShort } from "@/lib/dashboard";

const SEVERITIES: Array<"ALL" | ActivityLogSeverity> = [
  "ALL",
  "INFO",
  "WARN",
  "ERROR",
  "GPU",
  "DONE",
];

export function ActivityLogPanel({
  entries,
  timezone,
  transport,
}: {
  entries: ActivityLogEntry[];
  timezone: string;
  transport: "live" | "snapshot";
}) {
  const [severity, setSeverity] = useState<"ALL" | ActivityLogSeverity>("ALL");
  const [query, setQuery] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [paused, setPaused] = useState(false);
  const [frozenEntries, setFrozenEntries] = useState<ActivityLogEntry[] | null>(
    null
  );
  const containerRef = useRef<HTMLDivElement | null>(null);

  const sourceEntries = paused && frozenEntries ? frozenEntries : entries;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sourceEntries.filter(e => {
      if (severity !== "ALL" && e.severity !== severity) return false;
      if (!q) return true;
      return (
        e.event.toLowerCase().includes(q) ||
        e.service.toLowerCase().includes(q) ||
        (e.track || "").toLowerCase().includes(q) ||
        (e.detail || "").toLowerCase().includes(q)
      );
    });
  }, [sourceEntries, severity, query]);

  useEffect(() => {
    if (autoScroll && !paused && containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [filtered.length, autoScroll, paused]);

  const togglePause = () => {
    if (!paused) {
      setFrozenEntries(entries);
      setPaused(true);
    } else {
      setFrozenEntries(null);
      setPaused(false);
    }
  };

  const downloadSnapshotLog = () => {
    const lines = filtered.map(e => {
      const trk = e.track ? ` [${e.track}]` : "";
      const det = e.detail ? ` :: ${e.detail}` : "";
      return `${e.timestamp_utc} [${e.severity}] (${e.service})${trk} ${e.event}${det}`;
    });
    const blob = new Blob([lines.join("\n") + "\n"], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "lyrics-sync-activity.log";
    a.click();
    URL.revokeObjectURL(url);
  };

  const sevQuery = severity !== "ALL" ? `severity=${encodeURIComponent(severity)}` : "";
  const textQuery = query.trim() ? `q=${encodeURIComponent(query.trim())}` : "";
  const qs = [sevQuery, textQuery].filter(Boolean).join("&");
  const downloadHref = `/api/logs/download${qs ? `?${qs}` : ""}`;

  return (
    <section id="sec-activity-log" className="tpanel">
      <div className="tpanel-head">
        <h2>[ ACTIVITY LOG ]</h2>
        <div className="tpanel-controls">
          <button
            type="button"
            className={`tbtn ${autoScroll ? "tbtn-green" : ""}`}
            onClick={() => setAutoScroll(v => !v)}
          >
            [ AUTO-SCROLL: {autoScroll ? "ON" : "OFF"} ]
          </button>
          <button
            type="button"
            className={`tbtn ${paused ? "tbtn-yellow" : ""}`}
            onClick={togglePause}
          >
            {paused ? "[ RESUME ]" : "[ PAUSE ]"}
          </button>
          {transport === "live" ? (
            <a className="tbtn tbtn-blue" href={downloadHref} download>
              [ DOWNLOAD LOG ]
            </a>
          ) : (
            <button
              type="button"
              className="tbtn tbtn-blue"
              onClick={downloadSnapshotLog}
            >
              [ DOWNLOAD LOG ]
            </button>
          )}
        </div>
      </div>

      <div className="log-toolbar">
        <div className="sev-pills" role="group" aria-label="Filter log severity">
          {SEVERITIES.map(s => (
            <button
              key={s}
              type="button"
              className={`sev-pill ${severity === s ? "is-active" : ""} sev-${s.toLowerCase()}`}
              onClick={() => setSeverity(s)}
            >
              {s}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="term-input log-search"
          placeholder="grep service, track, event..."
          value={query}
          onChange={e => setQuery(e.target.value)}
          aria-label="Filter activity log"
        />
      </div>

      <div className="terminal-log" ref={containerRef} role="log" aria-live="polite">
        {filtered.length === 0 ? (
          <div className="log-empty">
            -- no matching log events in buffer --
          </div>
        ) : (
          filtered.map(entry => (
            <div className="log-line" key={entry.id}>
              <span className="log-ts">
                {formatClockShort(entry.timestamp_utc, timezone)}
              </span>
              <span className={`log-sev log-sev-${entry.severity.toLowerCase()}`}>
                [{entry.severity.padEnd(5, " ")}]
              </span>
              <span className="log-svc">{entry.service}</span>
              <span className="log-msg">
                {entry.track && <strong className="log-track">[{entry.track}]</strong>}{" "}
                {entry.event}
                {entry.detail && (
                  <span className="log-detail"> :: {entry.detail}</span>
                )}
              </span>
            </div>
          ))
        )}
      </div>

      <div className="tpanel-foot">
        <span>
          READ-ONLY LOG STREAM ({filtered.length} / {sourceEntries.length} events)
          {paused ? " :: PAUSED" : ""}
        </span>
        <span>NO SHELL OR REMOTE COMMAND EXECUTION</span>
      </div>
    </section>
  );
}
