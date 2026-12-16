#!/usr/bin/env python3
import datetime
import http.cookies
import http.server
import ipaddress
import json
import mimetypes
import os
import pathlib
import re
import secrets
import socket
import socketserver
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

HOST = os.environ.get('DASHBOARD_BIND', '192.168.1.200')
PORT = int(os.environ.get('DASHBOARD_PORT', '8791'))
STATIC_DIR = pathlib.Path(os.environ.get('DASHBOARD_STATIC_DIR', '/opt/jellyfin-lyrics-dashboard/public')).resolve()
STATE_DIR = pathlib.Path(os.environ.get('DASHBOARD_STATE_DIR', '/var/lib/jellyfin-lyrics-dashboard')).resolve()
MUSIC_ROOT = pathlib.Path(os.environ.get('LYRICS_MUSIC_ROOT', '/srv/shares/media/JellyMusic')).resolve()
OPS_SOCKET = pathlib.Path(os.environ.get('DASHBOARD_OPS_SOCKET', '/run/jellyfin-lyrics-dashboard-ops/ops.sock'))
JELLYFIN_LOCAL_URL = os.environ.get('JELLYFIN_LOCAL_URL', 'http://127.0.0.1:8096').rstrip('/')

ALLOWED_NETS = [
    ipaddress.ip_network(x.strip())
    for x in os.environ.get('DASHBOARD_ALLOWED_CIDRS', '192.168.1.0/24,172.16.0.0/12,127.0.0.0/8,::1/128').split(',')
    if x.strip()
]
ALLOWED_HOSTS = {
    x.strip().lower()
    for x in os.environ.get('DASHBOARD_ALLOWED_HOSTS', f'{HOST}:{PORT},{HOST},127.0.0.1:{PORT},127.0.0.1,localhost:{PORT},localhost').split(',')
    if x.strip()
}
ARTIFACT_ID_RE = re.compile(r'^[a-f0-9]{16,64}$')
TRACK_ID_RE = re.compile(r'^[A-Za-z0-9_-]{4,64}$')
VERSION_ID_RE = re.compile(r'^[A-Za-z0-9_.-]{6,80}$')
PUB_ID_RE = re.compile(r'^[A-Za-z0-9_-]{4,80}$')
RANGE_RE = re.compile(r'^bytes=(\d*)-(\d*)$')

MAX_ARTIFACT_BYTES = 512 * 1024
MAX_POST_BYTES = 768 * 1024
SESSION_COOKIE = 'lyrics_dash_session'
SESSION_TTL_SECONDS = 8 * 3600
LOGIN_MAX_FAILS = 5
LOGIN_WINDOW_SECONDS = 300

AUDIO_MIME = {
    '.mp3': 'audio/mpeg',
    '.flac': 'audio/flac',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.opus': 'audio/opus',
    '.aac': 'audio/aac',
}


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


def resolve_audio_file(state_dir, music_root, track_id):
    if not TRACK_ID_RE.match(track_id or ''):
        return None
    idx_file = state_dir / 'track_index.json'
    if not idx_file.is_file():
        return None
    try:
        idx = json.loads(idx_file.read_text(encoding='utf-8'))
    except Exception:
        return None
    entry = idx.get(track_id) if isinstance(idx, dict) else None
    if not isinstance(entry, dict) or not entry.get('audio_path'):
        return None
    candidate = pathlib.Path(entry['audio_path']).resolve()
    try:
        candidate.relative_to(music_root.resolve())
    except ValueError:
        return None
    if not candidate.is_file() or candidate.suffix.lower() not in AUDIO_MIME:
        return None
    return candidate


def authenticate_jellyfin_admin(username: str, password: str, jellyfin_url=JELLYFIN_LOCAL_URL):
    payload = json.dumps({'Username': username, 'Pw': password}).encode('utf-8')
    auth_header = (
        'MediaBrowser Client="LyricsSyncControlPanel", '
        'Device="THRSRV-Ubuntu", DeviceId="lyrics-sync-dashboard-v3", Version="3.0.0"'
    )
    req = urllib.request.Request(
        f'{jellyfin_url}/Users/AuthenticateByName',
        data=payload,
        method='POST',
        headers={
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'Authorization': auth_header,
            'X-Emby-Authorization': auth_header,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=6) as resp:
            if resp.status != 200:
                return None, 'invalid_credentials'
            data = json.loads(resp.read().decode('utf-8', errors='replace'))
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            return None, 'invalid_credentials'
        return None, f'auth_upstream_http_{exc.code}'
    except Exception:
        return None, 'auth_upstream_unavailable'

    user = data.get('User') if isinstance(data, dict) else None
    policy = user.get('Policy') if isinstance(user, dict) else None
    if not isinstance(policy, dict) or not policy.get('IsAdministrator'):
        return None, 'administrator_role_required'
    return {
        'username': str(user.get('Name') or username),
        'jellyfin_token': str(data.get('AccessToken') or ''),
    }, None


def call_ops_socket(action: str, params: dict, operator: str, jellyfin_token: str = '', sock_path=OPS_SOCKET):
    payload = json.dumps({
        'action': action,
        'params': params,
        'operator': operator,
        'jellyfin_token': jellyfin_token,
    }, ensure_ascii=False).encode('utf-8') + b'\n'
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(20.0)
            s.connect(str(sock_path))
            s.sendall(payload)
            chunks = []
            while True:
                chunk = s.recv(65536)
                if not chunk:
                    break
                chunks.append(chunk)
                if b'\n' in chunk:
                    break
        raw = b''.join(chunks).split(b'\n', 1)[0]
        return json.loads(raw.decode('utf-8'))
    except FileNotFoundError:
        return {'ok': False, 'code': 503, 'error': 'ops_daemon_unavailable'}
    except Exception as exc:
        return {'ok': False, 'code': 503, 'error': f'ops_comm_error:{type(exc).__name__}'}


class SessionStore:
    def __init__(self, ttl_seconds=SESSION_TTL_SECONDS):
        self.ttl = ttl_seconds
        self._lock = threading.Lock()
        self._sessions = {}
        self._failures = {}

    def check_rate_limit(self, ip: str) -> bool:
        now = time.time()
        with self._lock:
            times = [t for t in self._failures.get(ip, []) if now - t < LOGIN_WINDOW_SECONDS]
            self._failures[ip] = times
            return len(times) < LOGIN_MAX_FAILS

    def record_failure(self, ip: str):
        now = time.time()
        with self._lock:
            times = [t for t in self._failures.get(ip, []) if now - t < LOGIN_WINDOW_SECONDS]
            times.append(now)
            self._failures[ip] = times

    def clear_failures(self, ip: str):
        with self._lock:
            self._failures.pop(ip, None)

    def create(self, username: str, jellyfin_token: str = ''):
        sid = secrets.token_urlsafe(32)
        csrf = secrets.token_urlsafe(24)
        exp = time.time() + self.ttl
        rec = {
            'sid': sid,
            'username': username,
            'csrf_token': csrf,
            'jellyfin_token': jellyfin_token,
            'expires_at': exp,
            'expires_utc': datetime.datetime.fromtimestamp(exp, tz=datetime.timezone.utc).isoformat(),
        }
        with self._lock:
            self._sessions[sid] = rec
        return rec

    def get(self, sid: str):
        if not sid:
            return None
        now = time.time()
        with self._lock:
            rec = self._sessions.get(sid)
            if not rec:
                return None
            if rec['expires_at'] < now:
                self._sessions.pop(sid, None)
                return None
            return rec

    def delete(self, sid: str):
        if not sid:
            return
        with self._lock:
            self._sessions.pop(sid, None)


def make_handler(
    static_dir=STATIC_DIR,
    state_dir=STATE_DIR,
    music_root=MUSIC_ROOT,
    allowed_nets=ALLOWED_NETS,
    allowed_hosts=ALLOWED_HOSTS,
    auth_fn=None,
    ops_fn=None,
    session_store=None,
):
    store = session_store or SessionStore()
    verify_auth = auth_fn or authenticate_jellyfin_admin
    invoke_ops = ops_fn or call_ops_socket

    class DashboardHandler(http.server.BaseHTTPRequestHandler):
        server_version = 'LyricsSyncControlPanel/3.0'

        def log_message(self, fmt, *args):
            return

        def send_common_headers(self, content_type, length, cache='no-store'):
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(length))
            self.send_header('Cache-Control', cache)
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Referrer-Policy', 'no-referrer')

        def respond_json(self, code, payload, head_only=False, extra_headers=None):
            body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
            self.send_response(code)
            self.send_common_headers('application/json; charset=utf-8', len(body))
            if extra_headers:
                for k, v in extra_headers:
                    self.send_header(k, v)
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

        def current_session(self):
            cookie_hdr = self.headers.get('Cookie', '')
            if not cookie_hdr:
                return None
            c = http.cookies.SimpleCookie()
            try:
                c.load(cookie_hdr)
            except Exception:
                return None
            morsel = c.get(SESSION_COOKIE)
            if not morsel:
                return None
            return store.get(morsel.value)

        def require_admin(self, require_csrf=False):
            sess = self.current_session()
            if not sess:
                self.respond_json(401, {'error': 'authentication_required'})
                return None
            if require_csrf:
                hdr = self.headers.get('X-CSRF-Token', '').strip()
                if not hdr or not secrets.compare_digest(hdr, sess['csrf_token']):
                    self.respond_json(403, {'error': 'invalid_csrf_token'})
                    return None
            return sess

        def read_json_body(self):
            try:
                length = int(self.headers.get('Content-Length', '0'))
            except ValueError:
                self.respond_json(400, {'error': 'invalid_content_length'})
                return None
            if length < 0 or length > MAX_POST_BYTES:
                self.respond_json(413, {'error': 'payload_too_large'})
                return None
            raw = self.rfile.read(length) if length > 0 else b'{}'
            try:
                data = json.loads(raw.decode('utf-8'))
            except Exception:
                self.respond_json(400, {'error': 'invalid_json'})
                return None
            if not isinstance(data, dict):
                self.respond_json(400, {'error': 'json_object_required'})
                return None
            return data

        def serve_audio(self, track_id, head_only=False):
            sess = self.require_admin(require_csrf=False)
            if not sess:
                return
            audio_file = resolve_audio_file(state_dir, music_root, track_id)
            if not audio_file:
                self.respond_json(404, {'error': 'audio_not_found'}, head_only=head_only)
                return
            size = audio_file.stat().st_size
            ctype = AUDIO_MIME.get(audio_file.suffix.lower(), 'application/octet-stream')
            range_hdr = self.headers.get('Range', '').strip()
            start, end = 0, size - 1
            status = 200
            if range_hdr:
                m = RANGE_RE.match(range_hdr)
                if not m:
                    self.send_response(416)
                    self.send_header('Content-Range', f'bytes */{size}')
                    self.end_headers()
                    return
                s_str, e_str = m.group(1), m.group(2)
                if s_str and e_str:
                    start, end = int(s_str), min(int(e_str), size - 1)
                elif s_str:
                    start = int(s_str)
                elif e_str:
                    suffix = int(e_str)
                    start = max(0, size - suffix)
                if start >= size or start > end:
                    self.send_response(416)
                    self.send_header('Content-Range', f'bytes */{size}')
                    self.end_headers()
                    return
                status = 206

            length = max(0, end - start + 1)
            self.send_response(status)
            self.send_common_headers(ctype, length, cache='private, no-store')
            self.send_header('Accept-Ranges', 'bytes')
            if status == 206:
                self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
            self.end_headers()
            if head_only or length == 0:
                return
            with open(audio_file, 'rb') as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(65536, remaining))
                    if not chunk:
                        break
                    try:
                        self.wfile.write(chunk)
                    except (BrokenPipeError, ConnectionResetError):
                        break
                    remaining -= len(chunk)

        def handle_read(self, head_only=False):
            if not self.check_access():
                return
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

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

            if path == '/api/auth/session':
                sess = self.current_session()
                if sess:
                    self.respond_json(200, {
                        'authenticated': True,
                        'username': sess['username'],
                        'csrf_token': sess['csrf_token'],
                        'expires_utc': sess['expires_utc'],
                    }, head_only=head_only)
                else:
                    self.respond_json(200, {'authenticated': False, 'username': None, 'csrf_token': None}, head_only=head_only)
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

            if path in ('/api/logs', '/api/logs/download'):
                log_file = state_dir / 'activity_log.json'
                entries = []
                if log_file.is_file():
                    try:
                        entries = json.loads(log_file.read_text(encoding='utf-8'))
                    except Exception:
                        entries = []
                sev = (qs.get('severity') or [''])[0].upper().strip()
                q = (qs.get('q') or [''])[0].lower().strip()
                if sev and sev != 'ALL':
                    entries = [e for e in entries if str(e.get('severity', '')).upper() == sev]
                if q:
                    entries = [
                        e for e in entries
                        if q in json.dumps(e, ensure_ascii=False).lower()
                    ]
                if path == '/api/logs':
                    self.respond_json(200, {'entries': entries}, head_only=head_only)
                    return
                lines = []
                for e in entries:
                    trk = f" [{e['track']}]" if e.get('track') else ''
                    det = f" :: {e['detail']}" if e.get('detail') else ''
                    lines.append(f"{e.get('timestamp_utc', '')} [{e.get('severity', 'INFO')}] ({e.get('service', 'sys')}){trk} {e.get('event', '')}{det}")
                body = ('\n'.join(lines) + '\n').encode('utf-8')
                self.send_response(200)
                self.send_common_headers('text/plain; charset=utf-8', len(body))
                self.send_header('Content-Disposition', 'attachment; filename="lyrics-sync-activity.log"')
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
                inline = (qs.get('inline') or ['0'])[0] in ('1', 'true', 'yes')
                self.send_response(200)
                self.send_common_headers('text/plain; charset=utf-8', len(body))
                if not inline:
                    self.send_header('Content-Disposition', f'attachment; filename="{aid}.lrc"')
                self.end_headers()
                if not head_only:
                    self.wfile.write(body)
                return

            if path.startswith('/api/audio/'):
                tid = path[len('/api/audio/'):]
                self.serve_audio(tid, head_only=head_only)
                return

            m_lrc = re.match(r'^/api/review/([A-Za-z0-9_-]{4,64})/lrc$', path)
            if m_lrc:
                sess = self.require_admin(require_csrf=False)
                if not sess:
                    return
                res = invoke_ops('get_lrc', {'track_id': m_lrc.group(1)}, sess['username'], sess['jellyfin_token'])
                if res.get('ok'):
                    self.respond_json(200, res['data'], head_only=head_only)
                else:
                    self.respond_json(int(res.get('code') or 400), {'error': res.get('error', 'ops_error')}, head_only=head_only)
                return

            m_ver = re.match(r'^/api/review/([A-Za-z0-9_-]{4,64})/versions/([A-Za-z0-9_.-]{6,80})$', path)
            if m_ver:
                sess = self.require_admin(require_csrf=False)
                if not sess:
                    return
                res = invoke_ops(
                    'get_version',
                    {'track_id': m_ver.group(1), 'version_id': m_ver.group(2)},
                    sess['username'],
                    sess['jellyfin_token'],
                )
                if res.get('ok'):
                    self.respond_json(200, res['data'], head_only=head_only)
                else:
                    self.respond_json(int(res.get('code') or 400), {'error': res.get('error', 'ops_error')}, head_only=head_only)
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

        def do_POST(self):
            if not self.check_access():
                return
            path = urllib.parse.urlsplit(self.path).path

            if path == '/api/auth/login':
                client_ip = self.client_address[0]
                if not store.check_rate_limit(client_ip):
                    self.respond_json(429, {'error': 'too_many_login_attempts'})
                    return
                body = self.read_json_body()
                if body is None:
                    return
                username = str(body.get('username') or '').strip()
                password = str(body.get('password') or '')
                if not username or not password:
                    self.respond_json(400, {'error': 'username_and_password_required'})
                    return
                auth_info, err = verify_auth(username, password)
                if err or not auth_info:
                    store.record_failure(client_ip)
                    code = 403 if err == 'administrator_role_required' else (503 if 'upstream' in str(err) else 401)
                    self.respond_json(code, {'error': err or 'invalid_credentials'})
                    return
                store.clear_failures(client_ip)
                sess = store.create(auth_info['username'], auth_info.get('jellyfin_token', ''))
                cookie_val = f'{SESSION_COOKIE}={sess["sid"]}; HttpOnly; SameSite=Strict; Path=/; Max-Age={SESSION_TTL_SECONDS}'
                self.respond_json(200, {
                    'authenticated': True,
                    'username': sess['username'],
                    'csrf_token': sess['csrf_token'],
                    'expires_utc': sess['expires_utc'],
                }, extra_headers=[('Set-Cookie', cookie_val)])
                return

            if path == '/api/auth/logout':
                sess = self.current_session()
                if sess:
                    store.delete(sess['sid'])
                clear_cookie = f'{SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
                self.respond_json(200, {'authenticated': False}, extra_headers=[('Set-Cookie', clear_cookie)])
                return

            # Narrowly scoped authenticated management operations (CSRF required)
            m_rev = re.match(r'^/api/review/([A-Za-z0-9_-]{4,64})/(edit|restore|approve|reject|publish|revoke)$', path)
            if m_rev:
                sess = self.require_admin(require_csrf=True)
                if not sess:
                    return
                body = self.read_json_body()
                if body is None:
                    return
                tid, sub = m_rev.group(1), m_rev.group(2)
                action_map = {
                    'edit': 'edit_lrc',
                    'restore': 'restore_version',
                    'approve': 'approve',
                    'reject': 'reject',
                    'publish': 'publish',
                    'revoke': 'revoke_approval',
                }
                params = {**body, 'track_id': tid}
                res = invoke_ops(action_map[sub], params, sess['username'], sess['jellyfin_token'])
                if res.get('ok'):
                    self.respond_json(200, res['data'])
                else:
                    self.respond_json(int(res.get('code') or 400), {'error': res.get('error', 'ops_error')})
                return

            m_rb = re.match(r'^/api/publications/([A-Za-z0-9_-]{4,80})/rollback$', path)
            if m_rb:
                sess = self.require_admin(require_csrf=True)
                if not sess:
                    return
                body = self.read_json_body()
                if body is None:
                    return
                params = {**body, 'publication_id': m_rb.group(1)}
                res = invoke_ops('rollback', params, sess['username'], sess['jellyfin_token'])
                if res.get('ok'):
                    self.respond_json(200, res['data'])
                else:
                    self.respond_json(int(res.get('code') or 400), {'error': res.get('error', 'ops_error')})
                return

            # Reject writes on all other routes (e.g. /api/status)
            self.send_response(405)
            body = json.dumps({'error': 'method_not_allowed'}).encode('utf-8')
            self.send_common_headers('application/json; charset=utf-8', len(body))
            self.send_header('Allow', 'GET, HEAD')
            self.end_headers()
            self.wfile.write(body)

        def reject_method(self):
            if not self.check_access():
                return
            self.send_response(405)
            body = json.dumps({'error': 'method_not_allowed'}).encode('utf-8')
            self.send_common_headers('application/json; charset=utf-8', len(body))
            self.send_header('Allow', 'GET, HEAD, POST')
            self.end_headers()
            self.wfile.write(body)

        do_PUT = reject_method
        do_DELETE = reject_method
        do_PATCH = reject_method
        do_OPTIONS = reject_method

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
