# Lyrics Sync dashboard requirements

Build a simple read-only web page for the owner of THRSRV-Ubuntu to check the AI lyrics staging service: running state, completed work, and pending work.

The dashboard must show the actual systemd service state, worker presence, current track only when genuinely running, local processing window and next timer trigger. Display persistent AI ledger counts and the exact eligible queue discovered by the current wrapper. Keep LRCLIB no-match/uncertain results separate from the AI queue. Existing lyrics do not imply every recording is covered; show synchronized, plain, and missing counts separately.

Show current and historical processing reports with dates, outcome, method, detected language, duration where recorded, quality-review flags, and available staging LRC downloads. Historical pilot results must be labeled and must not be added to the current-library ledger total. Staged candidates are not approved or published. Show Jellyfin, thrsrv-ai and Ollama health plus GPU readings and source freshness. Do not manufacture progress percentages or human-validated accuracy.

Refresh automatically every 15 seconds and allow manual refresh, search, status filters, pagination, and read-only details. Clear loading, error, stale-data and empty states are required. The page should work on mobile.

Deploy only a small isolated dashboard and collector on the existing Ubuntu host. No Docker rebuilds, model installations, worker starts, lyrics writes to the music library, database edits, publication, timer changes, firewall changes, proxy changes, Docker restart or reboot. No controls that start, stop, approve, reject, publish, or edit the AI service. Do not expose credentials, Docker socket, raw configuration, unrestricted filesystem reads or original audio through the web API.

The live dashboard is for LAN use at the server's private address. Bind only that private interface and reject clients outside the server LAN and loopback. A low-privilege web process reads sanitized status snapshots; a separate root collector reads systemd/Docker metadata and writes only its own dashboard state. Public hosting is not authorized. A Manus development preview may show an explicitly labeled server snapshot; the deployed LAN page must use live collection.
