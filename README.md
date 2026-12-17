# Lyrics Sync AI Server WebUI

A self-hosted Linux dashboard for monitoring and reviewing an AI-assisted lyrics synchronization pipeline. It provides a compact terminal-style web interface for library coverage, service health, resource telemetry, pending work, synchronized LRC review, revision history, explicit publication, and rollback.

This project is free and open source under the MIT license.

## What it includes

- React/Vite dashboard with System, Light, and Dark appearance modes.
- Read-only status collection for CPU, memory, GPU, VRAM, disk, services, and processing state.
- LRC preview with timestamp seeking, active-line highlighting, and Arabic RTL support.
- Authenticated administrator workflow for editing, approving, publishing, and rolling back lyrics.
- Revision snapshots and SHA-256 checksums before staging edits.
- Publication safeguards that preserve existing synchronized production lyrics until explicit confirmation.
- Local snapshot mode for reviewing the interface without connecting to a live server.

The dashboard is intentionally conservative: it does not modify audio files, automatically publish AI output, or bypass Jellyfin administrator authentication.

## Quick start

For a complete Ubuntu installation, read [LINUX_SETUP.md](LINUX_SETUP.md). The short version is:

```bash
git clone https://github.com/TechyPeak/Lyrics-Sync-AI-Servcer-WebUI.git
cd Lyrics-Sync-AI-Servcer-WebUI
corepack enable
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build:static
```

The static frontend is written to `dist/public/`. The production Linux deployment uses the Python services in `monitor/` and serves that directory through `monitor/http_server.py`.

## Important security notes

Do not commit Jellyfin passwords, API tokens, music files, status snapshots, revision archives, or local `.env` files. Configure the deployment with an environment file outside the repository. Keep the dashboard on a trusted LAN or behind a properly configured HTTPS reverse proxy. Management routes require a Jellyfin administrator login plus a CSRF token.

Before enabling publication actions, review the service sandboxing, filesystem permissions, allowed CIDRs, allowed Host headers, and backup directories for your own environment.

## Development commands

```bash
pnpm dev          # Vite development server
pnpm check        # TypeScript validation
pnpm test         # Vitest test suite
pnpm build        # Frontend and application build
pnpm build:static # Frontend-only build for the Python dashboard
```

Python monitor tests can be run with:

```bash
python3 -m unittest monitor.test_monitor -v
```

## Repository layout

- `client/` — React dashboard and styles.
- `shared/` — shared TypeScript data contracts.
- `monitor/collector.py` — read-only status and library collector.
- `monitor/http_server.py` — static server, authenticated API, and protected audio access.
- `monitor/ops_daemon.py` — narrowly scoped staging, review, publication, and rollback operations.
- `monitor/*.service` and `monitor/*.timer` — systemd templates.
- `architecture.md` — data flow and safety model.
- `LINUX_SETUP.md` — production-oriented Ubuntu setup guide.

## License

MIT. See [LICENSE](LICENSE).
