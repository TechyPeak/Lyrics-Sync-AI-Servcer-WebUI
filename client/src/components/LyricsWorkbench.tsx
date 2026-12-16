import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AuthSession,
  DashboardData,
  LrcDetailResponse,
  Track,
} from "@shared/dashboard";
import {
  activeLrcIndex,
  artifactUrl,
  duration,
  formatDate,
  formatLrcTimestamp,
  isArabicText,
  parseLrc,
  statusToken,
} from "@/lib/dashboard";

type WorkbenchTab = "sync" | "edit" | "versions";
type DirMode = "auto" | "rtl" | "ltr";

export function LyricsWorkbench({
  track,
  initialTab,
  transport,
  timezone,
  session,
  onRequireAuth,
  onActionComplete,
  onRevisionSaved,
  onOpenPublish,
  onClose,
}: {
  track: Track;
  initialTab: WorkbenchTab;
  transport: DashboardData["transport"];
  timezone: string;
  session: AuthSession;
  onRequireAuth: () => void;
  onActionComplete: () => Promise<void>;
  onRevisionSaved?: (message: string) => void;
  onOpenPublish: (track: Track, detail: LrcDetailResponse) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<WorkbenchTab>(initialTab);
  const [dirMode, setDirMode] = useState<DirMode>("auto");
  const [detail, setDetail] = useState<LrcDetailResponse | null>(null);
  const [rawLrc, setRawLrc] = useState<string>("");
  const [editorText, setEditorText] = useState<string>("");
  const [editNote, setEditNote] = useState<string>("");
  const [loadingLrc, setLoadingLrc] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "green" | "red" | "yellow"; text: string } | null>(null);
  const [versionPreview, setVersionPreview] = useState<{ id: string; content: string } | null>(null);

  // Audio player state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [followSync, setFollowSync] = useState(true);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, track.id]);

  // Load LRC content: authenticated full detail if logged in on live LAN, otherwise read-only inline artifact
  const loadLrc = async () => {
    setLoadingLrc(true);
    setNotice(null);
    setVersionPreview(null);
    try {
      if (transport === "live" && session.authenticated) {
        const resp = await fetch(`/api/review/${encodeURIComponent(track.id)}/lrc`, {
          cache: "no-store",
        });
        if (resp.ok) {
          const data = (await resp.json()) as LrcDetailResponse;
          setDetail(data);
          setRawLrc(data.content);
          setEditorText(data.content);
          return;
        }
      }
      const url = artifactUrl(track, transport);
      if (url) {
        const resp = await fetch(`${url}?inline=1`, { cache: "no-store" });
        if (resp.ok) {
          const text = await resp.text();
          setRawLrc(text);
          setEditorText(text);
          setDetail(null);
          return;
        }
      }
      setRawLrc("");
      setEditorText("");
      setDetail(null);
    } catch {
      setNotice({ tone: "red", text: "Failed to load staged LRC content." });
    } finally {
      setLoadingLrc(false);
    }
  };

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setAudioDuration(0);
    setAudioError(null);
    void loadLrc();
  }, [track.id, session.authenticated, transport]);

  const parsedLines = useMemo(() => parseLrc(rawLrc), [rawLrc]);
  const activeIdx = useMemo(
    () => activeLrcIndex(parsedLines, currentTime),
    [parsedLines, currentTime]
  );

  const editorIsRtl = useMemo(() => {
    if (dirMode === "rtl") return true;
    if (dirMode === "ltr") return false;
    return isArabicText(editorText);
  }, [dirMode, editorText]);

  const editorTimestampCount = useMemo(
    () => parseLrc(editorText).filter(l => l.timeSec != null).length,
    [editorText]
  );

  useEffect(() => {
    if (followSync && playing && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({
        block: "nearest",
        behavior: "smooth",
      });
    }
  }, [activeIdx, followSync, playing]);

  const seekTo = (sec: number) => {
    const el = audioRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(audioDuration || 99999, sec));
    el.currentTime = clamped;
    setCurrentTime(clamped);
  };

  const togglePlay = async () => {
    if (transport !== "live") {
      setAudioError("Audio streaming is available only on the live LAN dashboard.");
      return;
    }
    if (!session.authenticated) {
      onRequireAuth();
      return;
    }
    const el = audioRef.current;
    if (!el) return;
    setAudioError(null);
    try {
      if (el.paused) {
        await el.play();
      } else {
        el.pause();
      }
    } catch {
      setAudioError("Could not start audio playback for this track.");
    }
  };

  const changeRate = (rate: number) => {
    setPlaybackRate(rate);
    if (audioRef.current) audioRef.current.playbackRate = rate;
  };

  const callProtectedPost = async (
    endpoint: string,
    payload: Record<string, unknown>,
    actionName: string,
    refreshAfter = true
  ) => {
    if (transport !== "live") {
      setNotice({ tone: "yellow", text: "Management actions require the live LAN server." });
      return null;
    }
    if (!session.authenticated || !session.csrf_token) {
      onRequireAuth();
      return null;
    }
    setBusyAction(actionName);
    setNotice(null);
    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": session.csrf_token,
        },
        body: JSON.stringify(payload),
      });
      const body = await resp.json().catch(() => ({}));
      if (resp.status === 401) {
        onRequireAuth();
        return null;
      }
      if (!resp.ok) {
        setNotice({ tone: "red", text: body.error || `Request failed (HTTP ${resp.status})` });
        return null;
      }
      if (refreshAfter) await onActionComplete();
      return body;
    } catch {
      setNotice({ tone: "red", text: "Network error communicating with server." });
      return null;
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveEdit = async () => {
    const res = await callProtectedPost(
      `/api/review/${encodeURIComponent(track.id)}/edit`,
      { content: editorText, note: editNote.trim() },
      "edit",
      false
    );
    if (res) {
      setDetail(res);
      setRawLrc(res.content);
      setEditorText(res.content);
      setEditNote("");
      const message = `[ REVISION SAVED ] New LRC revision stored (SHA-256 ${res.sha256.slice(0, 12)}). Previous version archived.`;
      setNotice({ tone: "green", text: message });
      onRevisionSaved?.(message);
      await onActionComplete();
    }
  };

  const handleApprove = async () => {
    const res = await callProtectedPost(
      `/api/review/${encodeURIComponent(track.id)}/approve`,
      { note: "Approved via control panel" },
      "approve"
    );
    if (res) {
      setNotice({ tone: "green", text: "Marked [APPROVED] in review ledger. Publication requires explicit [ PUBLISH ]." });
      await loadLrc();
    }
  };

  const handleReject = async () => {
    const res = await callProtectedPost(
      `/api/review/${encodeURIComponent(track.id)}/reject`,
      { note: "Rejected via control panel" },
      "reject"
    );
    if (res) {
      setNotice({ tone: "yellow", text: "Marked [REJECTED] in review ledger. Staged file retained." });
      await loadLrc();
    }
  };

  const handleOpenPublish = async () => {
    if (transport !== "live") {
      setNotice({ tone: "yellow", text: "Publication is available only on the live LAN server." });
      return;
    }
    if (!session.authenticated) {
      onRequireAuth();
      return;
    }
    let currentDetail = detail;
    if (!currentDetail) {
      const resp = await fetch(`/api/review/${encodeURIComponent(track.id)}/lrc`, { cache: "no-store" });
      if (resp.ok) {
        currentDetail = (await resp.json()) as LrcDetailResponse;
        setDetail(currentDetail);
      }
    }
    if (currentDetail) {
      onOpenPublish(track, currentDetail);
    }
  };

  const handlePreviewVersion = async (versionId: string) => {
    if (!session.authenticated) {
      onRequireAuth();
      return;
    }
    const resp = await fetch(
      `/api/review/${encodeURIComponent(track.id)}/versions/${encodeURIComponent(versionId)}`,
      { cache: "no-store" }
    );
    if (resp.ok) {
      const data = await resp.json();
      setVersionPreview({ id: versionId, content: data.content });
    }
  };

  const handleRestoreVersion = async (versionId: string) => {
    const res = await callProtectedPost(
      `/api/review/${encodeURIComponent(track.id)}/restore`,
      { version_id: versionId },
      "restore"
    );
    if (res) {
      setDetail(res);
      setRawLrc(res.content);
      setEditorText(res.content);
      setVersionPreview(null);
      setNotice({ tone: "green", text: `Restored revision ${versionId}. Prior text was backed up automatically.` });
    }
  };

  const insertCurrentTimestamp = () => {
    const tag = `${formatLrcTimestamp(currentTime)} `;
    setEditorText(prev => (prev.endsWith("\n") || !prev ? prev + tag : `${prev}\n${tag}`));
  };

  const revToken = statusToken(detail?.review_state || track.review_state || track.state);
  const dlUrl = artifactUrl(track, transport);
  const audioSrc =
    transport === "live" && session.authenticated && track.audio_available !== false
      ? `/api/audio/${encodeURIComponent(track.id)}`
      : undefined;

  return (
    <div className="workbench">
      <div className="workbench-head">
        <div className="workbench-title">
          <span className={`tbadge tbadge-${revToken.tone}`}>{revToken.label}</span>
          <strong>{track.title}</strong>
          <span className="muted-sep">/ {track.artist || "Unknown artist"}</span>
          <span className="wb-meta">
            lang={track.language || "?"} · model={track.method || "?"} · lines={detail?.line_count ?? track.line_count ?? "?"}
          </span>
        </div>
        <div className="workbench-actions">
          <button type="button" className="tbtn tbtn-blue" onClick={() => setTab("sync")}>
            [ PLAY ]
          </button>
          <button type="button" className="tbtn" onClick={() => setTab("edit")}>
            [ EDIT ]
          </button>
          {dlUrl && (
            <a className="tbtn" href={dlUrl} download>
              [ DOWNLOAD LRC ]
            </a>
          )}
          <button
            type="button"
            className="tbtn tbtn-green"
            disabled={busyAction !== null}
            onClick={() => void handleApprove()}
          >
            [ APPROVE ]
          </button>
          <button
            type="button"
            className="tbtn tbtn-red"
            disabled={busyAction !== null}
            onClick={() => void handleReject()}
          >
            [ REJECT ]
          </button>
          <button
            type="button"
            className="tbtn tbtn-green"
            disabled={busyAction !== null}
            onClick={() => void handleOpenPublish()}
          >
            [ PUBLISH ]
          </button>
          <button type="button" className="tbtn" onClick={onClose}>
            [ CLOSE ]
          </button>
        </div>
      </div>

      {/* Integrated Audio Player */}
      <div className="audio-deck">
        <audio
          ref={audioRef}
          src={audioSrc}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onTimeUpdate={e => setCurrentTime(e.currentTarget.currentTime)}
          onLoadedMetadata={e => setAudioDuration(e.currentTarget.duration || 0)}
          onError={() => {
            if (audioSrc) setAudioError("Audio stream error or track unavailable.");
          }}
        />
        <button type="button" className="tbtn tbtn-green" onClick={() => void togglePlay()}>
          {playing ? "[ PAUSE ]" : "[ PLAY AUDIO ]"}
        </button>
        <button type="button" className="tbtn" onClick={() => seekTo(currentTime - 5)} disabled={!audioSrc}>
          [-5s]
        </button>
        <button type="button" className="tbtn" onClick={() => seekTo(currentTime + 5)} disabled={!audioSrc}>
          [+5s]
        </button>
        <input
          type="range"
          className="audio-scrubber"
          min={0}
          max={audioDuration || 100}
          step={0.1}
          value={Math.min(currentTime, audioDuration || 100)}
          disabled={!audioSrc}
          onChange={e => seekTo(Number(e.target.value))}
          aria-label="Audio position"
        />
        <span className="audio-time">
          {duration(currentTime)} / {duration(audioDuration || track.duration_seconds)}
        </span>
        <div className="rate-group">
          {[0.75, 1, 1.25].map(r => (
            <button
              key={r}
              type="button"
              className={`tbtn-xs ${playbackRate === r ? "is-active" : ""}`}
              onClick={() => changeRate(r)}
            >
              {r}x
            </button>
          ))}
        </div>
        {!session.authenticated && transport === "live" && (
          <button type="button" className="tbtn tbtn-yellow" onClick={onRequireAuth}>
            [ UNLOCK AUDIO ]
          </button>
        )}
      </div>
      {audioError && <div className="term-alert term-alert-yellow">[AUDIO] {audioError}</div>}
      {notice && (
        <div className={`term-alert term-alert-${notice.tone}`}>
          [{notice.tone.toUpperCase()}] {notice.text}
        </div>
      )}

      {/* Warnings & quality signals */}
      {((track.signals && track.signals.length > 0) ||
        (track.phrase_hits && track.phrase_hits.length > 0)) && (
        <div className="wb-signals">
          {track.signals?.map((s, i) => (
            <span key={`sig-${i}`} className="tbadge tbadge-yellow">
              [SIGNAL: {s}]
            </span>
          ))}
          {track.phrase_hits?.map((p, i) => (
            <span key={`phr-${i}`} className="tbadge tbadge-red" dir="auto">
              [PHRASE: {p}]
            </span>
          ))}
        </div>
      )}

      {/* Workbench sub-tabs */}
      <div className="wb-tabs">
        <div className="wb-tab-buttons">
          <button
            type="button"
            className={`wb-tab ${tab === "sync" ? "is-active" : ""}`}
            onClick={() => setTab("sync")}
          >
            SYNC PREVIEW ({parsedLines.length})
          </button>
          <button
            type="button"
            className={`wb-tab ${tab === "edit" ? "is-active" : ""}`}
            onClick={() => setTab("edit")}
          >
            LRC EDITOR
          </button>
          <button
            type="button"
            className={`wb-tab ${tab === "versions" ? "is-active" : ""}`}
            onClick={() => setTab("versions")}
          >
            VERSION HISTORY ({detail?.versions.length ?? track.version_count ?? 0})
          </button>
        </div>
        <div className="wb-dir-controls">
          {tab === "sync" && (
            <button
              type="button"
              className={`tbtn-xs ${followSync ? "is-active" : ""}`}
              onClick={() => setFollowSync(v => !v)}
            >
              FOLLOW: {followSync ? "ON" : "OFF"}
            </button>
          )}
          {(["auto", "rtl", "ltr"] as DirMode[]).map(m => (
            <button
              key={m}
              type="button"
              className={`tbtn-xs ${dirMode === m ? "is-active" : ""}`}
              onClick={() => setDirMode(m)}
            >
              {m.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      {loadingLrc ? (
        <div className="wb-placeholder">Loading staged LRC content...</div>
      ) : tab === "sync" ? (
        <div className="sync-preview">
          {parsedLines.length === 0 ? (
            <div className="wb-placeholder">
              {transport === "snapshot"
                ? "Staged LRC file preview is available on the live LAN dashboard (192.168.1.200:8791)."
                : "No staged LRC content available for this track."}
            </div>
          ) : (
            parsedLines.map((line, idx) => {
              const lineRtl =
                dirMode === "rtl" ? true : dirMode === "ltr" ? false : line.isRtl;
              const isActive = idx === activeIdx;
              return (
                <button
                  key={`${line.index}-${idx}`}
                  ref={isActive ? activeLineRef : null}
                  type="button"
                  className={`lrc-row ${isActive ? "is-active" : ""} ${lineRtl ? "is-rtl" : ""}`}
                  onClick={() => {
                    if (line.timeSec != null && audioSrc) {
                      seekTo(line.timeSec);
                    }
                  }}
                >
                  <span className="lrc-tag">{line.tag || "[ --:-- ]"}</span>
                  <span
                    className={`lrc-text ${lineRtl ? "arabic-text" : ""}`}
                    dir={lineRtl ? "rtl" : "ltr"}
                  >
                    {line.text || "♪"}
                  </span>
                </button>
              );
            })
          )}
        </div>
      ) : tab === "edit" ? (
        <div className="lrc-editor-pane">
          <div className="editor-toolbar">
            <button type="button" className="tbtn" onClick={insertCurrentTimestamp}>
              [ + INSERT {formatLrcTimestamp(currentTime)} ]
            </button>
            <span className="muted-line">
              Timestamped lines: <strong>{editorTimestampCount}</strong>
              {editorTimestampCount === 0 && (
                <span className="red-text"> (at least 1 [mm:ss.xx] line required)</span>
              )}
            </span>
          </div>
          <textarea
            className={`lrc-textarea ${editorIsRtl ? "arabic-text" : ""}`}
            dir={editorIsRtl ? "rtl" : "ltr"}
            value={editorText}
            onChange={e => setEditorText(e.target.value)}
            rows={14}
            spellCheck={false}
            placeholder="[00:03.50] Lyric line..."
          />
          <div className="editor-save-row">
            <input
              type="text"
              className="term-input"
              placeholder="Optional edit note (e.g. fixed Arabic spelling / shifted +0.5s)"
              value={editNote}
              onChange={e => setEditNote(e.target.value)}
            />
            <button
              type="button"
              className="tbtn tbtn-green"
              disabled={busyAction !== null || editorTimestampCount === 0}
              onClick={() => void handleSaveEdit()}
            >
              {busyAction === "edit" ? "[ SAVING... ]" : "[ SAVE REVISION ]"}
            </button>
          </div>
        </div>
      ) : (
        <div className="versions-pane">
          {!session.authenticated && transport === "live" ? (
            <div className="wb-placeholder">
              Operator login required to inspect and restore LRC version history.{" "}
              <button type="button" className="tbtn tbtn-yellow" onClick={onRequireAuth}>
                [ UNLOCK ]
              </button>
            </div>
          ) : !detail?.versions.length ? (
            <div className="wb-placeholder">
              No archived revisions yet. Saving an edit automatically snapshots the previous LRC version here.
            </div>
          ) : (
            <div className="versions-list">
              <table className="ttable">
                <thead>
                  <tr>
                    <th>VERSION ID</th>
                    <th>TIMESTAMP</th>
                    <th>LINES</th>
                    <th>SHA-256</th>
                    <th>NOTE</th>
                    <th>ACTION</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.versions.map(v => (
                    <tr key={v.version_id}>
                      <td>{v.version_id}</td>
                      <td>{formatDate(v.created_utc, timezone)}</td>
                      <td>{v.line_count}</td>
                      <td>{v.sha256.slice(0, 12)}</td>
                      <td>{v.note || "—"}</td>
                      <td className="action-cell">
                        <button
                          type="button"
                          className="tbtn-xs"
                          onClick={() => void handlePreviewVersion(v.version_id)}
                        >
                          [ VIEW ]
                        </button>
                        <button
                          type="button"
                          className="tbtn-xs tbtn-yellow"
                          disabled={busyAction !== null}
                          onClick={() => void handleRestoreVersion(v.version_id)}
                        >
                          [ RESTORE ]
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {versionPreview && (
                <div className="version-preview-box">
                  <div className="version-preview-head">
                    <span>PREVIEW :: {versionPreview.id}</span>
                    <button
                      type="button"
                      className="tbtn-xs"
                      onClick={() => setVersionPreview(null)}
                    >
                      [ HIDE ]
                    </button>
                  </div>
                  <pre
                    className={isArabicText(versionPreview.content) ? "arabic-text" : ""}
                    dir="auto"
                  >
                    {versionPreview.content}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
