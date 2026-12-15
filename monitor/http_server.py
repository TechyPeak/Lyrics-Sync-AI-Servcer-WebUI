#!/usr/bin/env python3
import http.server
import ipaddress
import json
import mimetypes
import os
import pathlib
import re
import socketserver
import urllib.parse

HOST = os.environ.get('DASHBOARD_BIND', '192.168.1.200')
PORT = int(os.environ.get('DASHBOARD_PORT', '8791'))
STATIC_DIR = pathlib.Path(os.environ.get('DASHBOARD_STATIC_DIR', '/srv/appdata/jellyfin-lyrics-sync/dashboard/public')).resolve()
STATE_DIR = pathlib.Path(os.environ.get('DASHBOARD_STATE_DIR', '/var/lib/jellyfin-lyrics-dashboard')).resolve()
ALLOWED_NETS = [
    ipaddress.ip_network(x.strip())
    for x in os.environ.get('DASHBOARD_ALLOWED_CIDRS', '192.168.1.0/24,127.0.0.0/8,::1/128').split(',')
    if x.strip()
]
ALLOWED_HOSTS = {
    x.strip().lower()
    for x in os.environ.get('DASHBOARD_ALLOWED_HOSTS', f'{HOST}:{PORT},{HOST},127.0.0.1:{PORT},127.0.0.1,localhost:{PORT},localhost').split(',')
    if x.strip()
}
ARTIFACT_ID_RE = re.compile(r'^[a-f0-9]{16,64}$')
MAX_ARTIFACT_BYTES = 512 * 1024


def client_allowed(addr_str, nets=ALLOWED_NETS):
    try:
        ip = ipaddress.ip_address(addr_str)
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        return any(ip in net for net in nets)
    except ValueError:
        return False


def host_header_allowed(host_val, allowed=ALLOWED_HOSTS):
    if not host_val:
        return False
    return host_val.strip().lower() in allowed


def resolve_static(static_dir, req_path):
    clean = urllib.parse.unquote(req_path).lstrip('/')
    if not clean:
        clean = 'index.html'
    candidate = (static_dir / clean).resolve()
    try:
        candidate.relative_to(static_dir)
    except ValueError:
        return None
    if candidate.is_file():
        return candidate
    if '.' not in pathlib.Path(clean).name:
        idx = (static_dir / 'index.html').resolve()
        if idx.is_file():
            return idx
    return None


def resolve_artifact(state_dir, artifact_id):
    if not ARTIFACT_ID_RE.match(artifact_id or ''):
        return None
    artifacts_root = (state_dir / 'artifacts').resolve()
    candidate = (artifacts_root / f'{artifact_id}.lrc').resolve()
    try:
        candidate.relative_to(artifacts_root)
    except ValueError:
        return None
    if not candidate.is_file():
        return None
    if candidate.stat().st_size > MAX_ARTIFACT_BYTES:
        return None
    return candidate


def make_handler(static_dir=STATIC_DIR, state_dir=STATE_DIR, allowed_nets=ALLOWED_NETS, allowed_hosts=ALLOWED_HOSTS):
    class DashboardHandler(http.server.BaseHTTPRequestHandler):
        server_version = 'LyricsSyncDashboard/1.0'

        def log_message(self, fmt, *args):
            return

        def send_common_headers(self, content_type, length, cache='no-store'):
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(length))
            self.send_header('Cache-Control', cache)
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Referrer-Policy', 'no-referrer')

        def respond_json(self, code, payload, head_only=False):
            body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
            self.send_response(code)
            self.send_common_headers('application/json; charset=utf-8', len(body))
            self.end_headers()
            if not head_only:
                self.wfile.write(body)

        def check_access(self):
            if not client_allowed(self.client_address[0], allowed_nets):
                self.respond_json(403, {'error': 'forbidden_client'})
                return False
            if allowed_hosts and not host_header_allowed(self.headers.get('Host', ''), allowed_hosts):
                self.respond_json(403, {'error': 'forbidden_host'})
                return False
            return True

        def handle_read(self, head_only=False):
            if not self.check_access():
                return
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path

            if path == '/api/health':
                status_file = state_dir / 'status.json'
                self.respond_json(200, {'ok': True, 'snapshot_present': status_file.is_file()}, head_only=head_only)
                return

            if path == '/api/platform/config.js':
                body = b'window.__MANUS_PUBLIC_CONFIG__={};\n'
                self.send_response(200)
                self.send_common_headers('application/javascript; charset=utf-8', len(body))
                self.end_headers()
                if not head_only:
                    self.wfile.write(body)
                return

            if path == '/api/status':
                status_file = state_dir / 'status.json'
                if not status_file.is_file():
                    self.respond_json(503, {'error': 'snapshot_unavailable'}, head_only=head_only)
                    return
                try:
                    body = status_file.read_bytes()
                    json.loads(body.decode('utf-8'))
                except Exception:
                    self.respond_json(503, {'error': 'snapshot_unreadable'}, head_only=head_only)
                    return
                self.send_response(200)
                self.send_common_headers('application/json; charset=utf-8', len(body))
                self.end_headers()
                if not head_only:
                    self.wfile.write(body)
                return

            if path.startswith('/api/artifacts/'):
                aid = path[len('/api/artifacts/'):]
                artifact = resolve_artifact(state_dir, aid)
                if not artifact:
                    self.respond_json(404, {'error': 'artifact_not_found'}, head_only=head_only)
                    return
                body = artifact.read_bytes()
                self.send_response(200)
                self.send_common_headers('text/plain; charset=utf-8', len(body))
                self.send_header('Content-Disposition', f'attachment; filename="{aid}.lrc"')
                self.end_headers()
                if not head_only:
                    self.wfile.write(body)
                return

            if path.startswith('/api/'):
                self.respond_json(404, {'error': 'not_found'}, head_only=head_only)
                return

            target = resolve_static(static_dir, path)
            if not target:
                self.respond_json(404, {'error': 'not_found'}, head_only=head_only)
                return
            body = target.read_bytes()
            ctype, _ = mimetypes.guess_type(str(target))
            if not ctype:
                ctype = 'application/octet-stream'
            elif ctype.startswith('text/') or ctype in {'application/javascript', 'application/json'}:
                ctype = f'{ctype}; charset=utf-8'
            cache = 'public, max-age=31536000, immutable' if '/assets/' in str(target) else 'no-store'
            self.send_response(200)
            self.send_common_headers(ctype, len(body), cache=cache)
            self.end_headers()
            if not head_only:
                self.wfile.write(body)

        def do_GET(self):
            self.handle_read(head_only=False)

        def do_HEAD(self):
            self.handle_read(head_only=True)

        def reject_write(self):
            if not self.check_access():
                return
            self.send_response(405)
            body = json.dumps({'error': 'read_only'}).encode('utf-8')
            self.send_common_headers('application/json; charset=utf-8', len(body))
            self.send_header('Allow', 'GET, HEAD')
            self.end_headers()
            self.wfile.write(body)

        do_POST = reject_write
        do_PUT = reject_write
        do_DELETE = reject_write
        do_PATCH = reject_write
        do_OPTIONS = reject_write

    return DashboardHandler


class ReusableTCPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    handler = make_handler()
    with ReusableTCPServer((HOST, PORT), handler) as httpd:
        httpd.serve_forever()


if __name__ == '__main__':
    main()
