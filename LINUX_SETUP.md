# Linux Setup Guide

This guide installs the Lyrics Sync AI Server WebUI on Ubuntu 22.04 or 24.04. It assumes Jellyfin is already installed and that the machine has a music directory containing audio files. The dashboard itself does not download or generate lyrics; it displays the state produced by the surrounding lyrics pipeline and provides a guarded review workflow.

## 1. Prerequisites

Install the base packages as root or with `sudo`:

```bash
sudo apt update
sudo apt install -y git curl python3 python3-venv python3-pip build-essential ffmpeg systemd
```

Install Node.js 22 using your preferred trusted method. Then enable pnpm through Corepack:

```bash
corepack enable
corepack prepare pnpm@10.18.0 --activate
node --version
pnpm --version
python3 --version
```

Recommended host requirements are at least 2 CPU cores, 4 GB RAM for the dashboard and collector, and sufficient storage for the lyrics pipeline's staging and backup revisions. GPU processing is optional and is not required by this WebUI.

## 2. Create service accounts and directories

The examples below use `/opt/jellyfin-lyrics-dashboard` for application files, `/var/lib/jellyfin-lyrics-dashboard` for generated dashboard state, `/var/lib/lyrics-sync` for the lyrics pipeline ledger and staging data, and `/srv/music` for the music library. Change these paths to match your server.

```bash
sudo groupadd --system lyrics-dash || true
sudo useradd --system --gid lyrics-dash --home-dir /nonexistent \
  --shell /usr/sbin/nologin lyrics-dash || true

sudo mkdir -p /opt/jellyfin-lyrics-dashboard
sudo mkdir -p /var/lib/jellyfin-lyrics-dashboard/{artifacts}
sudo mkdir -p /var/lib/lyrics-sync/{config,reports,work,ledger,staging,backups}
sudo mkdir -p /srv/music
sudo chown -R lyrics-dash:lyrics-dash /var/lib/jellyfin-lyrics-dashboard
sudo chown -R root:lyrics-dash /var/lib/lyrics-sync
sudo chmod 0750 /var/lib/jellyfin-lyrics-dashboard /var/lib/lyrics-sync
```

The service account needs read access to the music library. The ops daemon needs write access only to the staging, backup, ledger, and dashboard-state paths. Do not give the dashboard write access to the audio files unless you deliberately want the explicit publication workflow to write `.lrc` files next to audio.

## 3. Download and build the project

Clone the public repository and install dependencies:

```bash
cd /opt
git clone https://github.com/TechyPeak/Lyrics-Sync-AI-Servcer-WebUI.git jellyfin-lyrics-dashboard
cd /opt/jellyfin-lyrics-dashboard
corepack enable
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build:static
```

Install the generated frontend and Python monitor files:

```bash
sudo rm -rf /opt/jellyfin-lyrics-dashboard/public
sudo cp -a dist/public /opt/jellyfin-lyrics-dashboard/public
sudo chown -R root:lyrics-dash /opt/jellyfin-lyrics-dashboard
sudo chmod -R a+rX /opt/jellyfin-lyrics-dashboard
```

If you prefer to keep the source checkout separate from the runtime directory, clone into `/usr/local/src/lyrics-sync-webui`, build there, and copy only `dist/public/` and the required `monitor/*.py` files into the runtime directory.

## 4. Create the deployment environment file

Create `/etc/lyrics-sync/dashboard.env` and protect it:

```bash
sudo install -d -m 0750 /etc/lyrics-sync
sudoedit /etc/lyrics-sync/dashboard.env
sudo chmod 0640 /etc/lyrics-sync/dashboard.env
sudo chown root:lyrics-dash /etc/lyrics-sync/dashboard.env
```

Use values appropriate for your server. This is an example configuration; do not copy private credentials into it:

```ini
LYRICS_SYNC_ROOT=/var/lib/lyrics-sync
LYRICS_MUSIC_ROOT=/srv/music
DASHBOARD_STATE_DIR=/var/lib/jellyfin-lyrics-dashboard
DASHBOARD_STATIC_DIR=/opt/jellyfin-lyrics-dashboard/public
DASHBOARD_OPS_SOCKET=/run/jellyfin-lyrics-dashboard-ops/ops.sock
DASHBOARD_GROUP=lyrics-dash
JELLYFIN_LOCAL_URL=http://127.0.0.1:8096
DASHBOARD_BIND=0.0.0.0
DASHBOARD_PORT=8791
DASHBOARD_ALLOWED_CIDRS=192.168.0.0/16,127.0.0.0/8,::1/128
DASHBOARD_ALLOWED_HOSTS=localhost,localhost:8791,127.0.0.1,127.0.0.1:8791
```

For a safer first deployment, bind to `127.0.0.1` and use an HTTPS reverse proxy. If you bind to a LAN address, restrict `DASHBOARD_ALLOWED_CIDRS` and `DASHBOARD_ALLOWED_HOSTS` to your actual network and hostnames.

## 5. Install the systemd templates

Copy the unit templates from the repository:

```bash
sudo cp monitor/jellyfin-lyrics-dashboard.service /etc/systemd/system/
sudo cp monitor/jellyfin-lyrics-dashboard-ops.service /etc/systemd/system/
sudo cp monitor/jellyfin-lyrics-dashboard-collector.service /etc/systemd/system/
sudo cp monitor/jellyfin-lyrics-dashboard-collector.timer /etc/systemd/system/
```

Edit the units before starting them. Add this line below each unit's `[Service]` header so all three services receive the environment file:

```ini
EnvironmentFile=/etc/lyrics-sync/dashboard.env
```

Update `ExecStart` paths if the project is not installed at `/opt/jellyfin-lyrics-dashboard`. Keep the filesystem sandbox paths aligned with the directories you created. Run:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now jellyfin-lyrics-dashboard-ops.service
sudo systemctl enable --now jellyfin-lyrics-dashboard-collector.timer
sudo systemctl enable --now jellyfin-lyrics-dashboard.service
```

The collector timer performs periodic read-only inventory and status collection. To run one collection immediately:

```bash
sudo systemctl start jellyfin-lyrics-dashboard-collector.service
```

## 6. Initialize and verify state

The collector creates `status.json`, `activity_log.json`, `track_index.json`, and artifact files in `DASHBOARD_STATE_DIR`. Verify that the files exist and that the services are healthy:

```bash
sudo systemctl --no-pager --full status jellyfin-lyrics-dashboard.service
sudo systemctl --no-pager --full status jellyfin-lyrics-dashboard-ops.service
sudo systemctl --no-pager --full status jellyfin-lyrics-dashboard-collector.timer
curl -fsS http://127.0.0.1:8791/api/health
curl -fsS http://127.0.0.1:8791/api/status | python3 -m json.tool | less
```

Open `http://SERVER_ADDRESS:8791/` from an allowed client. The dashboard is read-only until an administrator authenticates with Jellyfin credentials. Do not put Jellyfin credentials in the environment file or in the repository.

## 7. Reverse proxy and HTTPS

For internet-facing access, do not expose the Python server directly. Put it behind an HTTPS reverse proxy such as Nginx or Caddy, restrict the upstream to localhost, and preserve request cookies and the `X-CSRF-Token` header. Configure a firewall so port 8791 is not publicly reachable. Use a strong TLS certificate and disable caching for `/api/*`, especially `/api/status`, authenticated LRC responses, and audio routes.

The dashboard is designed for a trusted LAN by default. Public exposure requires an additional security review, rate limiting, log monitoring, and careful Jellyfin administrator-account policy.

## 8. Operations and troubleshooting

View recent service logs:

```bash
sudo journalctl -u jellyfin-lyrics-dashboard.service -n 100 --no-pager
sudo journalctl -u jellyfin-lyrics-dashboard-ops.service -n 100 --no-pager
sudo journalctl -u jellyfin-lyrics-dashboard-collector.service -n 100 --no-pager
```

Rebuild the frontend after a source update:

```bash
cd /opt/jellyfin-lyrics-dashboard
git pull --ff-only
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build:static
sudo rm -rf /opt/jellyfin-lyrics-dashboard/public
sudo cp -a dist/public /opt/jellyfin-lyrics-dashboard/public
sudo systemctl restart jellyfin-lyrics-dashboard.service
```

The dashboard service reads static files on each request, but restarting after a deployment makes the change explicit and clears any process-level state. The ops daemon should be restarted only when its Python code or environment changes.

If `/api/health` reports `snapshot_present: false`, run the collector manually and inspect its log. If the dashboard reports `ops_daemon_unavailable`, check the ops service and the Unix socket path. If login fails, test Jellyfin locally at `JELLYFIN_LOCAL_URL` and confirm that the account is an administrator.

## 9. Backups and rollback

Back up these directories before changing the deployment:

- `/var/lib/jellyfin-lyrics-dashboard`
- `/var/lib/lyrics-sync/ledger`
- `/var/lib/lyrics-sync/staging`
- `/var/lib/lyrics-sync/backups`
- Existing production `.lrc` files in the music library

The ops daemon snapshots staged LRC versions before edits and creates publication backups before explicit publication. A rollback restores a recorded publication through the dashboard's guarded rollback flow. Never restore by manually editing the ledger JSON while services are running.

## 10. Updating and uninstalling

To update, pull a reviewed release, run the checks, rebuild the frontend, and restart only the dashboard service unless Python monitor code or unit files changed. To uninstall, stop and disable the three units, remove the unit files, and decide separately whether to retain the ledger, backups, staging data, and production lyrics:

```bash
sudo systemctl disable --now jellyfin-lyrics-dashboard.service
sudo systemctl disable --now jellyfin-lyrics-dashboard-collector.timer
sudo systemctl disable --now jellyfin-lyrics-dashboard-ops.service
sudo rm -f /etc/systemd/system/jellyfin-lyrics-dashboard*.service
sudo rm -f /etc/systemd/system/jellyfin-lyrics-dashboard-collector.timer
sudo systemctl daemon-reload
```

Do not delete the music library or production lyric files as part of an application uninstall.
