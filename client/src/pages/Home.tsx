import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import type {
  AuthSession,
  DashboardData,
  LrcDetailResponse,
  PublicationRecord,
  Track,
} from "@shared/dashboard";
import {
  artifactUrl,
  count,
  duration,
  filterTracks,
  formatClockShort,
  formatDate,
  formatGiB,
  freshness,
  isFlagged,
  pageTracks,
  parseDashboard,
  REFRESH_INTERVAL_MS,
  scheduleRange,
  statusToken,
} from "@/lib/dashboard";
import { SegmentedMeter } from "@/components/SegmentedMeter";
import { ActivityLogPanel } from "@/components/ActivityLogPanel";
import { LyricsWorkbench } from "@/components/LyricsWorkbench";
import {
  OperatorAuthModal,
  PublishConfirmModal,
  RollbackConfirmModal,
} from "@/components/Modals";
import {
  applyAppearance,
  appearanceLabel,
  persistAppearance,
  readAppearancePreference,
  type AppearanceMode,
} from "@/lib/appearance";

function TBadge({ state, customLabel }: { state?: string | null; customLabel?: string }) {
  const tok = statusToken(state);
  return (
    <span className={`tbadge tbadge-${tok.tone}`}>
      {customLabel || tok.label}
    </span>
  );
}

function useDashboardData() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());
  const activeReq = useRef<AbortController | null>(null);
  const mounted = useRef(false);

  const refresh = useCallback(async (options?: { force?: boolean }) => {
    if (activeReq.current && !options?.force) return;
    activeReq.current?.abort();
    const ctrl = new AbortController();
    activeReq.current = ctrl;
    setLoading(true);
    const timer = window.setTimeout(() => ctrl.abort(), 12_000);
    try {
      const resp = await fetch("/api/status", {
        signal: ctrl.signal,
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} from /api/status`);
      const parsed = parseDashboard(await resp.json());
      if (mounted.current) {
        setData(parsed);
        setError(null);
        setNow(Date.now());
      }
    } catch (err) {
      if (mounted.current) {
        setError(
          ctrl.signal.aborted
            ? "Status request timed out."
            : err instanceof Error
              ? err.message
              : "Unable to load /api/status."
        );
      }
    } finally {
      window.clearTimeout(timer);
      if (activeReq.current === ctrl) activeReq.current = null;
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
      activeReq.current?.abort();
    };
  }, [refresh]);

  return { data, error, loading, now, refresh };
}

export default function Home() {
  const { data, error, loading, now, refresh } = useDashboardData();
  const [appearance, setAppearance] = useState<AppearanceMode>(() =>
    readAppearancePreference(window.localStorage)
  );
  const [session, setSession] = useState<AuthSession>({
    authenticated: false,
    username: null,
    csrf_token: null,
  });
  const [authModalOpen, setAuthModalOpen] = useState(false);

  // Pending table state
  const [pendingQuery, setPendingQuery] = useState("");
  const [pendingPage, setPendingPage] = useState(1);

  // Review queue state
  const [reviewQuery, setReviewQuery] = useState("");
  const [reviewStatus, setReviewStatus] = useState("review");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [reviewPage, setReviewPage] = useState(1);
  const [approvedPage, setApprovedPage] = useState(1);
  const [publicationPage, setPublicationPage] = useState(1);
  const [selectedTrack, setSelectedTrack] = useState<Track | null>(null);
  const [editorLocation, setEditorLocation] = useState<"review" | "approved">("review");
  const [workbenchTab, setWorkbenchTab] = useState<"sync" | "edit" | "versions">("sync");
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<{ tone: "green" | "yellow" | "red"; text: string } | null>(null);

  // Publish / Rollback modals
  const [publishModal, setPublishModal] = useState<{ track: Track; detail: LrcDetailResponse } | null>(null);
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);

  const [rollbackModal, setRollbackModal] = useState<PublicationRecord | null>(null);
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const [rollbackError, setRollbackError] = useState<string | null>(null);

  // Historical pilots toggle inside Settings
  const [showHistorical, setShowHistorical] = useState(false);

  useEffect(() => {
    applyAppearance(appearance);
    persistAppearance(appearance, window.localStorage);
  }, [appearance]);

  useEffect(() => {
    if (appearance !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handleSystemThemeChange = () => applyAppearance("system");
    media.addEventListener?.("change", handleSystemThemeChange);
    return () => media.removeEventListener?.("change", handleSystemThemeChange);
  }, [appearance]);

  const checkSession = useCallback(async () => {
    try {
      const resp = await fetch("/api/auth/session", { cache: "no-store" });
      if (resp.ok) {
        const s = (await resp.json()) as AuthSession;
        setSession(s);
      }
    } catch {
      // Ignore network hiccup
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  const handleLogout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      setSession({ authenticated: false, username: null, csrf_token: null });
      setBannerMsg({ tone: "yellow", text: "Operator session locked." });
    }
  };

  // Sync selectedTrack with updated ledger data
  useEffect(() => {
    if (!selectedTrack || !data) return;
    const freshRow = data.ledger.find(t => t.id === selectedTrack.id);
    if (freshRow) setSelectedTrack(freshRow);
  }, [data, selectedTrack?.id]);

  const timezone = data?.timezone || "America/Edmonton";
  const transport = data?.transport || "snapshot";
  const fresh = freshness(data?.collected_utc, now);

  const connStatus = useMemo(() => {
    if (error && !data) return { label: "[OFFLINE]", tone: "red" as const };
    if (transport === "snapshot") return { label: "[SNAPSHOT]", tone: "blue" as const };
    if (fresh.stale) return { label: "[STALE]", tone: "yellow" as const };
    return { label: "[CONNECTED]", tone: "green" as const };
  }, [error, data, transport, fresh.stale]);

  // Filtered Pending
  const pendingFiltered = useMemo(
    () => (data ? filterTracks(data.pending, pendingQuery, "all") : []),
    [data, pendingQuery]
  );
  const pendingPaged = useMemo(
    () => pageTracks(pendingFiltered, pendingPage, 5),
    [pendingFiltered, pendingPage]
  );

  // Filtered Review Queue (current ledger tracks)
  const reviewFiltered = useMemo(() => {
    if (!data) return [];
    let rows = data.ledger;
    if (reviewStatus === "all") {
      rows = rows.filter(t => !["approved", "published"].includes(t.review_state || t.state));
    }
    if (flaggedOnly) rows = rows.filter(isFlagged);
    return filterTracks(rows, reviewQuery, reviewStatus);
  }, [data, reviewQuery, reviewStatus, flaggedOnly]);
  const reviewPaged = useMemo(
    () => pageTracks(reviewFiltered, reviewPage, 5),
    [reviewFiltered, reviewPage]
  );

  const approvedTracks = useMemo(() => {
    if (!data) return [];
    return data.ledger
      .filter(t => t.review_state === "approved" || t.review_state === "published")
      .sort((a, b) => Date.parse(b.review_updated_utc || "") - Date.parse(a.review_updated_utc || ""));
  }, [data]);
  const approvedPaged = useMemo(
    () => pageTracks(approvedTracks, approvedPage, 5),
    [approvedTracks, approvedPage]
  );
  const publicationPaged = useMemo(
    () => pageTracks(data?.publications || [], publicationPage, 5),
    [data?.publications, publicationPage]
  );

  useEffect(() => {
    setPendingPage(page => Math.min(page, Math.max(1, Math.ceil(pendingFiltered.length / 5))));
  }, [pendingFiltered.length]);
  useEffect(() => {
    setReviewPage(page => Math.min(page, Math.max(1, Math.ceil(reviewFiltered.length / 5))));
  }, [reviewFiltered.length]);
  useEffect(() => {
    setApprovedPage(page => Math.min(page, Math.max(1, Math.ceil(approvedTracks.length / 5))));
  }, [approvedTracks.length]);
  useEffect(() => {
    setPublicationPage(page => Math.min(page, Math.max(1, Math.ceil((data?.publications?.length || 0) / 5))));
  }, [data?.publications?.length]);

  const quickReviewAction = async (track: Track, action: "approve" | "reject" | "revoke") => {
    if (transport !== "live") {
      setBannerMsg({ tone: "yellow", text: "Management actions require the live LAN server (192.168.1.200:8791)." });
      return;
    }
    if (!session.authenticated || !session.csrf_token) {
      setAuthModalOpen(true);
      return;
    }
    setRowBusyId(track.id);
    setBannerMsg(null);
    try {
      if (action === "revoke" && !window.confirm(`Revoke approval for “${track.title}”? The candidate will return to review; published lyrics will not be removed.`)) return;
      const resp = await fetch(`/api/review/${encodeURIComponent(track.id)}/${action}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrf_token,
        },
        body: JSON.stringify({ note: `${action === "approve" ? "Approved" : action === "revoke" ? "Approval revoked" : "Rejected"} from queue` }),
      });
      const body = await resp.json().catch(() => ({}));
      if (resp.status === 401) {
        setAuthModalOpen(true);
        return;
      }
      if (!resp.ok) {
        setBannerMsg({ tone: "red", text: body.error || `Action failed (HTTP ${resp.status})` });
        return;
      }
      setBannerMsg({
        tone: action === "approve" ? "green" : "yellow",
        text:
          action === "approve"
            ? `[APPROVED] ${track.title} recorded in review ledger (not published).`
            : action === "revoke"
              ? `[REVIEW] ${track.title} returned to the review queue.`
              : `[REJECTED] ${track.title} recorded in review ledger.`,
      });
      await refresh({ force: true });
    } finally {
      setRowBusyId(null);
    }
  };

  const openPublishForTrack = async (track: Track) => {
    if (transport !== "live") {
      setBannerMsg({ tone: "yellow", text: "Publication is available only on the live LAN server." });
      return;
    }
    if (!session.authenticated) {
      setAuthModalOpen(true);
      return;
    }
    setRowBusyId(track.id);
    setPublishError(null);
    try {
      const resp = await fetch(`/api/review/${encodeURIComponent(track.id)}/lrc`, { cache: "no-store" });
      if (resp.status === 401) {
        setAuthModalOpen(true);
        return;
      }
      if (!resp.ok) {
        setBannerMsg({ tone: "red", text: "Could not load staging LRC metadata for publication." });
        return;
      }
      const detail = (await resp.json()) as LrcDetailResponse;
      setPublishModal({ track, detail });
    } finally {
      setRowBusyId(null);
    }
  };

  const confirmPublish = async () => {
    if (!publishModal || !session.csrf_token) return;
    setPublishBusy(true);
    setPublishError(null);
    try {
      const resp = await fetch(
        `/api/review/${encodeURIComponent(publishModal.track.id)}/publish`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrf_token,
          },
          body: JSON.stringify({
            confirm_sha256: publishModal.detail.sha256,
            confirm_ack: true,
          }),
        }
      );
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setPublishError(body.error || `HTTP ${resp.status}`);
        return;
      }
      setBannerMsg({
        tone: "green",
        text: `[PUBLISHED] ${publishModal.detail.target_filename} written (SHA-256 ${String(body.target_sha256 || "").slice(0, 12)}).`,
      });
      setPublishModal(null);
      await refresh();
    } catch {
      setPublishError("Network error during publication.");
    } finally {
      setPublishBusy(false);
    }
  };

  const confirmRollback = async () => {
    if (!rollbackModal || !session.csrf_token) return;
    setRollbackBusy(true);
    setRollbackError(null);
    try {
      const resp = await fetch(
        `/api/publications/${encodeURIComponent(rollbackModal.id)}/rollback`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrf_token,
          },
          body: JSON.stringify({ confirm_ack: true }),
        }
      );
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setRollbackError(body.error || `HTTP ${resp.status}`);
        return;
      }
      setBannerMsg({
        tone: "yellow",
        text: `[ROLLED BACK] ${rollbackModal.id} :: ${body.detail || "Backup restored."}`,
      });
      setRollbackModal(null);
      await refresh();
    } catch {
      setRollbackError("Network error during rollback.");
    } finally {
      setRollbackBusy(false);
    }
  };

  // Telemetry derivations
  const sys = data?.system_resources;
  const gpu = data?.gpu;
  const vramPercent =
    gpu && gpu.total_mib > 0
      ? Math.round((gpu.used_mib / gpu.total_mib) * 1000) / 10
      : null;
  const rail = data ? scheduleRange(data.schedule.start, data.schedule.end) : null;

  const covTotal =
    data?.counts.existing_synchronized != null &&
    data?.counts.existing_plain != null &&
    data?.counts.missing_lyrics != null
      ? data.counts.existing_synchronized +
        data.counts.existing_plain +
        data.counts.missing_lyrics
      : null;

  const hostDisplay = data?.host || "THRSRV-Ubuntu";

  const appearanceOptions: Array<{
    mode: AppearanceMode;
    label: string;
    Icon: typeof Monitor;
  }> = [
    { mode: "system", label: "System", Icon: Monitor },
    { mode: "light", label: "Light", Icon: Sun },
    { mode: "dark", label: "Dark", Icon: Moon },
  ];

  return (
    <div className="cp-shell">
      {/* Terminal Header */}
      <header className="cp-header">
        <div className="cp-header-top">
          <div className="cp-brand">
            <div className="cp-title">LYRICS-SYNC :: CONTROL PANEL</div>
            <div className="cp-prompt">
              <span className="green-text">ubuntu@THRSRV-Ubuntu</span>
              <span className="grey-text">:</span>
              <span className="blue-text">~</span>
              <span className="grey-text">$</span>
              <span className="cp-host-meta">
                host={hostDisplay}
                {data?.kernel ? ` · linux ${data.kernel}` : ""}
              </span>
            </div>
          </div>

          <div className="cp-header-right">
            <div className="cp-status-strip">
              <span className={`tbadge tbadge-${connStatus.tone}`}>
                {connStatus.label}
              </span>
              <span className="cp-clock">
                {formatClockShort(now, timezone)} {timezone.split("/").pop()}
              </span>
              <span className="cp-fresh">{fresh.label}</span>
            </div>

            <div className="cp-header-actions">
              <div className="appearance-selector" role="group" aria-label="Appearance">
                <span className="appearance-label">APPEARANCE</span>
                {appearanceOptions.map(({ mode, label, Icon }) => (
                  <button
                    key={mode}
                    type="button"
                    className={`appearance-option ${appearance === mode ? "is-active" : ""}`}
                    aria-pressed={appearance === mode}
                    aria-label={`${label} appearance`}
                    title={`${label} appearance`}
                    onClick={() => setAppearance(mode)}
                  >
                    <Icon aria-hidden="true" size={13} strokeWidth={1.8} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="tbtn"
                onClick={() => void refresh()}
                disabled={loading}
              >
                {loading ? "[ SYNC... ]" : "[ REFRESH ]"}
              </button>
              {session.authenticated ? (
                <button
                  type="button"
                  className="tbtn tbtn-green"
                  onClick={() => void handleLogout()}
                >
                  [ ADMIN: {session.username} | LOGOUT ]
                </button>
              ) : (
                <button
                  type="button"
                  className="tbtn tbtn-yellow"
                  onClick={() => setAuthModalOpen(true)}
                >
                  [ AUTH: LOCKED ]
                </button>
              )}
            </div>
          </div>
        </div>

      </header>

      <main className="cp-main">
        {/* Global Alerts */}
        {error && (
          <div className="term-alert term-alert-red">
            [ERROR] {error} {data ? "Showing last collected snapshot." : ""}
          </div>
        )}
        {transport === "snapshot" && data && (
          <div className="term-alert term-alert-blue">
            [SNAPSHOT] Manus preview snapshot mode. Live audio playback, editing, approval, and publication run on your LAN at http://192.168.1.200:8791.
          </div>
        )}
        {data && data.warnings.length > 0 && (
          <div className="term-alert term-alert-yellow">
            [WARN] {data.warnings.join(" · ")}
          </div>
        )}
        {bannerMsg && (
          <div className={`term-alert term-alert-${bannerMsg.tone}`}>
            <span>{bannerMsg.text}</span>
            <button
              type="button"
              className="tbtn-xs"
              onClick={() => setBannerMsg(null)}
            >
              [ DISMISS ]
            </button>
          </div>
        )}

        {!data ? (
          <section className="tpanel">
            <div className="tpanel-head">
              <h2>[ INITIALIZING TELEMETRY ]</h2>
            </div>
            <div className="wb-placeholder">
              {loading ? "Reading /api/status from THRSRV-Ubuntu..." : "Waiting for status snapshot."}
            </div>
          </section>
        ) : (
          <>
            {/* BAND 1: [ LIBRARY OVERVIEW ] */}
            <section id="sec-library" className="tpanel">
              <div className="tpanel-head">
                <h2>[ LIBRARY OVERVIEW ]</h2>
                <div className="tpanel-controls">
                  <TBadge
                    state={data.publication_enabled === false ? "disabled" : "running"}
                    customLabel={
                      data.publication_enabled === false
                        ? "AUTO-PUBLISH: [DISABLED]"
                        : "AUTO-PUBLISH: [ENABLED]"
                    }
                  />
                </div>
              </div>

              <div className="kpi-grid">
                <div className="kpi-cell">
                  <span className="kpi-k">LIBRARY TRACKS</span>
                  <strong className="kpi-v">{count(data.counts.library_total)}</strong>
                  <span className="kpi-sub">JellyMusic scan</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-k">SYNCHRONIZED</span>
                  <strong className="kpi-v green-text">{count(data.counts.existing_synchronized)}</strong>
                  <span className="kpi-sub">Active .lrc w/ timestamps</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-k">PLAIN / MISSING</span>
                  <strong className="kpi-v">
                    {count(data.counts.existing_plain)} / {count(data.counts.missing_lyrics)}
                  </strong>
                  <span className="kpi-sub">Un-synced library files</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-k">AI PENDING</span>
                  <strong className="kpi-v blue-text">{count(data.counts.ai_pending)}</strong>
                  <span className="kpi-sub">Eligible discovery queue</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-k">REVIEW QUEUE</span>
                  <strong className="kpi-v yellow-text">{count(data.counts.staged_review)}</strong>
                  <span className="kpi-sub">Awaiting human check</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-k">APPROVED</span>
                  <strong className="kpi-v green-text">{count(data.counts.approved ?? 0)}</strong>
                  <span className="kpi-sub">Ready for explicit publish</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-k">PUBLISHED</span>
                  <strong className="kpi-v green-text">{count(data.counts.published ?? 0)}</strong>
                  <span className="kpi-sub">Written to library</span>
                </div>
                <div className="kpi-cell">
                  <span className="kpi-k">REJECTED / INSTR</span>
                  <strong className="kpi-v red-text">
                    {count(data.counts.rejected_review ?? 0)} / {count(data.counts.rejected)}
                  </strong>
                  <span className="kpi-sub">Review / instrumental</span>
                </div>
              </div>

              {covTotal != null && covTotal > 0 && (
                <div className="cov-bar-wrap">
                  <div className="cov-bar" role="img" aria-label="Library lyrics coverage breakdown">
                    <span
                      className="cov-sync"
                      style={{ width: `${((data.counts.existing_synchronized || 0) / covTotal) * 100}%` }}
                    />
                    <span
                      className="cov-plain"
                      style={{ width: `${((data.counts.existing_plain || 0) / covTotal) * 100}%` }}
                    />
                    <span
                      className="cov-miss"
                      style={{ width: `${((data.counts.missing_lyrics || 0) / covTotal) * 100}%` }}
                    />
                  </div>
                  <div className="cov-legend">
                    <span><i className="dot-green" /> Synchronized: {count(data.counts.existing_synchronized)}</span>
                    <span><i className="dot-yellow" /> Plain: {count(data.counts.existing_plain)}</span>
                    <span><i className="dot-grey" /> Missing: {count(data.counts.missing_lyrics)}</span>
                    <span>Ledger total: {count(data.counts.ledger_total)} (historical pilots excluded)</span>
                  </div>
                </div>
              )}
            </section>

            {/* BAND 2: [ SYSTEM RESOURCES ] + [ SERVICE STATUS ] */}
            <div className="grid-2col">
              <section id="sec-resources" className="tpanel">
                <div className="tpanel-head">
                  <h2>[ SYSTEM RESOURCES ]</h2>
                  <span className="tpanel-sub">htop telemetry :: live host</span>
                </div>
                <div className="meters-stack">
                  <SegmentedMeter
                    label="CPU"
                    percent={sys?.cpu_percent}
                    primaryValue={
                      sys?.cpu_percent != null ? `${sys.cpu_percent.toFixed(0)}%` : "N/A"
                    }
                    meta={[
                      sys?.cpu_cores ? `${sys.cpu_cores} cores` : null,
                      sys?.cpu_temp_c != null ? `temp ${sys.cpu_temp_c.toFixed(1)}°C` : null,
                      sys?.load_avg ? `load ${sys.load_avg.join(" ")}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Host CPU counters"}
                  />
                  <SegmentedMeter
                    label="RAM"
                    percent={sys?.ram_used_percent}
                    primaryValue={
                      sys?.ram_used_percent != null && sys.ram_used_mib != null && sys.ram_total_mib != null
                        ? `${formatGiB(sys.ram_used_mib)} / ${formatGiB(sys.ram_total_mib)} (${sys.ram_used_percent.toFixed(0)}%)`
                        : "N/A"
                    }
                    meta={
                      sys?.ram_available_mib != null
                        ? `available ${formatGiB(sys.ram_available_mib)} (${count(Math.round(sys.ram_available_mib))} MiB free)`
                        : sys?.ram_used_mib != null
                          ? `${count(Math.round(sys.ram_used_mib))} / ${count(Math.round(sys.ram_total_mib || 0))} MiB`
                          : "Memory counters unavailable"
                    }
                  />
                  <SegmentedMeter
                    label="GPU"
                    percent={gpu?.utilization_percent}
                    primaryValue={
                      gpu ? `${gpu.utilization_percent.toFixed(0)}%` : "N/A"
                    }
                    meta={
                      [
                        gpu?.name || "N/A",
                        `temp ${gpu?.temp_c != null ? `${gpu.temp_c.toFixed(0)}°C` : "N/A"}`,
                        `power ${gpu?.power_draw_w != null ? gpu.power_draw_w.toFixed(0) : "N/A"} / ${gpu?.power_limit_w != null ? gpu.power_limit_w.toFixed(0) : "N/A"} W`,
                      ].join(" · ")
                    }
                  />
                  <SegmentedMeter
                    label="VRAM"
                    percent={vramPercent}
                    accent="blue"
                    primaryValue={
                      gpu && vramPercent != null
                        ? `${formatGiB(gpu.used_mib)} / ${formatGiB(gpu.total_mib)} (${vramPercent.toFixed(0)}%)`
                        : "N/A"
                    }
                    meta={
                      gpu
                        ? `free ${formatGiB(gpu.free_mib ?? Math.max(0, gpu.total_mib - gpu.used_mib))} · min_free_policy 4,096 MiB`
                        : "N/A"
                    }
                  />
                  <SegmentedMeter
                    label={`DISK (${sys?.disk?.mount || "/"})`}
                    percent={sys?.disk?.used_percent}
                    accent="blue"
                    primaryValue={
                      sys?.disk
                        ? `${sys.disk.used_percent.toFixed(1)}% (${count(sys.disk.used_gib)} / ${count(sys.disk.total_gib)} GiB)`
                        : "—"
                    }
                    meta={
                      sys?.disk
                        ? [
                            `avail ${count(sys.disk.available_gib)} GiB`,
                            sys.disk.nvme_temp_c != null
                              ? `nvme ${sys.disk.nvme_temp_c.toFixed(1)}°C`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")
                        : "Disk telemetry unavailable"
                    }
                  />
                </div>
              </section>

              <section id="sec-services" className="tpanel">
                <div className="tpanel-head">
                  <h2>[ SERVICE STATUS ]</h2>
                  <span className="tpanel-sub">systemd & containers</span>
                </div>
                <table className="ttable">
                  <thead>
                    <tr>
                      <th>UNIT / SERVICE</th>
                      <th>STATE</th>
                      <th>DETAIL</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>ai-staging.service</td>
                      <td>
                        <TBadge
                          state={
                            data.service.state === "running"
                              ? "processing"
                              : data.service.state
                          }
                        />
                      </td>
                      <td>
                        {data.service.active}/{data.service.sub} · workers={count(data.service.worker_count)}
                      </td>
                    </tr>
                    <tr>
                      <td>ai-staging.timer</td>
                      <td>
                        <TBadge
                          state={data.schedule.timer_active ? "active" : "disabled"}
                        />
                      </td>
                      <td>
                        {data.schedule.timer_enabled ? "enabled" : "disabled"} · next{" "}
                        {formatDate(data.schedule.next_run_utc, timezone)}
                      </td>
                    </tr>
                    <tr>
                      <td>lrclib.service</td>
                      <td>
                        <TBadge state={data.lrclib.service.active} />
                      </td>
                      <td>
                        timer={data.lrclib.timer.active} · writes={count(data.lrclib.writes)} · no_match={count(data.lrclib.no_match)}
                      </td>
                    </tr>
                    {data.health.map((h, i) => (
                      <tr key={`${h.name}-${i}`}>
                        <td>{h.name}</td>
                        <td>
                          <TBadge state={h.state === "healthy" ? "running" : h.state} />
                        </td>
                        <td>{h.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </div>

            {/* BAND 3: [ CURRENT PROCESSING ] + [ SCHEDULER ] + [ LAST RUN SUMMARY ] */}
            <div className="grid-3col">
              <section id="sec-processing" className="tpanel">
                <div className="tpanel-head">
                  <h2>[ CURRENT PROCESSING ]</h2>
                  <TBadge
                    state={
                      data.service.state === "running" ? "processing" : data.service.state
                    }
                  />
                </div>
                {data.service.state === "running" && data.service.current_track ? (
                  <div className="kv-table">
                    <div>
                      <span>TRACK</span>
                      <strong className="blue-text">{data.service.current_track.title}</strong>
                    </div>
                    <div>
                      <span>ARTIST</span>
                      <strong>{data.service.current_track.artist || "—"}</strong>
                    </div>
                    <div>
                      <span>STAGE</span>
                      <strong className="green-text">{data.service.heartbeat_stage || "processing"}</strong>
                    </div>
                    <div>
                      <span>WORKERS</span>
                      <strong>{count(data.service.worker_count)} active container</strong>
                    </div>
                    <div>
                      <span>HEARTBEAT</span>
                      <strong>{formatDate(data.service.heartbeat_utc, timezone)}</strong>
                    </div>
                  </div>
                ) : (
                  <div className="kv-table">
                    <div>
                      <span>WORKER</span>
                      <strong className="yellow-text">Standby (0 active containers)</strong>
                    </div>
                    <div>
                      <span>WINDOW</span>
                      <strong>
                        {data.schedule.in_window ? "Inside schedule window" : "Outside schedule window"}
                      </strong>
                    </div>
                    <div>
                      <span>LAST STAGE</span>
                      <strong>{data.service.heartbeat_stage || "Not recorded"}</strong>
                    </div>
                    <div>
                      <span>HEARTBEAT</span>
                      <strong>{formatDate(data.service.heartbeat_utc, timezone)}</strong>
                    </div>
                  </div>
                )}
              </section>

              <section id="sec-scheduler" className="tpanel">
                <div className="tpanel-head">
                  <h2>[ SCHEDULER ]</h2>
                  <TBadge state={data.schedule.in_window ? "active" : "idle"} />
                </div>
                <div className="sched-window">
                  <strong>
                    {data.schedule.start} – {data.schedule.end}
                  </strong>
                  <span className="grey-text">{timezone}</span>
                </div>
                <div className="sched-rail" role="img" aria-label="24-hour daily processing schedule">
                  {rail && (
                    <span
                      className="sched-fill"
                      style={{ left: `${rail.left}%`, width: `${rail.width}%` }}
                    />
                  )}
                  {Array.from({ length: 24 }, (_, idx) => (
                    <i key={idx} />
                  ))}
                </div>
                <div className="sched-ticks">
                  <span>00</span>
                  <span>06</span>
                  <span>12</span>
                  <span>18</span>
                  <span>24</span>
                </div>
                <div className="kv-table">
                  <div>
                    <span>NEXT RUN</span>
                    <strong>{formatDate(data.schedule.next_run_utc, timezone)}</strong>
                  </div>
                  <div>
                    <span>CONCURRENCY</span>
                    <strong>
                      {data.schedule.sequential ? "Sequential" : "Parallel"} · max {data.schedule.max_heavy_jobs} heavy job
                    </strong>
                  </div>
                </div>
              </section>

              <section id="sec-lastrun" className="tpanel">
                <div className="tpanel-head">
                  <h2>[ LAST RUN SUMMARY ]</h2>
                  <TBadge
                    state={data.last_run.status === "completed" ? "active" : data.last_run.status}
                    customLabel={
                      data.last_run.status === "completed"
                        ? "[COMPLETED]"
                        : statusToken(data.last_run.status).label
                    }
                  />
                </div>
                <div className="kv-table">
                  <div>
                    <span>STARTED</span>
                    <strong>{formatDate(data.last_run.started_utc, timezone)}</strong>
                  </div>
                  <div>
                    <span>FINISHED</span>
                    <strong>{formatDate(data.last_run.finished_utc, timezone)}</strong>
                  </div>
                  <div>
                    <span>PROCESSED</span>
                    <strong className="green-text">{count(data.last_run.processed)}</strong>
                  </div>
                  <div>
                    <span>FAILED / DEFERRED</span>
                    <strong>
                      <span className={data.last_run.failed ? "red-text" : ""}>
                        {count(data.last_run.failed)}
                      </span>
                      {" / "}
                      <span className={data.last_run.deferred ? "yellow-text" : ""}>
                        {count(data.last_run.deferred)}
                      </span>
                    </strong>
                  </div>
                  <div>
                    <span>STOP REASON</span>
                    <strong className="blue-text">{data.last_run.stopped_reason || "—"}</strong>
                  </div>
                </div>
              </section>
            </div>

            {/* BAND 4: [ PENDING TRACKS ] */}
            <section id="sec-pending" className="tpanel">
              <div className="tpanel-head">
                <h2>[ PENDING TRACKS ]</h2>
                <div className="tpanel-controls">
                  <span className="tpanel-sub">
                    {count(data.pending.length)} eligible tracks
                  </span>
                  <input
                    type="search"
                    className="term-input"
                    placeholder="filter pending..."
                    value={pendingQuery}
                    onChange={e => {
                      setPendingQuery(e.target.value);
                      setPendingPage(1);
                    }}
                    aria-label="Filter pending tracks"
                  />
                </div>
              </div>
              {pendingPaged.items.length === 0 ? (
                <div className="empty-inline">
                  [QUEUE EMPTY] No eligible tracks waiting for the next midnight AI staging window.
                </div>
              ) : (
                <>
                  <div className="table-scroll">
                    <table className="ttable">
                      <thead>
                        <tr>
                          <th>TRACK</th>
                          <th>ARTIST</th>
                          <th>EXISTING LRC</th>
                          <th>STATE</th>
                          <th>TRACK ID</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pendingPaged.items.map(t => (
                          <tr key={t.id}>
                            <td><strong>{t.title}</strong></td>
                            <td>{t.artist || "—"}</td>
                            <td>{t.existing_lrc_kind || t.detail || "missing"}</td>
                            <td><TBadge state={t.state} /></td>
                            <td className="grey-text">{t.id.slice(0, 12)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="tpager">
                    <span>
                      {(pendingPaged.page - 1) * 5 + 1}–{Math.min(pendingPaged.page * 5, pendingFiltered.length)} of {count(pendingFiltered.length)}
                    </span>
                    <div>
                      <button
                        type="button"
                        className="tbtn-xs"
                        disabled={pendingPaged.page <= 1}
                        onClick={() => setPendingPage(p => p - 1)}
                      >
                        [ PREV ]
                      </button>
                      <span>
                        {pendingPaged.page}/{pendingPaged.pages}
                      </span>
                      <button
                        type="button"
                        className="tbtn-xs"
                        disabled={pendingPaged.page >= pendingPaged.pages}
                        onClick={() => setPendingPage(p => p + 1)}
                      >
                        [ NEXT ]
                      </button>
                    </div>
                  </div>
                </>
              )}
            </section>

            {/* BAND 5: [ LYRICS REVIEW QUEUE ] + Integrated Workbench */}
            <section id="sec-review" className="tpanel">
              <div className="tpanel-head">
                <h2>[ LYRICS REVIEW QUEUE ]</h2>
                <div className="tpanel-controls">
                  <input
                    type="search"
                    className="term-input"
                    placeholder="search title, artist, lang, ID..."
                    value={reviewQuery}
                    onChange={e => {
                      setReviewQuery(e.target.value);
                      setReviewPage(1);
                    }}
                    aria-label="Search review queue"
                  />
                  <select
                    className="term-select"
                    value={reviewStatus}
                    onChange={e => {
                      setReviewStatus(e.target.value);
                      setReviewPage(1);
                    }}
                    aria-label="Filter review queue by status"
                  >
                    <option value="all">ALL ({count(data.ledger.length)})</option>
                    <option value="review">[REVIEW] ({count(data.counts.staged_review)})</option>
                    <option value="approved">[APPROVED] ({count(data.counts.approved ?? 0)})</option>
                    <option value="rejected">[REJECTED] ({count(data.counts.rejected_review ?? 0)})</option>
                    <option value="published">[PUBLISHED] ({count(data.counts.published ?? 0)})</option>
                    <option value="rejected_instrumental">[INSTRUMENTAL] ({count(data.counts.rejected)})</option>
                  </select>
                  <button
                    type="button"
                    className={`tbtn ${flaggedOnly ? "tbtn-yellow" : ""}`}
                    onClick={() => {
                      setFlaggedOnly(v => !v);
                      setReviewPage(1);
                    }}
                  >
                    [ FLAGGED ONLY: {flaggedOnly ? "ON" : "OFF"} ]
                  </button>
                </div>
              </div>

              {selectedTrack && editorLocation === "review" && (
                <LyricsWorkbench
                  track={selectedTrack}
                  initialTab={workbenchTab}
                  transport={transport}
                  timezone={timezone}
                  session={session}
                  onRequireAuth={() => setAuthModalOpen(true)}
                  onActionComplete={() => refresh({ force: true })}
                  onRevisionSaved={message => setBannerMsg({ tone: "green", text: message })}
                  onOpenPublish={(t, d) => {
                    setPublishError(null);
                    setPublishModal({ track: t, detail: d });
                  }}
                  onClose={() => setSelectedTrack(null)}
                />
              )}

              {reviewPaged.items.length === 0 ? (
                <div className="empty-inline">
                  -- no tracks match the current review filter --
                </div>
              ) : (
                <>
                  <div className="table-scroll">
                    <table className="ttable lyrics-queue-table review-queue-table">
                      <thead>
                        <tr>
                          <th>TRACK / ARTIST</th>
                          <th>STATUS</th>
                          <th>LANG / MODEL</th>
                          <th>LINES</th>
                          <th>SIGNALS</th>
                          <th>ACTIONS</th>
                        </tr>
                      </thead>
                      <tbody>
                        {reviewPaged.items.map(t => {
                          const effState = t.review_state || t.state;
                          const dl = artifactUrl(t, transport);
                          const isSelected = selectedTrack?.id === t.id;
                          const hasArtifact = Boolean(t.artifact_available);
                          const isInstr = t.state === "rejected_instrumental";
                          return (
                            <tr
                              key={t.id}
                              className={isSelected ? "row-selected" : undefined}
                            >
                              <td>
                                <div className="track-cell">
                                  <strong>{t.title}</strong>
                                  <span className="grey-text">
                                    {t.artist || "—"} · {t.id.slice(0, 10)}
                                    {t.version_count ? ` · v${t.version_count}` : ""}
                                  </span>
                                </div>
                              </td>
                              <td>
                                <TBadge state={effState} />
                              </td>
                              <td>
                                {t.language || "—"} / {t.method || "—"}
                              </td>
                              <td>{count(t.line_count)}</td>
                              <td>
                                {t.signals?.length || t.phrase_hits?.length ? (
                                  <span className="yellow-text">
                                    {(t.signals?.length || 0) + (t.phrase_hits?.length || 0)} flag
                                  </span>
                                ) : (
                                  <span className="grey-text">none</span>
                                )}
                              </td>
                              <td className="action-cell"><div className="action-buttons">
                                <button
                                  type="button"
                                  className="tbtn-xs tbtn-blue"
                                  disabled={!hasArtifact && isInstr}
                                  onClick={() => {
                                    setSelectedTrack(t);
                                    setEditorLocation("review");
                                    setWorkbenchTab("sync");
                                  }}
                                >
                                  [ PLAY ]
                                </button>
                                <button
                                  type="button"
                                  className="tbtn-xs"
                                  disabled={!hasArtifact}
                                  onClick={() => {
                                    setSelectedTrack(t);
                                    setEditorLocation("review");
                                    setWorkbenchTab("edit");
                                  }}
                                >
                                  [ EDIT ]
                                </button>
                                {dl ? (
                                  <a className="tbtn-xs" href={dl} download>
                                    [ DOWNLOAD LRC ]
                                  </a>
                                ) : (
                                  <button type="button" className="tbtn-xs" disabled>
                                    [ DOWNLOAD LRC ]
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="tbtn-xs tbtn-green"
                                  disabled={!hasArtifact || rowBusyId === t.id}
                                  onClick={() => void quickReviewAction(t, "approve")}
                                >
                                  [ APPROVE ]
                                </button>
                                <button
                                  type="button"
                                  className="tbtn-xs tbtn-red"
                                  disabled={!hasArtifact || rowBusyId === t.id}
                                  onClick={() => void quickReviewAction(t, "reject")}
                                >
                                  [ REJECT ]
                                </button>
                                <button
                                  type="button"
                                  className="tbtn-xs tbtn-green"
                                  disabled={!hasArtifact || rowBusyId === t.id}
                                  onClick={() => void openPublishForTrack(t)}
                                >
                                  [ PUBLISH ]
                                </button>
                              </div></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className="tpager">
                    <span>
                      {(reviewPaged.page - 1) * 5 + 1}–{Math.min(reviewPaged.page * 5, reviewFiltered.length)} of {count(reviewFiltered.length)} records
                    </span>
                    <div>
                      <button
                        type="button"
                        className="tbtn-xs"
                        disabled={reviewPaged.page <= 1}
                        onClick={() => setReviewPage(p => p - 1)}
                      >
                        [ PREV ]
                      </button>
                      <span>
                        {reviewPaged.page}/{reviewPaged.pages}
                      </span>
                      <button
                        type="button"
                        className="tbtn-xs"
                        disabled={reviewPaged.page >= reviewPaged.pages}
                        onClick={() => setReviewPage(p => p + 1)}
                      >
                        [ NEXT ]
                      </button>
                    </div>
                  </div>
                </>
              )}
            </section>

            {/* BAND 6: [ RECENT APPROVED LYRICS ] */}
            <section id="sec-approved" className="tpanel">
              <div className="tpanel-head">
                <h2>[ RECENT APPROVED LYRICS ]</h2>
                <span className="tpanel-sub">{count(approvedTracks.length)} approved candidates</span>
              </div>
              <div className="approved-notice">
                Approved candidates are staged only. They are not published to Jellyfin until an operator confirms [ PUBLISH ].
              </div>
              {approvedTracks.length === 0 ? (
                <div className="empty-inline">-- no approved lyric candidates --</div>
              ) : (
                <>
                  <div className="table-scroll">
                    <table className="ttable lyrics-queue-table approved-queue-table">
                      <thead>
                        <tr>
                          <th>TRACK / ARTIST</th>
                          <th>APPROVED DATE / TIME</th>
                          <th>ACTIONS</th>
                        </tr>
                      </thead>
                      <tbody>
                        {approvedPaged.items.map(t => {
                          const pub = (data.publications || []).find(p => p.track_id === t.id && !p.rolled_back) ||
                            (data.publications || []).find(p => p.track_id === t.id);
                          const published = t.review_state === "published" || pub?.status === "written";
                          const dl = artifactUrl(t, transport);
                          const selected = selectedTrack?.id === t.id && editorLocation === "approved";
                          return (
                            <React.Fragment key={t.id}>
                              <tr className={selected ? "row-selected" : undefined}>
                                <td>
                                  <div className="track-cell">
                                    <strong>{t.title}</strong>
                                    <span className="grey-text">{t.artist || "Unknown artist"}</span>
                                  </div>
                                </td>
                                <td>{formatDate(t.review_updated_utc, timezone)}</td>
                                <td className="action-cell"><div className="action-buttons">
                                  <button type="button" className="tbtn-xs tbtn-blue" disabled={!t.audio_available} onClick={() => { setSelectedTrack(t); setEditorLocation("approved"); setWorkbenchTab("sync"); }}>[ PLAY ]</button>
                                  <button type="button" className="tbtn-xs" disabled={!t.artifact_available} onClick={() => { setSelectedTrack(t); setEditorLocation("approved"); setWorkbenchTab("sync"); }}>[ VIEW LYRICS ]</button>
                                  {dl ? <a className="tbtn-xs" href={dl} download>[ DOWNLOAD LRC ]</a> : <button type="button" className="tbtn-xs" disabled>[ DOWNLOAD LRC ]</button>}
                                  <button type="button" className="tbtn-xs" disabled={!t.artifact_available} onClick={() => { setSelectedTrack(t); setEditorLocation("approved"); setWorkbenchTab("edit"); }}>[ EDIT ]</button>
                                  {!published && <button type="button" className="tbtn-xs tbtn-green" disabled={!t.artifact_available || rowBusyId === t.id} onClick={() => void openPublishForTrack(t)}>[ PUBLISH ]</button>}
                                  {!published && <button type="button" className="tbtn-xs tbtn-yellow" disabled={rowBusyId === t.id} onClick={() => void quickReviewAction(t, "revoke")}>[ REVOKE APPROVAL ]</button>}
                                  {published && pub && !pub.rolled_back && <button type="button" className="tbtn-xs tbtn-yellow" onClick={() => { setRollbackError(null); setRollbackModal(pub); }}>[ ROLLBACK ]</button>}
                                </div></td>
                              </tr>
                              {selected && (
                                <tr className="inline-editor-row row-selected">
                                  <td colSpan={3}>
                                    <LyricsWorkbench
                                      track={t}
                                      initialTab={workbenchTab}
                                      transport={transport}
                                      timezone={timezone}
                                      session={session}
                                      onRequireAuth={() => setAuthModalOpen(true)}
                                      onActionComplete={() => refresh({ force: true })}
                                      onRevisionSaved={message => setBannerMsg({ tone: "green", text: message })}
                                      onOpenPublish={(track, detail) => {
                                        setPublishError(null);
                                        setPublishModal({ track, detail });
                                      }}
                                      onClose={() => setSelectedTrack(null)}
                                    />
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className="tpager">
                    <span>{(approvedPaged.page - 1) * 5 + 1}–{Math.min(approvedPaged.page * 5, approvedTracks.length)} of {count(approvedTracks.length)} records</span>
                    <div>
                      <button type="button" className="tbtn-xs" disabled={approvedPaged.page <= 1} onClick={() => setApprovedPage(p => p - 1)}>[ PREV ]</button>
                      <span>{approvedPaged.page}/{approvedPaged.pages}</span>
                      <button type="button" className="tbtn-xs" disabled={approvedPaged.page >= approvedPaged.pages} onClick={() => setApprovedPage(p => p + 1)}>[ NEXT ]</button>
                    </div>
                  </div>
                </>
              )}
            </section>

            {/* BAND 7: [ PUBLICATION HISTORY ] */}
            <section id="sec-publications" className="tpanel">
              <div className="tpanel-head">
                <h2>[ PUBLICATION HISTORY ]</h2>
                <span className="tpanel-sub">
                  {count(data.publications?.length ?? 0)} audit entries
                </span>
              </div>
              {!data.publications || data.publications.length === 0 ? (
                <div className="empty-inline">
                  No publication events recorded yet. Staged candidates stay outside the music library until explicitly published.
                </div>
              ) : (
                <>
                <div className="table-scroll">
                  <table className="ttable">
                    <thead>
                      <tr>
                        <th>TIMESTAMP</th>
                        <th>TRACK</th>
                        <th>TARGET FILE</th>
                        <th>STATUS</th>
                        <th>SHA-256</th>
                        <th>OPERATOR / NOTE</th>
                        <th>ACTION</th>
                      </tr>
                    </thead>
                    <tbody>
                      {publicationPaged.items.map(pub => (
                        <tr key={pub.id}>
                          <td>{formatDate(pub.timestamp_utc, timezone)}</td>
                          <td>
                            <strong>{pub.title || pub.track_id}</strong>
                            {pub.artist ? <span className="grey-text"> / {pub.artist}</span> : null}
                          </td>
                          <td className="blue-text">{pub.target_filename || "—"}</td>
                          <td>
                            <TBadge
                              state={pub.rolled_back ? "rolled_back" : pub.status}
                            />
                          </td>
                          <td className="grey-text">
                            {(pub.target_sha256 || pub.candidate_sha256 || "—").slice(0, 12)}
                          </td>
                          <td className="grey-text">
                            {pub.operator ? `${pub.operator}` : "system"}
                            {pub.reason ? ` :: ${pub.reason}` : ""}
                          </td>
                          <td className="action-cell">
                            {pub.status === "written" && !pub.rolled_back ? (
                              <button
                                type="button"
                                className="tbtn-xs tbtn-yellow"
                                onClick={() => {
                                  if (transport !== "live") {
                                    setBannerMsg({ tone: "yellow", text: "Rollback requires the live LAN server." });
                                    return;
                                  }
                                  if (!session.authenticated) {
                                    setAuthModalOpen(true);
                                    return;
                                  }
                                  setRollbackError(null);
                                  setRollbackModal(pub);
                                }}
                              >
                                [ ROLLBACK ]
                              </button>
                            ) : (
                              <span className="grey-text">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="tpager">
                  <span>{(publicationPaged.page - 1) * 5 + 1}–{Math.min(publicationPaged.page * 5, data.publications.length)} of {count(data.publications.length)} records</span>
                  <div>
                    <button type="button" className="tbtn-xs" disabled={publicationPaged.page <= 1} onClick={() => setPublicationPage(p => p - 1)}>[ PREV ]</button>
                    <span>{publicationPaged.page}/{publicationPaged.pages}</span>
                    <button type="button" className="tbtn-xs" disabled={publicationPaged.page >= publicationPaged.pages} onClick={() => setPublicationPage(p => p + 1)}>[ NEXT ]</button>
                  </div>
                </div>
                </>
              )}
            </section>

            {/* BAND 7: [ ACTIVITY LOG ] */}
            <ActivityLogPanel
              entries={data.activity_log || []}
              timezone={timezone}
              transport={transport}
            />

            {/* BAND 8: [ SYSTEM SETTINGS ] */}
            <section id="sec-settings" className="tpanel">
              <div className="tpanel-head">
                <h2>[ SYSTEM SETTINGS ]</h2>
                <span className="tpanel-sub">guardrails & runtime policy (read-only)</span>
              </div>
              <div className="grid-3col settings-grid">
                <div className="kv-table">
                  <div>
                    <span>AUTO PUBLICATION</span>
                    <TBadge
                      state={data.publication_enabled === false ? "disabled" : "running"}
                    />
                  </div>
                  <div>
                    <span>SYNC LYRICS PROTECTION</span>
                    <strong className="green-text">ENFORCED</strong>
                  </div>
                  <div>
                    <span>AUDIO FILE ACCESS</span>
                    <strong className="green-text">READ-ONLY</strong>
                  </div>
                  <div>
                    <span>OPERATOR AUTH</span>
                    <strong>
                      {session.authenticated
                        ? `Jellyfin Admin (${session.username})`
                        : "Locked (read-only mode)"}
                    </strong>
                  </div>
                </div>

                <div className="kv-table">
                  <div>
                    <span>DEFAULT MODEL</span>
                    <strong>{data.policy.default_model}</strong>
                  </div>
                  <div>
                    <span>ESCALATION</span>
                    <strong>{data.policy.escalation.join(" -> ") || "—"}</strong>
                  </div>
                  <div>
                    <span>DEMUCS VOCAL SEP</span>
                    <strong>{data.policy.demucs}</strong>
                  </div>
                  <div>
                    <span>HALLUCINATION POLICY</span>
                    <strong>{data.policy.flag_only ? "Flag-only review" : "Filter"}</strong>
                  </div>
                </div>

                <div className="kv-table">
                  <div>
                    <span>LRCLIB LAST RUN</span>
                    <strong>{formatDate(data.lrclib.last_run_utc, timezone)}</strong>
                  </div>
                  <div>
                    <span>LRCLIB QUERIED / WRITES</span>
                    <strong>
                      {count(data.lrclib.queried)} / {count(data.lrclib.writes)}
                    </strong>
                  </div>
                  <div>
                    <span>LRCLIB NO-MATCH / ERR</span>
                    <strong>
                      {count(data.lrclib.no_match)} / {count(data.lrclib.errors)}
                    </strong>
                  </div>
                  <div>
                    <span>HISTORICAL PILOTS</span>
                    <button
                      type="button"
                      className="tbtn-xs"
                      onClick={() => setShowHistorical(v => !v)}
                    >
                      [{showHistorical ? "HIDE" : "SHOW"} {count(data.history.length)}]
                    </button>
                  </div>
                </div>
              </div>

              {showHistorical && data.history.length > 0 && (
                <div className="historical-drawer">
                  <div className="tpanel-sub">
                    HISTORICAL PILOT REPORTS (SEPARATE FROM CURRENT LEDGER)
                  </div>
                  <div className="table-scroll">
                    <table className="ttable">
                      <thead>
                        <tr>
                          <th>TRACK</th>
                          <th>ARTIST</th>
                          <th>STATE</th>
                          <th>MODEL</th>
                          <th>DURATION</th>
                          <th>UPDATED</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.history.map((h, i) => (
                          <tr key={`${h.id}-${i}`}>
                            <td>{h.title}</td>
                            <td>{h.artist || "—"}</td>
                            <td><TBadge state={h.state} /></td>
                            <td>{h.method || "—"}</td>
                            <td>{duration(h.duration_seconds)}</td>
                            <td>{formatDate(h.updated_utc, timezone)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </main>

      {/* Modals */}
      <OperatorAuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={s => {
          setSession(s);
          setAuthModalOpen(false);
          setBannerMsg({
            tone: "green",
            text: `Operator session unlocked for Jellyfin administrator "${s.username}".`,
          });
        }}
      />

      <PublishConfirmModal
        track={publishModal?.track || null}
        detail={publishModal?.detail || null}
        busy={publishBusy}
        error={publishError}
        onClose={() => {
          if (!publishBusy) setPublishModal(null);
        }}
        onConfirm={() => void confirmPublish()}
      />

      <RollbackConfirmModal
        record={rollbackModal}
        busy={rollbackBusy}
        error={rollbackError}
        onClose={() => {
          if (!rollbackBusy) setRollbackModal(null);
        }}
        onConfirm={() => void confirmRollback()}
      />
    </div>
  );
}
