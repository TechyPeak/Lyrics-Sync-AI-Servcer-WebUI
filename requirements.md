# Lyrics Sync Control Panel Requirements

Build a professional, lightweight Linux system administration monitoring and management dashboard (`LYRICS-SYNC :: CONTROL PANEL`) for THRSRV-Ubuntu (`http://192.168.1.200:8791`).

## Visual and Layout Requirements

- Dark mode by default using a terminal-inspired palette (`#0D1117` main background, `#05080C` terminal background, `#161B22` panel background, `#30363D` borders, `#4ADE80` green, `#58A6FF` blue, `#EAB308` yellow, `#F87171` red, `#E6EDF3` primary text, `#8B949E` secondary text).
- Compact, information-dense monospace UI (`JetBrains Mono` / `IBM Plex Mono`) with thin borders, square or minimally rounded panels, technical tables, and minimal animations.
- Single-page responsive layout: multi-column monitoring grid on desktop, stacked panels on tablets and phones.
- Terminal-style header (`LYRICS-SYNC :: CONTROL PANEL`, `ubuntu@THRSRV-Ubuntu:~$`, actual hostname, system time, connection status, last refresh time).
- Terminal-style section headings:
  `[ LIBRARY OVERVIEW ]`, `[ SYSTEM RESOURCES ]`, `[ SERVICE STATUS ]`, `[ CURRENT PROCESSING ]`, `[ SCHEDULER ]`, `[ LAST RUN SUMMARY ]`, `[ PENDING TRACKS ]`, `[ LYRICS REVIEW QUEUE ]`, `[ RECENT APPROVED LYRICS ]`, `[ PUBLICATION HISTORY ]`, `[ ACTIVITY LOG ]`, `[ SYSTEM SETTINGS ]`.
- Compact terminal status badges: `[RUNNING]`, `[ACTIVE]`, `[IDLE]`, `[PROCESSING]`, `[DEFERRED]`, `[FAILED]`, `[DISABLED]`, `[REVIEW]`, `[APPROVED]`, `[REJECTED]`, `[PUBLISHED]`.

## Real Server Telemetry

- Display real server-collected CPU, RAM, GPU, VRAM, and disk usage using `htop`-inspired segmented horizontal meters with numerical values, temperatures, power draw, memory consumption, and availability.
- Preserve truthful status semantics: unknown or unavailable values remain unknown (`—`), never fabricated as zero. Keep library coverage, AI pending queue, persistent AI ledger, and historical pilots separate.

## Authenticated Lyrics Review and Publication Workflow

- Compact action buttons: `[ PLAY ]`, `[ EDIT ]`, `[ DOWNLOAD LRC ]`, `[ APPROVE ]`, `[ REJECT ]`, `[ PUBLISH ]`.
- Integrated HTML5 audio player with synchronized lyrics preview, active-line highlighting, click-to-seek timestamps, and automatic Arabic RTL support.
- Inline LRC editor with timestamp validation, version history snapshots, and version restore.
- Explicit publication confirmation showing target `.lrc` filename, SHA-256 checksum, existing synchronized lyrics protection, and backup details.
- Publication history with verified `[ ROLLBACK ]`.
- Approved candidates leave the default pending review view and appear newest-first in `[ RECENT APPROVED LYRICS ]`; the section shows ten by default, keeps publication explicit, and offers guarded revoke/edit/download/play/preview actions.
- Approval revocation returns an unpublished candidate to review without changing production lyrics; published candidates require the separate confirmed rollback workflow.
- All management actions and audio playback require an authenticated administrator session (verified against local Jellyfin admin credentials with HttpOnly cookie + CSRF token) routed through narrowly scoped backend operations.
- Automatic AI lyric publication remains strictly disabled (`publish: false`). Original audio files, Jellyfin, Ollama, and unrelated services are never modified or restarted.

## Read-Only Activity Log

- Terminal-style scrollable log with timestamp, severity (`INFO`, `WARN`, `ERROR`, `GPU`, `DONE`), service/worker name, event, track, and detail.
- Supports auto-scroll, pause scrolling, severity/text filtering, and log download.
- Strictly read-only: no interactive shell or remote command execution interface.
