#!/usr/bin/env python3
import datetime
import grp
import hashlib
import json
import os
import pathlib
import re
import shutil
import socketserver
import tempfile
import threading
import urllib.parse
import urllib.request

APP_ROOT = pathlib.Path(os.environ.get('LYRICS_SYNC_ROOT', '/srv/appdata/jellyfin-lyrics-sync')).resolve()
MUSIC_ROOT = pathlib.Path(os.environ.get('LYRICS_MUSIC_ROOT', '/srv/shares/media/JellyMusic')).resolve()
STATE_DIR = pathlib.Path(os.environ.get('DASHBOARD_STATE_DIR', '/var/lib/jellyfin-lyrics-dashboard')).resolve()
SOCK_PATH = pathlib.Path(os.environ.get('DASHBOARD_OPS_SOCKET', '/run/jellyfin-lyrics-dashboard-ops/ops.sock'))
DASHBOARD_GROUP = os.environ.get('DASHBOARD_GROUP', 'lyrics-dash')
JELLYFIN_LOCAL_URL = os.environ.get('JELLYFIN_LOCAL_URL', 'http://127.0.0.1:8096').rstrip('/')

TRACK_ID_RE = re.compile(r'^[A-Za-z0-9_-]{4,64}$')
VERSION_ID_RE = re.compile(r'^[A-Za-z0-9_.-]{6,80}$')
PUB_ID_RE = re.compile(r'^[A-Za-z0-9_-]{4,80}$')
TIMESTAMP_RE = re.compile(r'^\s*\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]')
MAX_LRC_BYTES = 512 * 1024
MAX_REQ_BYTES = 1024 * 1024


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path_obj: pathlib.Path) -> str:
    h = hashlib.sha256()
    with open(path_obj, 'rb') as f:
        for chunk in iter(lambda: f.read(262144), b''):
            h.update(chunk)
    return h.hexdigest()


def classify_lrc(path_obj: pathlib.Path) -> str:
    if not path_obj.is_file():
        return 'missing'
    try:
        text = path_obj.read_text(encoding='utf-8', errors='replace')
    except OSError:
        return 'missing'
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if not lines:
        return 'missing'
    if any(TIMESTAMP_RE.match(line) for line in lines):
        return 'synchronized'
    return 'plain'


def atomic_write_bytes(target: pathlib.Path, data: bytes, mode=0o644):
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f'.{target.name}.', dir=str(target.parent))
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, target)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def atomic_write_json(target: pathlib.Path, payload, mode=0o644):
    data = (json.dumps(payload, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    atomic_write_bytes(target, data, mode=mode)


class OpsError(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


class LyricsOpsService:
    """Narrowly scoped, auditable review, editing, versioning, publication, and rollback service."""

    def __init__(self, app_root=APP_ROOT, music_root=MUSIC_ROOT, state_dir=STATE_DIR, jellyfin_url=JELLYFIN_LOCAL_URL):
        self.app_root = pathlib.Path(app_root).resolve()
        self.music_root = pathlib.Path(music_root).resolve()
        self.state_dir = pathlib.Path(state_dir).resolve()
        self.jellyfin_url = (jellyfin_url or '').rstrip('/')
        self.lock = threading.Lock()

    @property
    def review_ledger_path(self):
        return self.app_root / 'ledger' / 'phase10-review.json'

    @property
    def staging_ledger_path(self):
        return self.app_root / 'ledger' / 'phase13-ai-staging.json'

    @property
    def pub_ledger_path(self):
        return self.app_root / 'ledger' / 'phase11-publication.json'

    @property
    def audit_log_path(self):
        return self.app_root / 'ledger' / 'dashboard-audit.jsonl'

    @property
    def versions_root(self):
        return self.app_root / 'backups' / 'lrc-versions'

    @property
    def pub_backups_root(self):
        return self.app_root / 'backups' / 'phase11'

    def _load_json(self, path_obj, default):
        if not path_obj.is_file():
            return default
        try:
            return json.loads(path_obj.read_text(encoding='utf-8'))
        except Exception:
            return default

    def _append_audit(self, severity, event, track=None, detail=None):
        entry = {
            'timestamp_utc': utc_now(),
            'severity': severity,
            'service': 'dashboard-ops',
            'event': str(event),
            'track': track,
            'detail': detail,
        }
        self.audit_log_path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.audit_log_path, 'a', encoding='utf-8') as f:
            f.write(json.dumps(entry, ensure_ascii=False) + '\n')
        return entry

    def _load_track_entry(self, track_id: str):
        if not TRACK_ID_RE.match(track_id or ''):
            raise OpsError(400, 'invalid_track_id')
        index = self._load_json(self.state_dir / 'track_index.json', {})
        entry = index.get(track_id) if isinstance(index, dict) else None
        if not isinstance(entry, dict):
            raise OpsError(404, 'track_not_found')
        return entry

    def _resolve_staging_path(self, entry) -> pathlib.Path:
        sp = entry.get('staging_path')
        if not sp:
            raise OpsError(404, 'staging_lrc_not_found')
        staging_root = (self.app_root / 'staging').resolve()
        candidate = pathlib.Path(sp).resolve()
        try:
            candidate.relative_to(staging_root)
        except ValueError:
            raise OpsError(403, 'invalid_staging_path')
        if not candidate.is_file() or candidate.suffix.lower() != '.lrc':
            raise OpsError(404, 'staging_lrc_not_found')
        return candidate

    def _resolve_audio_path(self, entry) -> pathlib.Path:
        ap = entry.get('audio_path')
        if not ap:
            raise OpsError(404, 'source_audio_not_found')
        candidate = pathlib.Path(ap).resolve()
        try:
            candidate.relative_to(self.music_root)
        except ValueError:
            raise OpsError(403, 'invalid_audio_path')
        if not candidate.is_file():
            raise OpsError(404, 'source_audio_not_found')
        return candidate

    def _get_review_map(self):
        raw = self._load_json(self.review_ledger_path, {'items': []})
        items = raw.get('items') if isinstance(raw, dict) and isinstance(raw.get('items'), list) else []
        return {str(x['track_id']): x for x in items if isinstance(x, dict) and x.get('track_id')}

    def _save_review_map(self, review_map):
        atomic_write_json(self.review_ledger_path, {'items': list(review_map.values())}, mode=0o644)

    def _effective_review_state(self, track_id: str, review_map=None) -> str:
        rmap = review_map if review_map is not None else self._get_review_map()
        stg = self._load_json(self.staging_ledger_path, {})
        raw_state = str((stg.get(track_id) or {}).get('state') or '') if isinstance(stg, dict) else ''
        rev = rmap.get(track_id)
        if raw_state == 'published' or (rev and rev.get('state') == 'published'):
            return 'published'
        if rev and rev.get('state') in {'approved', 'rejected'}:
            return rev['state']
        return 'review'

    def _load_versions(self, track_id: str):
        vdir = self.versions_root / track_id
        idx_path = vdir / 'index.json'
        raw = self._load_json(idx_path, [])
        if not isinstance(raw, list):
            return []
        return [v for v in raw if isinstance(v, dict) and v.get('version_id')]

    def _snapshot_version(self, track_id: str, staging_path: pathlib.Path, operator: str, note: str):
        data = staging_path.read_bytes()
        digest = sha256_bytes(data)
        ts_compact = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
        vid = f'v_{ts_compact}_{digest[:8]}'
        vdir = self.versions_root / track_id
        vdir.mkdir(parents=True, exist_ok=True)
        atomic_write_bytes(vdir / f'{vid}.lrc', data, mode=0o644)
        lines = [ln for ln in data.decode('utf-8', errors='replace').splitlines() if ln.strip()]
        versions = self._load_versions(track_id)
        meta = {
            'version_id': vid,
            'created_utc': utc_now(),
            'sha256': digest,
            'line_count': len(lines),
            'size_bytes': len(data),
            'operator': operator,
            'note': (note or 'Snapshot before edit')[:200],
        }
        versions.insert(0, meta)
        versions = versions[:50]
        atomic_write_json(vdir / 'index.json', versions, mode=0o644)
        return meta, versions

    def _has_prior_active_publish(self, track_id: str) -> bool:
        pub_list = self._load_json(self.pub_ledger_path, [])
        if not isinstance(pub_list, list):
            return False
        return any(
            isinstance(x, dict)
            and x.get('track_id') == track_id
            and x.get('status') == 'written'
            and not x.get('rolled_back')
            for x in pub_list
        )

    def _patch_live_snapshot(self, track_id=None, audit_entry=None):
        """Synchronize review/publication/artifact changes into status.json & activity_log.json immediately."""
        snap_path = self.state_dir / 'status.json'
        if not snap_path.is_file():
            return
        try:
            snap = json.loads(snap_path.read_text(encoding='utf-8'))
        except Exception:
            return
        rmap = self._get_review_map()
        stg_ledger = self._load_json(self.staging_ledger_path, {})
        track_index = self._load_json(self.state_dir / 'track_index.json', {})

        ledger_rows = snap.get('ledger')
        if isinstance(ledger_rows, list):
            for row in ledger_rows:
                if not isinstance(row, dict):
                    continue
                tid = str(row.get('id') or '')
                if not tid:
                    continue
                rev = rmap.get(tid)
                st_entry = stg_ledger.get(tid) if isinstance(stg_ledger, dict) else None
                if isinstance(st_entry, dict) and st_entry.get('state'):
                    row['state'] = str(st_entry['state'])
                raw_state = str(row.get('state') or '')
                if raw_state == 'published' or (rev and rev.get('state') == 'published'):
                    row['review_state'] = 'published'
                elif rev and rev.get('state') in {'approved', 'rejected'}:
                    row['review_state'] = rev['state']
                elif raw_state in {'staged_review_required', 'review_required'}:
                    row['review_state'] = 'review'
                if rev:
                    row['review_updated_utc'] = rev.get('updated_utc')
                    row['review_note'] = rev.get('note')
                    row['reviewer'] = rev.get('operator')
                    row['candidate_version'] = rev.get('candidate_sha256')
                if track_id and tid == track_id:
                    row['version_count'] = len(self._load_versions(tid))
                    idx_entry = track_index.get(tid) if isinstance(track_index, dict) else None
                    if isinstance(idx_entry, dict):
                        sp = idx_entry.get('staging_path')
                        if sp and pathlib.Path(sp).is_file():
                            text = pathlib.Path(sp).read_text(encoding='utf-8', errors='replace')
                            row['staging_sha256'] = sha256_bytes(text.encode('utf-8'))
                            row['line_count'] = len([ln for ln in text.splitlines() if ln.strip()])
                        ap = idx_entry.get('audio_path')
                        if ap and pathlib.Path(ap).is_file():
                            row['existing_lrc_kind'] = classify_lrc(pathlib.Path(ap).with_suffix('.lrc'))

            counts = snap.get('counts')
            if isinstance(counts, dict):
                counts['staged_review'] = sum(1 for x in ledger_rows if x.get('review_state') == 'review')
                counts['approved'] = sum(1 for x in ledger_rows if x.get('review_state') == 'approved')
                counts['rejected_review'] = sum(1 for x in ledger_rows if x.get('review_state') == 'rejected')
                counts['published'] = sum(1 for x in ledger_rows if x.get('review_state') == 'published')

        # Refresh publications list
        pub_raw = self._load_json(self.pub_ledger_path, [])
        if isinstance(pub_raw, list):
            ledger_by_id = {str(r.get('id')): r for r in (ledger_rows or []) if isinstance(r, dict)}
            pubs = []
            for idx, entry in enumerate(pub_raw):
                if not isinstance(entry, dict):
                    continue
                tid = str(entry.get('track_id') or '')
                lrow = ledger_by_id.get(tid) or {}
                tpath = str(entry.get('target') or '')
                bpath = entry.get('backup')
                pubs.append({
                    'id': str(entry.get('id') or f'pub_{idx + 1:04d}'),
                    'track_id': tid,
                    'title': str(entry.get('title') or lrow.get('title') or tid),
                    'artist': str(entry.get('artist') or lrow.get('artist') or ''),
                    'status': str(entry.get('status') or 'unknown'),
                    'timestamp_utc': str(entry.get('timestamp_utc') or ''),
                    'candidate_sha256': entry.get('candidate_sha256'),
                    'target_sha256': entry.get('target_sha256'),
                    'target_filename': pathlib.Path(tpath).name if tpath else None,
                    'backup_available': bool(bpath and pathlib.Path(str(bpath)).is_file()),
                    'had_previous': entry.get('had_previous'),
                    'existing_synchronized_protected': bool(entry.get('existing_synchronized_protected', False)),
                    'rolled_back': bool(entry.get('rolled_back', False)),
                    'rolled_back_utc': entry.get('rolled_back_utc'),
                    'operator': entry.get('operator'),
                    'reason': entry.get('reason'),
                })
            pubs.sort(key=lambda x: x.get('timestamp_utc') or '', reverse=True)
            snap['publications'] = pubs

        # Append audit entry to live activity_log
        if audit_entry:
            alog = snap.get('activity_log') if isinstance(snap.get('activity_log'), list) else []
            eid = hashlib.sha256(
                f"{audit_entry['timestamp_utc']}|{audit_entry['service']}|{audit_entry['event']}|{audit_entry.get('track') or ''}".encode('utf-8')
            ).hexdigest()[:16]
            alog.append({**audit_entry, 'id': eid})
            alog = alog[-180:]
            snap['activity_log'] = alog
            atomic_write_json(self.state_dir / 'activity_log.json', alog, mode=0o644)

        snap['collected_utc'] = utc_now()
        atomic_write_json(snap_path, snap, mode=0o644)

    def _trigger_jellyfin_refresh(self, audio_path: pathlib.Path, jellyfin_token: str):
        if not self.jellyfin_url or not jellyfin_token:
            return {'refreshed': False, 'reason': 'no_token'}
        try:
            q = urllib.parse.urlencode({
                'SearchTerm': audio_path.stem[:80],
                'IncludeItemTypes': 'Audio',
                'Recursive': 'true',
                'Fields': 'Path',
                'Limit': '20',
            })
            req = urllib.request.Request(
                f'{self.jellyfin_url}/Items?{q}',
                headers={
                    'Authorization': f'MediaBrowser Token="{jellyfin_token}"',
                    'X-Emby-Token': jellyfin_token,
                    'Accept': 'application/json',
                },
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                data = json.loads(resp.read().decode('utf-8', errors='replace'))
            items = data.get('Items') if isinstance(data, dict) else []
            match_id = None
            for it in items or []:
                if not isinstance(it, dict):
                    continue
                ipath = str(it.get('Path') or '')
                if ipath.endswith('/' + audio_path.name) or pathlib.Path(ipath).name == audio_path.name:
                    match_id = it.get('Id')
                    break
            if not match_id:
                return {'refreshed': False, 'reason': 'item_not_matched'}
            r_req = urllib.request.Request(
                f'{self.jellyfin_url}/Items/{urllib.parse.quote(str(match_id))}/Refresh?MetadataRefreshMode=Default&ReplaceAllMetadata=false',
                method='POST',
                data=b'',
                headers={
                    'Authorization': f'MediaBrowser Token="{jellyfin_token}"',
                    'X-Emby-Token': jellyfin_token,
                },
            )
            with urllib.request.urlopen(r_req, timeout=5) as resp:
                return {'refreshed': resp.status in (200, 204), 'item_id': str(match_id)}
        except Exception as exc:
            return {'refreshed': False, 'reason': type(exc).__name__}

    def handle(self, action: str, params: dict, operator: str, jellyfin_token: str = ''):
        operator = str(operator or 'admin')[:64]
        params = params if isinstance(params, dict) else {}
        with self.lock:
            if action == 'get_lrc':
                return self._op_get_lrc(str(params.get('track_id') or ''))
            if action == 'list_versions':
                tid = str(params.get('track_id') or '')
                self._load_track_entry(tid)
                return {'track_id': tid, 'versions': self._load_versions(tid)}
            if action == 'get_version':
                return self._op_get_version(str(params.get('track_id') or ''), str(params.get('version_id') or ''))
            if action == 'edit_lrc':
                return self._op_edit_lrc(
                    str(params.get('track_id') or ''),
                    params.get('content'),
                    str(params.get('note') or ''),
                    operator,
                )
            if action == 'restore_version':
                return self._op_restore_version(
                    str(params.get('track_id') or ''),
                    str(params.get('version_id') or ''),
                    operator,
                )
            if action == 'approve':
                return self._op_review(str(params.get('track_id') or ''), 'approved', str(params.get('note') or ''), operator)
            if action == 'reject':
                return self._op_review(str(params.get('track_id') or ''), 'rejected', str(params.get('note') or ''), operator)
            if action == 'revoke_approval':
                return self._op_revoke_approval(str(params.get('track_id') or ''), operator)
            if action == 'publish':
                return self._op_publish(
                    str(params.get('track_id') or ''),
                    str(params.get('confirm_sha256') or ''),
                    bool(params.get('confirm_ack')),
                    operator,
                    jellyfin_token,
                )
            if action == 'rollback':
                return self._op_rollback(
                    str(params.get('publication_id') or ''),
                    bool(params.get('confirm_ack')),
                    operator,
                    jellyfin_token,
                )
            raise OpsError(400, f'unsupported_action:{action}')

    def _op_get_lrc(self, track_id: str):
        entry = self._load_track_entry(track_id)
        staging_path = self._resolve_staging_path(entry)
        content = staging_path.read_text(encoding='utf-8', errors='replace')
        digest = sha256_bytes(content.encode('utf-8'))
        lines = [ln for ln in content.splitlines() if ln.strip()]
        existing_kind = 'missing'
        target_filename = f"{entry.get('title') or track_id}.lrc"
        try:
            audio_path = self._resolve_audio_path(entry)
            target = audio_path.with_suffix('.lrc')
            existing_kind = classify_lrc(target)
            target_filename = target.name
        except OpsError:
            pass
        prior_pub = self._has_prior_active_publish(track_id)
        protected = existing_kind == 'synchronized' and not prior_pub
        return {
            'track_id': track_id,
            'title': str(entry.get('title') or track_id),
            'artist': str(entry.get('artist') or ''),
            'content': content,
            'sha256': digest,
            'line_count': len(lines),
            'review_state': self._effective_review_state(track_id),
            'existing_lrc_kind': existing_kind,
            'existing_synchronized_protected': protected,
            'target_filename': target_filename,
            'versions': self._load_versions(track_id),
        }

    def _op_get_version(self, track_id: str, version_id: str):
        self._load_track_entry(track_id)
        if not VERSION_ID_RE.match(version_id or ''):
            raise OpsError(400, 'invalid_version_id')
        vdir = (self.versions_root / track_id).resolve()
        candidate = (vdir / f'{version_id}.lrc').resolve()
        try:
            candidate.relative_to(vdir)
        except ValueError:
            raise OpsError(403, 'invalid_version_path')
        if not candidate.is_file():
            raise OpsError(404, 'version_not_found')
        versions = {v['version_id']: v for v in self._load_versions(track_id)}
        return {
            'track_id': track_id,
            'version_id': version_id,
            'content': candidate.read_text(encoding='utf-8', errors='replace'),
            'meta': versions.get(version_id),
        }

    def _op_edit_lrc(self, track_id: str, content, note: str, operator: str):
        if not isinstance(content, str):
            raise OpsError(400, 'content_must_be_string')
        normalized = content.replace('\r\n', '\n').replace('\r', '\n')
        raw = normalized.encode('utf-8')
        if len(raw) == 0 or len(raw) > MAX_LRC_BYTES:
            raise OpsError(400, 'invalid_lrc_size')
        non_empty = [ln.strip() for ln in normalized.splitlines() if ln.strip()]
        if not non_empty or not any(TIMESTAMP_RE.match(ln) for ln in non_empty):
            raise OpsError(400, 'lrc_requires_at_least_one_timestamp_line')

        entry = self._load_track_entry(track_id)
        staging_path = self._resolve_staging_path(entry)
        rmap = self._get_review_map()
        prior = rmap.get(track_id)
        prior_state = str(prior.get('state') or '') if isinstance(prior, dict) else ''
        effective_state = self._effective_review_state(track_id, rmap)
        old_sha = sha256_file(staging_path)
        new_sha = sha256_bytes(raw)
        if old_sha != new_sha:
            self._snapshot_version(track_id, staging_path, operator, note or 'Pre-edit snapshot')
            atomic_write_bytes(staging_path, raw, mode=0o644)
            aid = entry.get('artifact_id')
            if aid:
                atomic_write_bytes(self.state_dir / 'artifacts' / f'{aid}.lrc', raw, mode=0o644)
            if effective_state in {'approved', 'published'} or prior_state in {'approved', 'published'}:
                history = list(prior.get('history') or []) if isinstance(prior, dict) and isinstance(prior.get('history'), list) else []
                if isinstance(prior, dict):
                    history.append(dict(prior))
                rmap[track_id] = {**(prior or {'track_id': track_id}), 'track_id': track_id,
                                  'state': 'review', 'updated_utc': utc_now(),
                                  'operator': operator, 'note': 'Approval invalidated by edited staging candidate',
                                  'candidate_sha256': new_sha, 'history': history[-20:]}
                self._save_review_map(rmap)
                if effective_state == 'published':
                    stg_ledger = self._load_json(self.staging_ledger_path, {})
                    if isinstance(stg_ledger, dict) and isinstance(stg_ledger.get(track_id), dict):
                        stg_ledger[track_id]['state'] = 'staged_review_required'
                        stg_ledger[track_id]['updated_utc'] = utc_now()
                        atomic_write_json(self.staging_ledger_path, stg_ledger, mode=0o644)

        audit = self._append_audit(
            'DONE',
            f'LRC edited by {operator}',
            track=entry.get('title') or track_id,
            detail=f'lines={len(non_empty)} sha256={new_sha[:12]} note={note[:80]}',
        )
        self._patch_live_snapshot(track_id=track_id, audit_entry=audit)
        return self._op_get_lrc(track_id)

    def _op_restore_version(self, track_id: str, version_id: str, operator: str):
        entry = self._load_track_entry(track_id)
        staging_path = self._resolve_staging_path(entry)
        ver = self._op_get_version(track_id, version_id)
        self._snapshot_version(track_id, staging_path, operator, f'Auto-backup before restoring {version_id}')
        raw = ver['content'].encode('utf-8')
        atomic_write_bytes(staging_path, raw, mode=0o644)
        aid = entry.get('artifact_id')
        if aid:
            atomic_write_bytes(self.state_dir / 'artifacts' / f'{aid}.lrc', raw, mode=0o644)
        audit = self._append_audit(
            'DONE',
            f'LRC version restored ({version_id}) by {operator}',
            track=entry.get('title') or track_id,
            detail=f'sha256={sha256_bytes(raw)[:12]}',
        )
        self._patch_live_snapshot(track_id=track_id, audit_entry=audit)
        return self._op_get_lrc(track_id)

    def _op_review(self, track_id: str, new_state: str, note: str, operator: str):
        entry = self._load_track_entry(track_id)
        rmap = self._get_review_map()
        prior = rmap.get(track_id)
        history = list(prior.get('history') or []) if isinstance(prior, dict) and isinstance(prior.get('history'), list) else []
        if isinstance(prior, dict):
            history.append(dict(prior))
        rmap[track_id] = {
            'track_id': track_id,
            'state': new_state,
            'updated_utc': utc_now(),
            'operator': operator,
            'note': note[:240] if note else None,
            'candidate_sha256': sha256_file(self._resolve_staging_path(entry)),
            'history': history[-20:],
        }
        self._save_review_map(rmap)
        sev = 'DONE' if new_state == 'approved' else 'WARN'
        audit = self._append_audit(
            sev,
            f'Track marked [{new_state.upper()}] by {operator}',
            track=entry.get('title') or track_id,
            detail='Review ledger updated only; automatic publication remains disabled.',
        )
        self._patch_live_snapshot(track_id=track_id, audit_entry=audit)
        return {
            'track_id': track_id,
            'review_state': new_state,
            'updated_utc': rmap[track_id]['updated_utc'],
            'publication_enabled': False,
        }

    def _op_revoke_approval(self, track_id: str, operator: str):
        entry = self._load_track_entry(track_id)
        rmap = self._get_review_map()
        prior = rmap.get(track_id)
        current = self._effective_review_state(track_id, rmap)
        if current == 'published' or self._has_prior_active_publish(track_id):
            raise OpsError(409, 'published_candidate_requires_confirmed_rollback')
        if current != 'approved':
            raise OpsError(409, 'track_is_not_approved')
        history = list(prior.get('history') or []) if isinstance(prior, dict) and isinstance(prior.get('history'), list) else []
        if isinstance(prior, dict):
            history.append(dict(prior))
        rmap[track_id] = {**(prior or {'track_id': track_id}), 'track_id': track_id,
                          'state': 'review', 'updated_utc': utc_now(), 'operator': operator,
                          'note': 'Approval revoked; returned to review queue', 'history': history[-20:]}
        self._save_review_map(rmap)
        audit = self._append_audit('WARN', f'Approval revoked by {operator}',
                                   track=entry.get('title') or track_id,
                                   detail='Candidate returned to review; production lyrics were not modified.')
        self._patch_live_snapshot(track_id=track_id, audit_entry=audit)
        return {'track_id': track_id, 'review_state': 'review',
                'updated_utc': rmap[track_id]['updated_utc'], 'publication_enabled': False}

    def _op_publish(self, track_id: str, confirm_sha256: str, confirm_ack: bool, operator: str, jellyfin_token: str):
        if not confirm_ack:
            raise OpsError(400, 'explicit_confirmation_required')
        entry = self._load_track_entry(track_id)
        staging_path = self._resolve_staging_path(entry)
        audio_path = self._resolve_audio_path(entry)

        rmap = self._get_review_map()
        cur_review = self._effective_review_state(track_id, rmap)
        if cur_review not in {'approved', 'published'}:
            raise OpsError(409, 'track_must_be_approved_before_publish')

        staged_bytes = staging_path.read_bytes()
        if not staged_bytes or len(staged_bytes) > MAX_LRC_BYTES:
            raise OpsError(400, 'invalid_staging_lrc')
        staged_sha = sha256_bytes(staged_bytes)
        if not confirm_sha256 or confirm_sha256.strip().lower() != staged_sha:
            raise OpsError(409, 'staging_sha256_mismatch_reload_required')

        target = audio_path.with_suffix('.lrc')
        try:
            target.resolve().relative_to(self.music_root)
        except ValueError:
            raise OpsError(403, 'invalid_target_path')

        existing_kind = classify_lrc(target)
        prior_pub = self._has_prior_active_publish(track_id)
        if existing_kind == 'synchronized' and not prior_pub:
            audit = self._append_audit(
                'WARN',
                f'Publication blocked (existing synchronized lyrics protected)',
                track=entry.get('title') or track_id,
                detail=f'target={target.name}',
            )
            self._patch_live_snapshot(track_id=track_id, audit_entry=audit)
            raise OpsError(409, 'existing_synchronized_lyrics_protected')

        ts_id = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        pub_id = f'pub_{ts_id}_{track_id[:10]}'
        self.pub_backups_root.mkdir(parents=True, exist_ok=True)
        had_previous = target.is_file()
        backup_path = None
        backup_sha = None
        if had_previous:
            backup_path = self.pub_backups_root / f'{pub_id}.lrc'
            shutil.copy2(target, backup_path)
            backup_sha = sha256_file(backup_path)

        atomic_write_bytes(target, staged_bytes, mode=0o644)
        target_sha = sha256_file(target)

        # Update publication ledger
        pub_list = self._load_json(self.pub_ledger_path, [])
        if not isinstance(pub_list, list):
            pub_list = []
        record = {
            'id': pub_id,
            'status': 'written',
            'track_id': track_id,
            'title': entry.get('title') or track_id,
            'artist': entry.get('artist') or '',
            'candidate_sha256': staged_sha,
            'target_sha256': target_sha,
            'source_exists': True,
            'had_previous': had_previous,
            'backup': str(backup_path) if backup_path else None,
            'backup_sha256': backup_sha,
            'existing_synchronized_protected': False,
            'target': str(target),
            'publication_enabled': False,
            'operator': operator,
            'timestamp_utc': utc_now(),
            'rolled_back': False,
        }
        pub_list.append(record)
        atomic_write_json(self.pub_ledger_path, pub_list, mode=0o644)

        # Update review ledger and staging ledger
        rmap[track_id] = {
            'track_id': track_id,
            'state': 'published',
            'updated_utc': record['timestamp_utc'],
            'operator': operator,
            'publication_id': pub_id,
        }
        self._save_review_map(rmap)

        stg_ledger = self._load_json(self.staging_ledger_path, {})
        if isinstance(stg_ledger, dict) and track_id in stg_ledger and isinstance(stg_ledger[track_id], dict):
            stg_ledger[track_id]['state'] = 'published'
            stg_ledger[track_id]['updated_utc'] = record['timestamp_utc']
            atomic_write_json(self.staging_ledger_path, stg_ledger, mode=0o644)

        jf_refresh = self._trigger_jellyfin_refresh(audio_path, jellyfin_token)
        audit = self._append_audit(
            'DONE',
            f'Lyrics PUBLISHED by {operator} ({pub_id})',
            track=entry.get('title') or track_id,
            detail=f'target={target.name} sha256={target_sha[:12]} backup={bool(backup_path)} jellyfin_refresh={jf_refresh.get("refreshed")}',
        )
        self._patch_live_snapshot(track_id=track_id, audit_entry=audit)
        return {
            'publication_id': pub_id,
            'track_id': track_id,
            'status': 'written',
            'target_filename': target.name,
            'target_sha256': target_sha,
            'backup_available': bool(backup_path),
            'jellyfin_refresh': jf_refresh,
        }

    def _op_rollback(self, publication_id: str, confirm_ack: bool, operator: str, jellyfin_token: str):
        if not confirm_ack:
            raise OpsError(400, 'explicit_confirmation_required')
        if not PUB_ID_RE.match(publication_id or ''):
            raise OpsError(400, 'invalid_publication_id')

        pub_list = self._load_json(self.pub_ledger_path, [])
        if not isinstance(pub_list, list):
            raise OpsError(404, 'publication_not_found')

        target_rec = None
        for idx, rec in enumerate(pub_list):
            if not isinstance(rec, dict):
                continue
            rid = str(rec.get('id') or f'pub_{idx + 1:04d}')
            if rid == publication_id:
                target_rec = rec
                break
        if not target_rec:
            raise OpsError(404, 'publication_not_found')
        if target_rec.get('status') != 'written':
            raise OpsError(409, 'only_written_publications_can_be_rolled_back')
        if target_rec.get('rolled_back'):
            raise OpsError(409, 'publication_already_rolled_back')

        target = pathlib.Path(str(target_rec.get('target') or '')).resolve()
        try:
            target.relative_to(self.music_root)
        except ValueError:
            raise OpsError(403, 'invalid_target_path')
        if target.suffix.lower() != '.lrc':
            raise OpsError(403, 'invalid_target_extension')

        backup_str = target_rec.get('backup')
        if backup_str:
            bpath = pathlib.Path(str(backup_str)).resolve()
            try:
                bpath.relative_to(self.pub_backups_root.resolve())
            except ValueError:
                raise OpsError(403, 'invalid_backup_path')
            if not bpath.is_file():
                raise OpsError(404, 'backup_file_missing')
            if target_rec.get('backup_sha256') and sha256_file(bpath) != target_rec['backup_sha256']:
                raise OpsError(409, 'backup_checksum_mismatch')
            atomic_write_bytes(target, bpath.read_bytes(), mode=0o644)
            action_detail = f'Restored verified backup {bpath.name}'
        else:
            if target.is_file():
                cur_sha = sha256_file(target)
                if target_rec.get('target_sha256') and cur_sha != target_rec['target_sha256']:
                    raise OpsError(409, 'target_modified_externally_refusing_delete')
                target.unlink()
            action_detail = f'Removed published {target.name} (no prior lyrics existed)'

        now_iso = utc_now()
        target_rec['rolled_back'] = True
        target_rec['rolled_back_utc'] = now_iso
        tid = str(target_rec.get('track_id') or '')

        rb_id = f'rb_{datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")}_{tid[:10]}'
        pub_list.append({
            'id': rb_id,
            'status': 'rolled_back',
            'track_id': tid,
            'title': target_rec.get('title') or tid,
            'artist': target_rec.get('artist') or '',
            'target': str(target),
            'rollback_of': publication_id,
            'operator': operator,
            'timestamp_utc': now_iso,
            'reason': action_detail,
        })
        atomic_write_json(self.pub_ledger_path, pub_list, mode=0o644)

        # Revert review & staging state to approved/staged_review_required
        rmap = self._get_review_map()
        rmap[tid] = {
            'track_id': tid,
            'state': 'approved',
            'updated_utc': now_iso,
            'operator': operator,
            'note': f'Rolled back publication {publication_id}',
        }
        self._save_review_map(rmap)

        stg_ledger = self._load_json(self.staging_ledger_path, {})
        if isinstance(stg_ledger, dict) and tid in stg_ledger and isinstance(stg_ledger[tid], dict):
            stg_ledger[tid]['state'] = 'staged_review_required'
            stg_ledger[tid]['updated_utc'] = now_iso
            atomic_write_json(self.staging_ledger_path, stg_ledger, mode=0o644)

        # Optional Jellyfin refresh
        audio_candidate = None
        try:
            entry = self._load_track_entry(tid)
            audio_candidate = self._resolve_audio_path(entry)
        except OpsError:
            pass
        jf_refresh = self._trigger_jellyfin_refresh(audio_candidate, jellyfin_token) if audio_candidate else {'refreshed': False}

        audit = self._append_audit(
            'WARN',
            f'Publication ROLLED BACK by {operator} ({publication_id})',
            track=target_rec.get('title') or tid,
            detail=action_detail,
        )
        self._patch_live_snapshot(track_id=tid, audit_entry=audit)
        return {
            'rollback_id': rb_id,
            'publication_id': publication_id,
            'track_id': tid,
            'status': 'rolled_back',
            'detail': action_detail,
            'jellyfin_refresh': jf_refresh,
        }


def make_unix_handler(service: LyricsOpsService):
    class OpsHandler(socketserver.StreamRequestHandler):
        def handle(self):
            raw = self.rfile.readline(MAX_REQ_BYTES + 1)
            if not raw or len(raw) > MAX_REQ_BYTES:
                self._send({'ok': False, 'code': 413, 'error': 'request_too_large'})
                return
            try:
                req = json.loads(raw.decode('utf-8'))
                if not isinstance(req, dict):
                    raise OpsError(400, 'invalid_json_object')
                res = service.handle(
                    action=str(req.get('action') or ''),
                    params=req.get('params') or {},
                    operator=str(req.get('operator') or 'admin'),
                    jellyfin_token=str(req.get('jellyfin_token') or ''),
                )
                self._send({'ok': True, 'data': res})
            except OpsError as exc:
                self._send({'ok': False, 'code': exc.code, 'error': exc.message})
            except Exception as exc:
                self._send({'ok': False, 'code': 500, 'error': f'internal_error:{type(exc).__name__}'})

        def _send(self, payload):
            self.wfile.write((json.dumps(payload, ensure_ascii=False) + '\n').encode('utf-8'))
            self.wfile.flush()

    return OpsHandler


class ThreadingUnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def main():
    SOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    if SOCK_PATH.exists():
        SOCK_PATH.unlink()
    svc = LyricsOpsService()
    with ThreadingUnixServer(str(SOCK_PATH), make_unix_handler(svc)) as srv:
        os.chmod(SOCK_PATH, 0o660)
        try:
            gid = grp.getgrnam(DASHBOARD_GROUP).gr_gid
            os.chown(SOCK_PATH, -1, gid)
            os.chown(SOCK_PATH.parent, -1, gid)
            os.chmod(SOCK_PATH.parent, 0o750)
        except Exception:
            pass
        srv.serve_forever()


if __name__ == '__main__':
    main()
