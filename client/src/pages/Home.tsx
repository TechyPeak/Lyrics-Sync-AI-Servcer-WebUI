import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { DashboardData, Track } from "@shared/dashboard";
import {
  Activity,
  AlertCircle,
  ArrowDownToLine,
  ArrowRight,
  AudioLines,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock3,
  Database,
  ExternalLink,
  FileClock,
  FileSearch,
  Gauge,
  LayoutDashboard,
  ListMusic,
  Loader2,
  LockKeyhole,
  Radio,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
  WifiOff,
} from "lucide-react";
import {
  artifactUrl,
  count,
  duration,
  filterTracks,
  formatDate,
  freshness,
  humanize,
  isFlagged,
  LAN_URL,
  pageTracks,
  parseDashboard,
  REFRESH_INTERVAL_MS,
  scheduleRange,
} from "@/lib/dashboard";

type Section = "overview" | "queue" | "activity" | "review";
type ReviewTrack = Track & { provenance?: string };
const sections = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "queue", label: "Track queue", icon: ListMusic },
  { id: "activity", label: "Activity", icon: Activity },
  { id: "review", label: "Review", icon: FileSearch },
] as const;
const titles: Record<Section, { title: string; description: string }> = {
  overview: {
    title: "A little clarity. Every track.",
    description: "Your local lyrics workflow, at a glance.",
  },
  queue: {
    title: "The track queue.",
    description:
      "Eligible work and the persistent AI ledger. Two separate records.",
  },
  activity: {
    title: "A record of the work.",
    description: "Last-run details and historical reports, not live progress.",
  },
  review: {
    title: "A closer listen.",
    description: "Flagged candidates need a person. Staged is not published.",
  },
};

function useDashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());
  const activeRequest = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const refresh = useCallback(async () => {
    if (activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setLoading(true);
    const timeout = window.setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch("/api/status", {
        signal: controller.signal,
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!response.ok)
        throw new Error(`Status endpoint returned HTTP ${response.status}.`);
      const result = parseDashboard(await response.json());
      if (mounted.current) {
        setData(result);
        setError(null);
        setNow(Date.now());
      }
    } catch (reason) {
      if (mounted.current) {
        setError(
          controller.signal.aborted
            ? "The status request timed out. The server may be unreachable."
            : reason instanceof Error
              ? reason.message
              : "Could not read the status endpoint."
        );
      }
    } finally {
      window.clearTimeout(timeout);
      activeRequest.current = null;
      if (mounted.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const poll = window.setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      mounted.current = false;
      window.clearInterval(poll);
      window.clearInterval(clock);
      activeRequest.current?.abort();
    };
  }, [refresh]);
  return { data, error, loading, now, refresh };
}

function Badge({
  children,
  tone = "neutral",
  dot = false,
}: {
  children: ReactNode;
  tone?: string;
  dot?: boolean;
}) {
  return (
    <span className={`badge badge-${tone}`}>
      {dot && <i aria-hidden="true" />}
      {children}
    </span>
  );
}
function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="empty-state">
      <FileSearch size={25} strokeWidth={1.5} />
      <strong>{title}</strong>
      <p>{children}</p>
    </div>
  );
}
function Panel({
  title,
  eyebrow,
  children,
  action,
  className = "",
}: {
  title: string;
  eyebrow?: string;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel ${className}`}>
      <div className="panel-header">
        <div>
          {eyebrow && <p className="eyebrow">{eyebrow}</p>}
          <h2>{title}</h2>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
function Datum({
  label,
  children,
  mono = false,
}: {
  label: string;
  children: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="datum">
      <dt>{label}</dt>
      <dd className={mono ? "mono" : undefined}>{children}</dd>
    </div>
  );
}
function statusTone(state?: string) {
  if (/fail|error|unhealthy/i.test(state || "")) return "danger";
  if (/review|flag|defer|uncertain|reject|warn|degrad/i.test(state || ""))
    return "amber";
  if (
    /^(running|active|healthy|ok|success|completed|staged|online|ready|reachable)$/i.test(
      state || ""
    )
  )
    return "green";
  return "neutral";
}

function TrackDetails({
  track,
  transport,
  timezone,
}: {
  track: ReviewTrack;
  transport: DashboardData["transport"];
  timezone: string;
}) {
  const download = artifactUrl(track, transport);
  return (
    <div className="track-details">
      {track.provenance && (
        <p className="source-label">
          <Database size={13} />
          {track.provenance}
        </p>
      )}
      <dl className="detail-grid">
        <Datum label="Track ID" mono>
          {track.id || "Not recorded"}
        </Datum>
        <Datum label="Source">{track.source || "Not recorded"}</Datum>
        <Datum label="Method">{track.method || "Not recorded"}</Datum>
        <Datum label="Detected language">
          {track.language || "Not recorded"}
        </Datum>
        <Datum label="Recorded duration" mono>
          {duration(track.duration_seconds)}
        </Datum>
        <Datum label="Lyric lines">{count(track.line_count)}</Datum>
        <Datum label="Updated">
          <time dateTime={track.updated_utc}>
            {formatDate(track.updated_utc, timezone)}
          </time>
        </Datum>
        <Datum label="Attempts">{count(track.attempts)}</Datum>
      </dl>
      {track.detail && <p className="track-note">{track.detail}</p>}
      <div className="signal-block">
        <strong>Quality / review signals</strong>
        {track.signals?.length ? (
          <ul>
            {track.signals.map((signal, index) => (
              <li key={index}>{signal}</li>
            ))}
          </ul>
        ) : (
          <p>No signals recorded. This is not a quality guarantee.</p>
        )}
      </div>
      {!!track.phrase_hits?.length && (
        <div className="signal-block phrase-block">
          <strong>Phrase hits · unverified text</strong>
          <ul>
            {track.phrase_hits.map((phrase, index) => (
              <li key={index}>{phrase}</li>
            ))}
          </ul>
        </div>
      )}
      {!!track.manual_checks?.length && (
        <div className="review-warning">
          <TriangleAlert size={16} />
          <div>
            <strong>Manual review required</strong>
            <ul>
              {track.manual_checks.map((check, index) => (
                <li key={index}>{check}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      <div className="artifact-line">
        {download ? (
          <a href={download} className="text-link" download>
            <ArrowDownToLine size={15} />
            Download staging LRC
          </a>
        ) : (
          <span>
            <LockKeyhole size={14} />
            {transport === "snapshot"
              ? "Artifact downloads unavailable in preview snapshots."
              : "No staging LRC available for this result."}
          </span>
        )}
        <small>Candidate only. Not approved or published.</small>
      </div>
    </div>
  );
}

function TrackList({
  tracks,
  title,
  description,
  transport,
  timezone,
  pageSize = 8,
  compact = false,
  emptyTitle = "No tracks recorded",
  emptyDescription = "This source has no recorded tracks. Unknown counts elsewhere remain unknown.",
  action,
  showReview = false,
}: {
  tracks: ReviewTrack[];
  title: string;
  description: string;
  transport: DashboardData["transport"];
  timezone: string;
  pageSize?: number;
  compact?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  action?: ReactNode;
  showReview?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const statuses = useMemo(
    () => Array.from(new Set(tracks.map(track => track.state))).sort(),
    [tracks]
  );
  const filtered = useMemo(
    () => filterTracks(tracks, query, status),
    [tracks, query, status]
  );
  const pagination = pageTracks(filtered, page, pageSize);
  return (
    <Panel
      title={title}
      action={
        action || (
          <span className="panel-count mono">
            {count(tracks.length)} records
          </span>
        )
      }
      className="track-panel"
    >
      <p className="panel-description">{description}</p>
      {!compact && (
        <div className="list-tools">
          <label className="search-field" htmlFor={`${id}-search`}>
            <Search size={16} />
            <input
              id={`${id}-search`}
              value={query}
              onChange={event => {
                setQuery(event.target.value);
                setPage(1);
              }}
              placeholder="Search title, artist, ID…"
              type="search"
              aria-label={`Search ${title}`}
            />
          </label>
          <label className="status-filter">
            <SlidersHorizontal size={14} />
            <span className="sr-only">Filter {title} by status</span>
            <select
              value={status}
              onChange={event => {
                setStatus(event.target.value);
                setPage(1);
              }}
            >
              <option value="all">All statuses</option>
              {statuses.map(value => (
                <option key={value} value={value}>
                  {humanize(value)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {pagination.items.length ? (
        <div className="track-list">
          {pagination.items.map((track, index) => (
            <details
              className="track-row"
              key={`${track.provenance || ""}:${track.id}:${track.source}:${index}`}
            >
              <summary>
                <div
                  className={`track-symbol ${showReview ? "track-symbol-amber" : ""}`}
                >
                  {showReview ? (
                    <FileSearch size={17} />
                  ) : (
                    <AudioLines size={17} />
                  )}
                </div>
                <div className="track-identity">
                  <strong>{track.title || "Untitled track"}</strong>
                  <span>
                    {track.artist || "Artist not recorded"}
                    {track.provenance && <em>{track.provenance}</em>}
                  </span>
                </div>
                <div className="track-outcome">
                  <Badge tone={statusTone(track.state)}>
                    {humanize(track.state)}
                  </Badge>
                  <span className="track-method">
                    {track.method || "Method not recorded"}
                  </span>
                </div>
                <ChevronDown className="row-chevron" size={16} />
                <span className="sr-only">Show read-only details</span>
              </summary>
              {showReview && (
                <div className="review-inline">
                  <TriangleAlert size={13} />
                  <span>
                    Manual check needed
                    {track.phrase_hits?.length
                      ? ` · ${track.phrase_hits.length} phrase ${track.phrase_hits.length === 1 ? "hit" : "hits"}`
                      : ""}
                  </span>
                </div>
              )}
              <TrackDetails
                track={track}
                transport={transport}
                timezone={timezone}
              />
            </details>
          ))}
        </div>
      ) : (
        <Empty
          title={query || status !== "all" ? "No matching tracks" : emptyTitle}
        >
          {query || status !== "all"
            ? "Try another search or choose all statuses."
            : emptyDescription}
        </Empty>
      )}
      {!compact && (
        <div className="pagination">
          <span aria-live="polite">
            {filtered.length
              ? `${(pagination.page - 1) * pageSize + 1}–${Math.min(pagination.page * pageSize, filtered.length)} of ${count(filtered.length)}`
              : "0 matching records"}
          </span>
          <div>
            <button
              className="icon-button"
              aria-label={`Previous page of ${title}`}
              disabled={pagination.page <= 1}
              onClick={() => setPage(pagination.page - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <span className="mono">
              {pagination.page} / {pagination.pages}
            </span>
            <button
              className="icon-button"
              aria-label={`Next page of ${title}`}
              disabled={pagination.page >= pagination.pages}
              onClick={() => setPage(pagination.page + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}
    </Panel>
  );
}

function StateBand({ data, stale }: { data: DashboardData; stale: boolean }) {
  const service = data.service;
  const state = service.state || "unknown";
  const stateTitles = {
    running:
      stale || data.transport === "snapshot"
        ? "Service was running at collection."
        : "The lyrics service is running.",
    idle: data.schedule.in_window
      ? "Ready for the next track."
      : "Waiting for the next window.",
    failed: "The last service attempt failed.",
    deferred: "Work is deferred.",
    unknown: "Service state is unknown.",
  };
  return (
    <section
      className={`state-band state-${state}`}
      aria-label="AI service state"
    >
      <div className="state-mark">
        <Activity size={25} strokeWidth={1.6} />
      </div>
      <div className="state-copy">
        <div className="state-heading">
          <span
            className={`state-dot ${state === "running" && !stale && data.transport === "live" && service.worker_count != null && service.worker_count > 0 ? "is-running" : ""}`}
          />
          <span>
            {humanize(state)}
            {stale
              ? " · last observed"
              : data.transport === "snapshot"
                ? " · snapshot"
                : ""}
          </span>
        </div>
        <h2>
          {stateTitles[state as keyof typeof stateTitles] ||
            stateTitles.unknown}
        </h2>
        <p>
          {service.current_track && state === "running" ? (
            <>
              {service.current_track.title || "Untitled track"}{" "}
              <span className="subtle">
                / {service.current_track.artist || "Artist not recorded"}
              </span>
            </>
          ) : state === "idle" && !data.schedule.in_window ? (
            "An inactive service outside its processing window is normal."
          ) : (
            "Status comes from the service and verified worker presence, not the last report."
          )}
        </p>
      </div>
      <div className="state-facts">
        <div>
          <span>Workers observed</span>
          <strong className="mono">
            {count(service.worker_count)}
            <small>
              {service.worker_count == null ? "unknown" : "workers"}
            </small>
          </strong>
        </div>
        <div>
          <span>systemd</span>
          <strong>
            {service.active || "unknown"}
            <small>{service.sub || "unknown"}</small>
          </strong>
        </div>
      </div>
      <div className="state-schedule">
        <span>
          <Clock3 size={13} />
          {data.schedule.start || "Unknown"}–{data.schedule.end || "Unknown"} ·{" "}
          {data.timezone || "America/Edmonton"}
        </span>
        <span>
          Next run:{" "}
          <time dateTime={data.schedule.next_run_utc || undefined}>
            {formatDate(data.schedule.next_run_utc, data.timezone)}
          </time>
        </span>
      </div>
    </section>
  );
}

function Summary({ data }: { data: DashboardData }) {
  const metrics = [
    {
      label: "AI pending",
      value: data.counts.ai_pending,
      note: "Current wrapper’s eligible queue",
      icon: ListMusic,
    },
    {
      label: "AI completed",
      value: data.counts.completed,
      note: "Current persistent ledger only",
      icon: CheckCheck,
    },
    {
      label: "Staged for review",
      value: data.counts.staged_review,
      note: "Candidates, not published lyrics",
      icon: FileSearch,
    },
    {
      label: "Current ledger",
      value: data.counts.ledger_total,
      note: "Historical pilots excluded",
      icon: Database,
    },
  ];
  return (
    <section className="metrics" aria-label="Current AI ledger counts">
      {metrics.map(({ label, value, note, icon: Icon }) => (
        <div className="metric" key={label}>
          <div className="metric-label">
            {label}
            <Icon size={16} />
          </div>
          <strong className="metric-value">{count(value)}</strong>
          <p>{value == null ? "Source unavailable · count unknown" : note}</p>
        </div>
      ))}
    </section>
  );
}

function Schedule({ data }: { data: DashboardData }) {
  const schedule = data.schedule;
  const timezone = data.timezone || "America/Edmonton";
  const rail = scheduleRange(schedule.start, schedule.end);
  return (
    <Panel
      title="The quiet hours"
      eyebrow="Processing window"
      action={<Clock3 size={18} className="muted" />}
      className="schedule-panel"
    >
      <div className="schedule-hours mono">
        {schedule.start || "Unknown"}
        <span>—</span>
        {schedule.end || "Unknown"}
      </div>
      <p className="timezone">{timezone}</p>
      <div
        className="schedule-rail"
        role="img"
        aria-label={`Daily processing window ${schedule.start} to ${schedule.end}, ${timezone}`}
      >
        {rail && (
          <span style={{ left: `${rail.left}%`, width: `${rail.width}%` }} />
        )}
        {Array.from({ length: 25 }, (_, index) => (
          <i key={index} />
        ))}
      </div>
      <div className="rail-labels mono">
        <span>00</span>
        <span>06</span>
        <span>12</span>
        <span>18</span>
        <span>24</span>
      </div>
      <div className="schedule-next">
        <span>Next scheduled run</span>
        <strong>
          <time dateTime={schedule.next_run_utc || undefined}>
            {formatDate(schedule.next_run_utc, timezone)}
          </time>
        </strong>
      </div>
      <div className="inline-badges">
        <Badge tone={schedule.in_window === true ? "green" : "neutral"}>
          {schedule.in_window === true
            ? "Inside window"
            : schedule.in_window === false
              ? "Outside window"
              : "Window unknown"}
        </Badge>
        <Badge>
          {schedule.timer_enabled === true
            ? "Timer enabled"
            : schedule.timer_enabled === false
              ? "Timer disabled"
              : "Timer unknown"}
        </Badge>
        <Badge>
          {schedule.timer_active === true
            ? "Timer active"
            : schedule.timer_active === false
              ? "Timer inactive"
              : "Timer activity unknown"}
        </Badge>
      </div>
      <p className="panel-footnote">
        {schedule.sequential === true
          ? "Sequential processing"
          : schedule.sequential === false
            ? "Parallel processing permitted"
            : "Processing mode unknown"}{" "}
        · {count(schedule.max_heavy_jobs)} heavy job maximum
      </p>
    </Panel>
  );
}

function Coverage({ data }: { data: DashboardData }) {
  const values = [
    {
      label: "Synchronized lyrics",
      value: data.counts.existing_synchronized,
      className: "coverage-sync",
    },
    {
      label: "Plain lyrics",
      value: data.counts.existing_plain,
      className: "coverage-plain",
    },
    {
      label: "Missing lyrics",
      value: data.counts.missing_lyrics,
      className: "coverage-missing",
    },
  ];
  const known = values.every(
    item => item.value != null && Number.isFinite(item.value)
  );
  const total = known
    ? values.reduce((sum, item) => sum + item.value!, 0)
    : null;
  return (
    <Panel
      title="Library coverage"
      action={<Badge>{count(data.counts.library_total)} library tracks</Badge>}
    >
      <p className="panel-description">
        Existing lyrics across the library. Not AI completion.
      </p>
      {total != null && total > 0 && (
        <div
          className="coverage-bar"
          role="img"
          aria-label={values
            .map(item => `${item.label}: ${count(item.value)}`)
            .join(". ")}
        >
          {values.map(item => (
            <span
              key={item.label}
              className={item.className}
              style={{ width: `${(item.value! / total) * 100}%` }}
            />
          ))}
        </div>
      )}
      <div className="coverage-values">
        {values.map(item => (
          <div key={item.label}>
            <span>
              <i className={item.className} />
              {item.label}
            </span>
            <strong>{count(item.value)}</strong>
          </div>
        ))}
      </div>
      <p className="panel-footnote">
        Coverage does not imply every recording has synchronized lyrics.
        {!known && " Some source counts are unavailable."}
      </p>
    </Panel>
  );
}

function HealthPanel({ data }: { data: DashboardData }) {
  const gpu = data.gpu;
  const health = [...data.health];
  for (const name of ["Jellyfin", "thrsrv-ai", "Ollama"]) {
    if (
      !health.some(item => item.name.toLowerCase().includes(name.toLowerCase()))
    ) {
      health.push({
        name,
        state: "unknown",
        detail: "Not reported in this collection",
      });
    }
  }
  return (
    <Panel
      title="System health"
      action={<Server size={18} className="muted" />}
    >
      <div className="health-list">
        {health.map((item, index) => (
          <div className="health-row" key={`${item.name}-${index}`}>
            <div>
              <strong>{item.name}</strong>
              <p>{item.detail || "No detail recorded"}</p>
            </div>
            <Badge tone={statusTone(item.state)} dot>
              {humanize(item.state)}
            </Badge>
          </div>
        ))}
      </div>
      <div className="gpu-block">
        <div className="gpu-heading">
          <span>
            <Gauge size={16} />
            GPU utilization
          </span>
          <strong className="mono">
            {gpu && Number.isFinite(gpu.utilization_percent)
              ? `${gpu.utilization_percent}%`
              : "Unknown"}
          </strong>
        </div>
        {gpu ? (
          <>
            {Number.isFinite(gpu.utilization_percent) && (
              <div className="gpu-meter">
                <span
                  style={{
                    width: `${Math.max(0, Math.min(100, gpu.utilization_percent))}%`,
                  }}
                />
              </div>
            )}
            <p>
              {gpu.name || "GPU name unknown"}
              <span>
                {count(gpu.used_mib)} / {count(gpu.total_mib)} MiB
              </span>
            </p>
          </>
        ) : (
          <p>No GPU telemetry in this collection.</p>
        )}
      </div>
    </Panel>
  );
}

function Policy({ data }: { data: DashboardData }) {
  const policy = data.policy;
  const publication = data.publication_enabled;
  return (
    <Panel
      title="Guardrails & policy"
      eyebrow="Read only"
      action={<ShieldCheck size={18} className="muted" />}
    >
      <div
        className={`publication-status ${publication !== false ? "publication-warning" : ""}`}
      >
        {publication === false ? (
          <LockKeyhole size={18} />
        ) : (
          <TriangleAlert size={18} />
        )}
        <div>
          <strong>
            {publication === false
              ? "Publication disabled"
              : publication === true
                ? "Warning: publication enabled"
                : "Publication state unknown"}
          </strong>
          <p>
            {publication === false
              ? "Staged files stay out of the music library."
              : publication === true
                ? "The source reports publication enabled. Investigate on the host; this dashboard cannot change it."
                : "Do not assume staged files are protected from publication."}
          </p>
        </div>
      </div>
      <dl className="policy-grid">
        <Datum label="Default model">{policy.default_model || "Unknown"}</Datum>
        <Datum label="Escalation">
          {policy.escalation?.length
            ? policy.escalation.join(" → ")
            : "Not recorded"}
        </Datum>
        <Datum label="Demucs">{policy.demucs || "Unknown"}</Datum>
        <Datum label="Flag-only policy">
          {policy.flag_only === true
            ? "Enabled"
            : policy.flag_only === false
              ? "Disabled"
              : "Unknown"}
        </Datum>
      </dl>
      {!!policy.manual_checks?.length && (
        <div className="policy-checks">
          <span>Manual checks</span>
          <ul>
            {policy.manual_checks.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="panel-footnote">
        <LockKeyhole size={12} />
        No start, stop, approve or publish controls.
      </p>
    </Panel>
  );
}

function Lrclib({ data }: { data: DashboardData }) {
  const library = data.lrclib;
  const fields = [
    { label: "Current tracks", value: library.current_tracks },
    { label: "Skipped existing", value: library.skipped_existing },
    { label: "Queried", value: library.queried },
    { label: "Writes", value: library.writes },
    { label: "No match", value: library.no_match },
    { label: "Uncertain", value: library.uncertain },
    { label: "Errors", value: library.errors },
  ];
  return (
    <Panel
      title="LRCLIB lookup"
      eyebrow="Separate pipeline"
      action={
        <Badge tone={statusTone(library.service?.active)}>
          {humanize(library.service?.active)}
        </Badge>
      }
    >
      <p className="panel-description">
        Lookup-cache outcomes are not the AI queue and do not establish full
        lyric coverage.
      </p>
      <dl className="lrclib-stats">
        {fields.map(item => (
          <Datum key={item.label} label={item.label}>
            {count(item.value)}
          </Datum>
        ))}
      </dl>
      <div className="lrclib-footer">
        <span>
          Last run{" "}
          <time dateTime={library.last_run_utc || undefined}>
            {formatDate(library.last_run_utc, data.timezone)}
          </time>
        </span>
        <span>
          Timer: {humanize(library.timer?.active)} ·{" "}
          {humanize(library.timer?.enabled)}
        </span>
      </div>
    </Panel>
  );
}

function LastRun({ data }: { data: DashboardData }) {
  const run = data.last_run;
  return (
    <Panel
      title="Last recorded run"
      eyebrow="Historical record · not live progress"
      action={
        <Badge tone={statusTone(run.status)}>{humanize(run.status)}</Badge>
      }
    >
      <dl className="run-grid">
        <Datum label="Started">
          {formatDate(run.started_utc, data.timezone)}
        </Datum>
        <Datum label="Finished">
          {formatDate(run.finished_utc, data.timezone)}
        </Datum>
        <Datum label="Processed">{count(run.processed)}</Datum>
        <Datum label="Failed">{count(run.failed)}</Datum>
        <Datum label="Deferred">{count(run.deferred)}</Datum>
        <Datum label="Stop reason">
          {run.stopped_reason || "Not recorded"}
        </Datum>
      </dl>
      <div className="last-observed">
        <FileClock size={15} />
        <span>
          Last service run:{" "}
          {formatDate(data.service.last_run_utc, data.timezone)} · Heartbeat
          last observed: {formatDate(data.service.heartbeat_utc, data.timezone)}
          {data.service.heartbeat_stage
            ? ` · ${data.service.heartbeat_stage}`
            : ""}
          . A heartbeat is not proof of an active worker.
        </span>
      </div>
    </Panel>
  );
}

export default function Home() {
  const { data, error, loading, now, refresh } = useDashboard();
  const [section, setSection] = useState<Section>(() => {
    const hash = window.location.hash.slice(1);
    return sections.some(item => item.id === hash)
      ? (hash as Section)
      : "overview";
  });
  useEffect(() => {
    document.title = `${sections.find(item => item.id === section)?.label} · Lyrics Sync`;
    const onHashChange = () => {
      const hash = window.location.hash.slice(1);
      if (sections.some(item => item.id === hash)) setSection(hash as Section);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [section]);
  const navigate = (next: Section) => {
    setSection(next);
    window.history.replaceState(null, "", `#${next}`);
  };
  const fresh = freshness(data?.collected_utc, now);
  const reviewTracks = useMemo<ReviewTrack[]>(
    () =>
      data
        ? [
            ...data.ledger
              .filter(isFlagged)
              .map(track => ({ ...track, provenance: "Current ledger" })),
            ...data.history
              .filter(isFlagged)
              .map(track => ({ ...track, provenance: "Historical pilot" })),
          ]
        : [],
    [data]
  );
  const timezone = data?.timezone || "America/Edmonton";
  const trackProps = {
    transport: data?.transport || ("snapshot" as const),
    timezone,
  };
  return (
    <div className="dashboard-shell">
      <a href="#dashboard-main" className="skip-link">
        Skip to dashboard
      </a>
      <aside className="sidebar">
        <a
          className="brand"
          href="#overview"
          onClick={() => navigate("overview")}
          aria-label="Lyrics Sync overview"
        >
          <span className="brand-mark">
            <AudioLines size={24} strokeWidth={1.6} />
          </span>
          <span>
            Lyrics Sync<small>LOCAL AI WORKSPACE</small>
          </span>
        </a>
        <div className="rail-label">WORKSPACE</div>
        <nav className="primary-nav" aria-label="Dashboard sections">
          {sections.map(({ id, label, icon: Icon }) => (
            <a
              key={id}
              href={`#${id}`}
              onClick={() => navigate(id)}
              className={section === id ? "nav-item active" : "nav-item"}
              aria-current={section === id ? "page" : undefined}
            >
              <Icon size={18} strokeWidth={1.7} />
              <span>{label}</span>
              {id === "review" && reviewTracks.length > 0 && (
                <span className="nav-count">{count(reviewTracks.length)}</span>
              )}
              {section === id && <span className="nav-active-dot" />}
            </a>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-note">
            <ShieldCheck size={18} />
            <strong>Observe. Don’t interrupt.</strong>
            <p>A read-only view of your local lyrics service.</p>
          </div>
          <div className="host-label">
            <span className="host-dot" />
            <span>
              {data?.host || "Local server"}
              <small>
                {data?.transport === "snapshot"
                  ? "PREVIEW SNAPSHOT"
                  : data?.transport === "live"
                    ? "LAN CONNECTION"
                    : "AWAITING STATUS"}
              </small>
            </span>
            <LockKeyhole size={13} />
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div>
            <span className="breadcrumb">Workspace</span>
            <ChevronRight size={13} />
            <strong>{sections.find(item => item.id === section)?.label}</strong>
          </div>
          <span className="read-only">
            <LockKeyhole size={12} />
            Read-only dashboard
          </span>
        </header>
        <main id="dashboard-main" tabIndex={-1}>
          <div className="page-heading">
            <div>
              <p className="eyebrow">
                LYRICS SYNC /{" "}
                {section === "overview"
                  ? "SYSTEM OVERVIEW"
                  : sections
                      .find(item => item.id === section)
                      ?.label.toUpperCase()}
              </p>
              <h1>{titles[section].title}</h1>
              <p>{titles[section].description}</p>
            </div>
            <div className="refresh-group">
              <button
                className="refresh-button"
                onClick={() => void refresh()}
                disabled={loading}
              >
                <RefreshCw
                  size={15}
                  className={loading ? "refresh-spin" : ""}
                />
                {loading ? "Refreshing…" : "Refresh status"}
              </button>
              <span>
                <span className="small-dot" />
                Auto-refresh every 15s
              </span>
            </div>
          </div>
          {data?.transport === "snapshot" && (
            <div className="transport-banner">
              <FileClock size={19} />
              <div>
                <strong>Preview snapshot — not live</strong>
                <p>
                  This preview shows a saved server collection. Refreshing does
                  not make it live. Staging downloads are unavailable.
                </p>
                <div className="snapshot-meta">
                  <span>
                    Snapshot:{" "}
                    <time dateTime={data.collected_utc}>
                      {formatDate(data.collected_utc, timezone)}
                    </time>
                  </span>
                  <a href={LAN_URL} target="_blank" rel="noreferrer">
                    Open live LAN dashboard: {LAN_URL}
                    <ExternalLink size={12} />
                  </a>
                </div>
              </div>
            </div>
          )}
          <div className="freshness-line">
            <span
              className={
                data && !fresh.stale && !error ? "fresh-label" : "stale-label"
              }
            >
              {data && !fresh.stale && !error ? (
                <Check size={13} />
              ) : (
                <Clock3 size={13} />
              )}
              {data ? fresh.label : "Awaiting first collection"}
              {data && fresh.stale ? " · stale / unverified" : ""}
            </span>
            {data && (
              <span className="collection-time" title={data.collected_utc}>
                {formatDate(data.collected_utc, timezone)} ·{" "}
                {data.transport === "live"
                  ? "Live collection"
                  : "Saved snapshot"}
              </span>
            )}
          </div>
          {error && (
            <div className="message-banner error-banner" role="alert">
              <WifiOff size={19} />
              <div>
                <strong>
                  {data
                    ? "Refresh failed. Showing the last received collection."
                    : "The dashboard could not reach the status source."}
                </strong>
                <p>
                  {error} Automatic retry runs every 15 seconds. You can also
                  use Refresh status.
                </p>
              </div>
            </div>
          )}
          {data && fresh.stale && (
            <div className="message-banner stale-banner" role="status">
              <TriangleAlert size={18} />
              <div>
                <strong>
                  {fresh.ageSeconds === null || (fresh.ageSeconds ?? 0) < 0
                    ? "Source freshness cannot be verified."
                    : "This collection is more than 90 seconds old."}
                </strong>
                <p>
                  Service state and worker counts below are last observed, not a
                  claim about the system right now.
                </p>
              </div>
            </div>
          )}
          {!data && (
            <section className="panel first-load" aria-live="polite">
              {loading ? (
                <>
                  <Loader2 className="refresh-spin" size={28} />
                  <h2>Reading the local service…</h2>
                  <p>
                    Waiting for the first real status collection. No sample data
                    is shown.
                  </p>
                </>
              ) : (
                <>
                  <CircleHelp size={30} />
                  <h2>No status data available</h2>
                  <p>
                    Check the collector and LAN server. Unknown is not zero.
                  </p>
                  <button
                    className="refresh-button"
                    onClick={() => void refresh()}
                  >
                    <RefreshCw size={15} />
                    Try again
                  </button>
                </>
              )}
            </section>
          )}
          {data && (
            <>
              <StateBand data={data} stale={fresh.stale || Boolean(error)} />
              <Summary data={data} />
              <div className="safety-strip">
                <Badge
                  tone={data.publication_enabled === false ? "green" : "amber"}
                >
                  <LockKeyhole size={11} />
                  {data.publication_enabled === false
                    ? "Publication disabled"
                    : data.publication_enabled === true
                      ? "Warning: publication enabled"
                      : "Publication unknown"}
                </Badge>
                <span>Staged is not approved or published.</span>
              </div>
              {data.publication_enabled !== false && (
                <div className="message-banner stale-banner" role="status">
                  <TriangleAlert size={18} />
                  <div>
                    <strong>
                      {data.publication_enabled === true
                        ? "Warning: the source reports publication enabled."
                        : "Publication setting is unknown."}
                    </strong>
                    <p>
                      This dashboard cannot change the policy. Review the source
                      configuration on the host.
                    </p>
                  </div>
                </div>
              )}
              {section === "overview" && (
                <>
                  <div className="content-grid">
                    <div className="column-stack">
                      <TrackList
                        title="Next in the queue"
                        description="Eligible tracks from the current wrapper. Expand a row for source details."
                        tracks={data.pending.slice(0, 5)}
                        compact
                        {...trackProps}
                        emptyTitle={
                          data.counts.ai_pending === 0
                            ? "The queue is clear"
                            : "No pending rows available"
                        }
                        emptyDescription={
                          data.counts.ai_pending === 0
                            ? "The wrapper reports no eligible tracks in its current discovery."
                            : "The queue source has not supplied track rows. Check source warnings below."
                        }
                        action={
                          <button
                            className="text-link"
                            onClick={() => navigate("queue")}
                          >
                            View queue <ArrowRight size={14} />
                          </button>
                        }
                      />
                      <Coverage data={data} />
                    </div>
                    <div className="column-stack">
                      <Schedule data={data} />
                      <HealthPanel data={data} />
                    </div>
                  </div>
                  <div className="content-grid equal-grid">
                    <Policy data={data} />
                    <Lrclib data={data} />
                  </div>
                  <div className="section-linkbar">
                    <div>
                      <FileClock size={18} />
                      <span>
                        <strong>Looking for the last run?</strong> Historical
                        reports live in Activity, separate from current ledger
                        totals.
                      </span>
                    </div>
                    <button
                      className="text-link"
                      onClick={() => navigate("activity")}
                    >
                      View activity <ArrowRight size={14} />
                    </button>
                  </div>
                </>
              )}
              {section === "queue" && (
                <div className="column-stack">
                  <TrackList
                    title="Pending · current eligible queue"
                    description="Exact discovery rows from the current wrapper. LRCLIB no-match counts are not included."
                    tracks={data.pending}
                    {...trackProps}
                    emptyTitle={
                      data.counts.ai_pending === 0
                        ? "The queue is clear"
                        : "Pending rows unavailable"
                    }
                    emptyDescription={
                      data.counts.ai_pending === 0
                        ? "No eligible work was found by the current wrapper."
                        : "No rows were supplied. A missing queue is not evidence of zero pending work."
                    }
                  />
                  <div className="ledger-breakdown">
                    <span>Current ledger outcomes</span>
                    <Badge tone="amber">
                      {count(data.counts.rejected)} rejected / instrumental
                    </Badge>
                    <Badge tone="danger">
                      {count(data.counts.failed)} failed
                    </Badge>
                    <Badge>{count(data.counts.deferred)} deferred</Badge>
                  </div>
                  <TrackList
                    title="Results · current persistent ledger"
                    description="Recorded AI outcomes for the current library. Staged candidates still need review; historical pilot results are not included here."
                    tracks={data.ledger}
                    {...trackProps}
                    emptyTitle="No current ledger rows available"
                    emptyDescription="No current-library outcomes were supplied. Historical pilot reports, if present, are listed under Activity."
                  />
                </div>
              )}
              {section === "activity" && (
                <div className="column-stack">
                  <LastRun data={data} />
                  <TrackList
                    title="Historical pilot results"
                    description={`${count(data.counts.historical_results)} historical results reported. These are dated reports, not the current run, live progress or current-ledger completions.`}
                    tracks={data.history.map(track => ({
                      ...track,
                      provenance: "Historical pilot",
                    }))}
                    {...trackProps}
                    emptyTitle="No historical reports available"
                    emptyDescription="No pilot results were supplied in this collection."
                  />
                  <div className="content-grid equal-grid">
                    <HealthPanel data={data} />
                    <Lrclib data={data} />
                  </div>
                </div>
              )}
              {section === "review" && (
                <div className="column-stack">
                  <div className="review-intro">
                    <TriangleAlert size={21} />
                    <div>
                      <strong>
                        Flags are prompts for a human check, not a verdict.
                      </strong>
                      <p>
                        Phrase matches and quality signals can be wrong. No
                        numeric quality score represents human-validated
                        accuracy. Nothing can be approved, rejected or published
                        from this dashboard.
                      </p>
                      <small>
                        {count(data.counts.flagged_results)} flagged results
                        reported by the source · {count(reviewTracks.length)}{" "}
                        supplied rows with review signals
                      </small>
                    </div>
                  </div>
                  <TrackList
                    title="Needs a closer look"
                    description="Flagged current-ledger candidates and historical pilots are labeled separately. Expand a row to read signals and unverified phrase hits as plain text."
                    tracks={reviewTracks}
                    {...trackProps}
                    showReview
                    emptyTitle="No flagged rows supplied"
                    emptyDescription="There are no review signals in the supplied result rows. This does not mean the lyrics have been manually validated."
                  />
                  <Policy data={data} />
                </div>
              )}
              {!!data.warnings.length && (
                <details className="source-warnings">
                  <summary>
                    <AlertCircle size={16} />
                    <strong>Source warnings</strong>
                    <span>{data.warnings.length}</span>
                    <ChevronDown size={15} />
                  </summary>
                  <ul>
                    {data.warnings.map((warning, index) => (
                      <li key={index}>{warning}</li>
                    ))}
                  </ul>
                </details>
              )}
              <footer className="dashboard-footer">
                <span>
                  <AudioLines size={14} />
                  Lyrics Sync <span className="footer-divider">/</span> Local by
                  design.
                </span>
                <span>
                  <LockKeyhole size={11} />
                  Read only · No library writes
                </span>
              </footer>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
