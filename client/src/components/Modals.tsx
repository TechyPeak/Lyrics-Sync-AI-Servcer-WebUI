import React, { useState } from "react";
import type { LrcDetailResponse, PublicationRecord, Track } from "@shared/dashboard";

export function OperatorAuthModal({
  open,
  onClose,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: (session: {
    authenticated: boolean;
    username: string;
    csrf_token: string;
    expires_utc?: string;
  }) => void;
}) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const resp = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msgMap: Record<string, string> = {
          invalid_credentials: "Invalid Jellyfin administrator credentials.",
          administrator_role_required:
            "Account authenticated, but Jellyfin Administrator role is required.",
          too_many_login_attempts:
            "Too many failed attempts from this LAN client. Wait 5 minutes.",
          auth_upstream_unavailable:
            "Local Jellyfin authentication endpoint (127.0.0.1:8096) unreachable.",
        };
        setError(msgMap[body.error] || body.error || `HTTP ${resp.status}`);
        return;
      }
      setPassword("");
      onSuccess(body);
    } catch {
      setError("Network error while contacting /api/auth/login.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="term-modal-backdrop" role="dialog" aria-modal="true" aria-label="Operator authentication">
      <div className="term-modal">
        <div className="term-modal-head">
          <span>[ OPERATOR AUTH :: JELLYFIN ADMIN ]</span>
          <button type="button" className="tbtn" onClick={onClose}>
            [ X ]
          </button>
        </div>
        <form onSubmit={submit} className="term-modal-body">
          <p className="muted-line">
            Authenticate with your local Jellyfin administrator account to unlock audio playback, LRC editing, approval, rejection, publication, and rollback.
          </p>
          <label className="term-field">
            <span>USERNAME</span>
            <input
              type="text"
              value={username}
              onChange={e => setUsername(e.target.value)}
              autoComplete="username"
              required
            />
          </label>
          <label className="term-field">
            <span>PASSWORD</span>
            <input
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              autoComplete="current-password"
              required
              autoFocus
            />
          </label>
          {error && <div className="term-alert term-alert-red">[ERROR] {error}</div>}
          <div className="term-modal-actions">
            <button type="button" className="tbtn" onClick={onClose} disabled={busy}>
              [ CANCEL ]
            </button>
            <button type="submit" className="tbtn tbtn-green" disabled={busy}>
              {busy ? "[ VERIFYING... ]" : "[ UNLOCK SESSION ]"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function PublishConfirmModal({
  track,
  detail,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  track: Track | null;
  detail: LrcDetailResponse | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const [checked, setChecked] = useState(false);

  if (!track || !detail) return null;

  const blocked = detail.existing_synchronized_protected;
  const notApproved =
    detail.review_state !== "approved" && detail.review_state !== "published";

  return (
    <div className="term-modal-backdrop" role="dialog" aria-modal="true" aria-label="Confirm single-track publication">
      <div className="term-modal">
        <div className="term-modal-head">
          <span>[ CONFIRM PUBLICATION :: EXPLICIT GUARDRAIL ]</span>
          <button type="button" className="tbtn" onClick={onClose} disabled={busy}>
            [ X ]
          </button>
        </div>
        <div className="term-modal-body">
          <div className="kv-table">
            <div><span>TRACK</span><strong>{detail.title}</strong></div>
            <div><span>ARTIST</span><strong>{detail.artist || "—"}</strong></div>
            <div><span>TARGET FILE</span><strong className="blue-text">{detail.target_filename}</strong></div>
            <div><span>STAGED SHA-256</span><strong className="mono-break">{detail.sha256.slice(0, 24)}…</strong></div>
            <div><span>REVIEW STATE</span><strong>[{detail.review_state.toUpperCase()}]</strong></div>
            <div><span>EXISTING .LRC</span><strong>[{detail.existing_lrc_kind.toUpperCase()}]</strong></div>
            <div><span>AUTO-PUBLISH</span><strong className="grey-text">[DISABLED] (unchanged)</strong></div>
          </div>

          {blocked && (
            <div className="term-alert term-alert-red">
              [BLOCKED] Target already contains pre-existing synchronized lyrics. Protection policy forbids overwriting curated synchronized lyrics.
            </div>
          )}

          {notApproved && !blocked && (
            <div className="term-alert term-alert-yellow">
              [WARN] Track must be marked [APPROVED] before publication. Click [ APPROVE ] first.
            </div>
          )}

          {!blocked && !notApproved && (
            <>
              <p className="muted-line">
                Any existing plain lyrics file will be backed up with SHA-256 verification under backups/phase11 before atomic replacement. Original audio files are never modified.
              </p>
              <label className="term-checkbox">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={e => setChecked(e.target.checked)}
                />
                <span>
                  I have reviewed the synchronized lyrics and confirm publishing this single track to the Jellyfin music library.
                </span>
              </label>
            </>
          )}

          {error && <div className="term-alert term-alert-red">[ERROR] {error}</div>}

          <div className="term-modal-actions">
            <button type="button" className="tbtn" onClick={onClose} disabled={busy}>
              [ CANCEL ]
            </button>
            <button
              type="button"
              className="tbtn tbtn-green"
              disabled={busy || blocked || notApproved || !checked}
              onClick={onConfirm}
            >
              {busy ? "[ PUBLISHING... ]" : "[ CONFIRM PUBLISH ]"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function RollbackConfirmModal({
  record,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  record: PublicationRecord | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const [checked, setChecked] = useState(false);
  if (!record) return null;

  return (
    <div className="term-modal-backdrop" role="dialog" aria-modal="true" aria-label="Confirm publication rollback">
      <div className="term-modal">
        <div className="term-modal-head">
          <span>[ CONFIRM ROLLBACK :: BACKUP RESTORE ]</span>
          <button type="button" className="tbtn" onClick={onClose} disabled={busy}>
            [ X ]
          </button>
        </div>
        <div className="term-modal-body">
          <div className="kv-table">
            <div><span>PUBLICATION ID</span><strong>{record.id}</strong></div>
            <div><span>TRACK</span><strong>{record.title || record.track_id}</strong></div>
            <div><span>TARGET FILE</span><strong className="blue-text">{record.target_filename || "—"}</strong></div>
            <div>
              <span>ACTION</span>
              <strong>
                {record.backup_available
                  ? "Restore verified backup .lrc"
                  : "Remove published .lrc (checksum-verified)"}
              </strong>
            </div>
          </div>

          <label className="term-checkbox">
            <input
              type="checkbox"
              checked={checked}
              onChange={e => setChecked(e.target.checked)}
            />
            <span>Confirm rolling back this publication and reverting the track to [APPROVED] staging status.</span>
          </label>

          {error && <div className="term-alert term-alert-red">[ERROR] {error}</div>}

          <div className="term-modal-actions">
            <button type="button" className="tbtn" onClick={onClose} disabled={busy}>
              [ CANCEL ]
            </button>
            <button
              type="button"
              className="tbtn tbtn-yellow"
              disabled={busy || !checked}
              onClick={onConfirm}
            >
              {busy ? "[ ROLLING BACK... ]" : "[ CONFIRM ROLLBACK ]"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
