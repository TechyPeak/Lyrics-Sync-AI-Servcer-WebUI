# Lyrics Sync dashboard architecture

## Design

Candidate directions: warm utilitarian instrument panel (probability 0.07); monochrome terminal-inspired console (0.05); editorial music-library ledger (0.08). Selected: warm utilitarian instrument panel.

Design movement: Swiss information design with a quiet industrial control-panel feel. Core principles: truthful status before decoration; strong readable type; restrained color; compact but generous spacing. Use a charcoal navigation rail, pale warm background, white panels, fine neutral rules, forest-green operational accents, and amber review warnings. The signature color is deep forest green. Use a narrow sidebar with an abstract waveform mark and an offset main reading column, not a marketing card wall. Signature elements are a vertical service-state marker, a 24-hour schedule rail, and compact timestamped ledger rows. Interaction is read-only and predictable: tabs, filters, expandable details and refresh. Animation is limited to subtle refresh spin and a gentle indicator only while a worker is truly running; respect reduced motion. Typography uses the system sans stack, with monospace for IDs and clocks and large tabular numbers. Brand essence: the plain-language control room for local lyrics processing. Personality: calm, precise, practical. Voice examples: “Waiting for the next window”; “Staged is not published.” The wordmark combines a small waveform glyph with Lyrics Sync. No decorative imagery is needed for this internal tool; use bundled Lucide icons, referenced from the official icon catalog.

## Structure and data

React/TypeScript frontend in the initialized Manus project. The browser only uses relative `/api/status` and `/api/artifacts/<opaque-id>` URLs. Shared data contract lives in `shared/dashboard.ts`. No managed database, authentication provider, external AI calls or media uploads.

`monitor/collector.py` runs on THRSRV-Ubuntu every 30 seconds inside one dedicated low-priority systemd service. It reads existing reports/config/ledger, reuses the installed wrapper's discovery function, obtains systemd properties via fixed commands, and reads Docker/GPU/Ollama health. It writes an atomic sanitized JSON snapshot plus copies of explicitly selected staging LRC files into `/var/lib/jellyfin-lyrics-dashboard`. It does not modify existing app data. Collection errors become warnings/unknown states, not success or zero counts.

`monitor/http_server.py` is a separate DynamicUser systemd service with a read-only filesystem, no Docker socket and no root privileges. It serves the built React files, the sanitized snapshot and bounded allowlisted artifact files. It binds `192.168.1.200:8791`, allows only LAN/loopback source addresses, validates the Host header, and supports GET/HEAD only. It is not put behind a public proxy. No firewall edits are made. Data and HTML are served without caching. Original audio, raw reports, configuration and arbitrary filesystem paths are never served.

For Manus Preview, Express serves the same UI and an ignored locally downloaded snapshot marked `transport: snapshot`. It never embeds SSH credentials or connects directly to the remote server. The live LAN page uses `transport: live`. Code and deployment files are checkpointed; live private snapshots and staging artifacts are ignored by Git.

## Status semantics

AI pending is the existing current wrapper's discovery output. Current completed is successful terminal work in the persistent AI ledger, with staged review and rejected instrumental separately labeled. Historical worker reports are shown separately and never inflate ledger totals. Running requires a running/activating systemd service or verified pinned-image worker container. A stale heartbeat cannot make an idle service appear running. The last report is historical, not live progress. LRCLIB cached no-match counts are not counts of fully covered songs. No numeric quality score is called accuracy.

## Verification

Persistent unit tests exercise report normalization, status/queue classification, missing and malformed sources, artifact traversal and method restrictions. Typecheck and frontend production build run locally. Validate the real LAN HTTP endpoints over SSH, collector freshness, service isolation, unchanged AI/LRCLIB settings, and healthy Jellyfin/Ollama containers. No heavy AI job is started for dashboard testing.
