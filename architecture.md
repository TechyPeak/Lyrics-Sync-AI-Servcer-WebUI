# Lyrics Sync Control Panel Architecture

## Design

- **Design Movement**: Native Linux system administration console inspired by Ubuntu Terminal, `htop`/`btop`, and Cockpit.
- **Core Principles**: High information density without clutter; truthful live server measurements; strict visual hierarchy via thin 1px borders and bracketed headings; zero decorative bloat.
- **Color Philosophy**: Deep GitHub/terminal dark surfaces (`#0D1117`, `#05080C`, `#161B22`) with `#30363D` hairline dividers so semantic ANSI-inspired status colors (`#4ADE80` green, `#58A6FF` blue, `#EAB308` yellow, `#F87171` red) pop immediately without eye fatigue.
- **Layout Paradigm**: Single-page responsive control panel with a sticky terminal command header and quick section anchor rail, transitioning from dense multi-column telemetry bands into full-width operational tables (`[ PENDING TRACKS ]`, `[ LYRICS REVIEW QUEUE ]`, `[ RECENT APPROVED LYRICS ]`, `[ PUBLICATION HISTORY ]`, `[ ACTIVITY LOG ]`).
- **Signature Elements**: 24-segment `htop`-style horizontal resource bars, bracketed `[ SECTION ]` headers and `[STATUS]` tokens, and a `#05080C` scrolling terminal log pane.
- **Interaction Philosophy**: Immediate read-only monitoring on LAN; explicit `[ OPERATOR AUTH ]` unlock (Jellyfin administrator login) before audio playback or any review/edit/approve/reject/publish/rollback action; explicit double confirmation before publishing or rolling back lyrics.
- **Animation**: Minimal transitions only; subtle pulse only when a live AI worker is actively processing; respects `prefers-reduced-motion`.
- **Typography System**: `JetBrains Mono` / `IBM Plex Mono` monospace across headers, metrics, tables, and logs, paired with clean Arabic system font fallback and automatic `dir="rtl"` for Arabic lyrics.
- **Brand Essence**: Native Ubuntu server control panel for local AI lyrics synchronization — precise, calm, transparent.
- **Brand Voice**: Concise operator phrasing (`Waiting for 00:00–06:00 window`, `Automatic publication: [DISABLED]`).
- **Wordmark & Logo**: Textual prompt emblem `LYRICS-SYNC :: CONTROL PANEL` with `ubuntu@THRSRV-Ubuntu:~$`.
- **Signature Brand Color**: Terminal green `#4ADE80`.

## Privilege-Separated Server Architecture

1. **`monitor/collector.py`** (`jellyfin-lyrics-dashboard-collector.timer`, every 30s, root oneshot):
   - Reads systemd unit state, Docker container health, Ollama version, `nvidia-smi` GPU/VRAM/temp/power, `/proc/stat`, `/proc/meminfo`, `/sys/class/hwmon` CPU/NVMe temps, `os.statvfs` disk usage, `journalctl` fixed-unit logs, AI config/ledger/reports, review ledger (`phase10-review.json`), publication ledger (`phase11-publication.json`), and LRC version counts.
   - Writes atomic sanitized `/var/lib/jellyfin-lyrics-dashboard/status.json` (`0644`), `/var/lib/jellyfin-lyrics-dashboard/activity_log.json` (`0644`), staged `.lrc` copies under `/var/lib/jellyfin-lyrics-dashboard/artifacts/`, and private `/var/lib/jellyfin-lyrics-dashboard/track_index.json` (`0640 root:lyrics-dash`, never served over HTTP).

2. **`monitor/ops_daemon.py`** (`jellyfin-lyrics-dashboard-ops.service`, Unix socket `/run/jellyfin-lyrics-dashboard-ops/ops.sock`, `0660 root:lyrics-dash`):
   - Accepts strictly validated JSON RPC requests for fixed operations including `get_lrc`, `edit_lrc`, `list_versions`, `get_version`, `restore_version`, `approve`, `reject`, `revoke_approval`, `publish`, and `rollback`.
   - Resolves tracks solely through `track_index.json` and enforces `relative_to(MUSIC_ROOT)` / `relative_to(STAGING_ROOT)` guards.
   - Never exposes a shell, never executes arbitrary commands, never modifies `config.json`, never modifies audio files, and protects pre-existing non-AI synchronized `.lrc` files.
   - Saves version snapshots under `/srv/appdata/jellyfin-lyrics-sync/backups/lrc-versions/<track_id>/` and publication backups under `/srv/appdata/jellyfin-lyrics-sync/backups/phase11/`.
   - Appends every operator action to `/srv/appdata/jellyfin-lyrics-sync/ledger/dashboard-audit.jsonl` and refreshes `status.json` / `activity_log.json` immediately.
   - Revoke approval is rejected for candidates with an active publication; editing an approved staging candidate invalidates approval and returns it to review while preserving bounded prior decision history.

3. **`monitor/http_server.py`** (`jellyfin-lyrics-dashboard.service`, unprivileged user `lyrics-dash`, `ProtectSystem=strict`, `ReadOnlyPaths`):
   - Binds `192.168.1.200:8791` with LAN IP CIDR and Host header allowlists.
   - Serves built React static assets, read-only status/log/artifact endpoints, Jellyfin-admin authenticated session login/logout (HttpOnly cookie + CSRF token + rate limiting), Range-capable read-only `/api/audio/<track_id>`, and forwards authenticated review/publication requests to `ops_daemon.py` over the Unix socket.

4. **Manus Preview (`server/_core/index.ts`)**:
   - Serves the same React UI against `local-snapshot/status.json` tagged `transport: "snapshot"` without connecting to THRSRV-Ubuntu or exposing credentials.
