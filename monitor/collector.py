#!/usr/bin/env python3
import datetime
import hashlib
import json
import os
import pathlib
import re
import shutil
import socket
import subprocess
import urllib.request
from zoneinfo import ZoneInfo

APP_ROOT = pathlib.Path(os.environ.get('LYRICS_SYNC_ROOT', '/srv/appdata/jellyfin-lyrics-sync'))
MUSIC_ROOT = pathlib.Path(os.environ.get('LYRICS_MUSIC_ROOT', '/srv/shares/media/JellyMusic'))
OUT_DIR = pathlib.Path(os.environ.get('DASHBOARD_STATE_DIR', '/var/lib/jellyfin-lyrics-dashboard'))
ARTIFACTS_DIR = OUT_DIR / 'artifacts'
SNAPSHOT_PATH = OUT_DIR / 'status.json'
AUDIO_EXT = {'.mp3', '.flac', '.m4a', '.wav', '.ogg', '.opus', '.aac'}
PINNED_IMAGE = 'thrsrv/jellyfin-lyrics-sync:phase4-pinned'
MAX_ARTIFACT_BYTES = 512 * 1024
TERMINAL_LEDGER_STATES = {'staged_review_required', 'published', 'rejected_instrumental'}
TIMESTAMP_RE = re.compile(r'^\s*\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]')


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc)


def iso_utc(dt=None):
    return (dt or utc_now()).isoformat()


def load_json(path, warnings, label, required=False):
    p = pathlib.Path(path)
    if not p.exists():
        if required:
            warnings.append(f'Missing {label}: {p.name}')
        return None
    try:
        return json.loads(p.read_text(encoding='utf-8'))
    except Exception as exc:
        warnings.append(f'Unreadable {label} ({p.name}): {type(exc).__name__}')
        return None


def run_cmd(args, timeout=12):
    try:
        proc = subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False)
        return proc.returncode, proc.stdout.strip(), proc.stderr.strip()
    except Exception as exc:
        return -1, '', str(exc)


def parse_systemd_timestamp(val):
    if not val or val in {'0', 'n/a', ''}:
        return None
    try:
        s = str(val).strip()
        if s.startswith('@'):
            sec = float(s[1:])
            if sec <= 0:
                return None
            return datetime.datetime.fromtimestamp(sec, tz=datetime.timezone.utc).isoformat()
        usec = int(s)
        if usec <= 0:
            return None
        return datetime.datetime.fromtimestamp(usec / 1_000_000, tz=datetime.timezone.utc).isoformat()
    except Exception:
        return None


def systemd_show(unit, props, warnings):
    rc, out, err = run_cmd(['systemctl', 'show', unit, '--no-pager', '--timestamp=unix'] + [f'-p{p}' for p in props])
    if rc != 0:
        warnings.append(f'Failed to inspect systemd unit {unit}: {err or "exit " + str(rc)}')
        return None
    data = {}
    for line in out.splitlines():
        if '=' in line:
            k, v = line.split('=', 1)
            data[k] = v
    return data


def read_service_info(unit, warnings):
    props = ['ActiveState', 'SubState', 'Result', 'UnitFileState', 'ExecMainStartTimestampUSec', 'ExecMainExitTimestampUSec', 'NextElapseUSecRealtime', 'LastTriggerUSec']
    raw = systemd_show(unit, props, warnings)
    if not raw:
        return {'active': 'unknown', 'sub': 'unknown', 'result': 'unknown'}
    info = {
        'active': raw.get('ActiveState', 'unknown'),
        'sub': raw.get('SubState', 'unknown'),
        'result': raw.get('Result', 'unknown'),
        'enabled': raw.get('UnitFileState', 'unknown'),
    }
    next_run = parse_systemd_timestamp(raw.get('NextElapseUSecRealtime'))
    if next_run:
        info['next_run_utc'] = next_run
    last_run = parse_systemd_timestamp(raw.get('LastTriggerUSec')) or parse_systemd_timestamp(raw.get('ExecMainExitTimestampUSec'))
    if last_run:
        info['last_run_utc'] = last_run
    started = parse_systemd_timestamp(raw.get('ExecMainStartTimestampUSec'))
    if started:
        info['started_utc'] = started
    return info


def classify_lrc(lrc_path):
    if not lrc_path.exists():
        return 'missing'
    try:
        text = lrc_path.read_text(encoding='utf-8', errors='replace')
    except Exception:
        return 'missing'
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if not lines:
        return 'missing'
    if any(TIMESTAMP_RE.match(line) for line in lines):
        return 'synchronized'
    return 'plain'


def stable_id(path_obj):
    return hashlib.sha256(str(path_obj).encode('utf-8')).hexdigest()[:32]


def scan_library(music_root, cfg, ledger, warnings):
    if not music_root.exists() or not music_root.is_dir():
        warnings.append(f'Music library directory unavailable: {music_root}')
        return None, None
    ex = (cfg or {}).get('exclude') or {}
    excluded_ids = set(ex.get('item_ids') or [])
    excluded_paths = {str(x) for x in (ex.get('paths') or [])}
    excluded_folders = [str(x) for x in (ex.get('folders') or [])]
    excluded_patterns = [str(x).lower() for x in (ex.get('patterns') or [])]
    ledger_map = ledger if isinstance(ledger, dict) else {}

    total = sync_count = plain_count = missing_count = 0
    pending = []
    try:
        for p in sorted(music_root.rglob('*')):
            if not p.is_file() or p.suffix.lower() not in AUDIO_EXT:
                continue
            total += 1
            lrc_kind = classify_lrc(p.with_suffix('.lrc'))
            if lrc_kind == 'synchronized':
                sync_count += 1
                continue
            if lrc_kind == 'plain':
                plain_count += 1
            else:
                missing_count += 1

            rel = str(p.relative_to(music_root))
            sid = stable_id(p)
            if sid in excluded_ids or rel in excluded_paths:
                continue
            if any(rel.startswith(x.rstrip('/') + '/') or rel == x for x in excluded_folders):
                continue
            if any(x in rel.lower() for x in excluded_patterns):
                continue
            state = (ledger_map.get(sid) or {}).get('state') if isinstance(ledger_map.get(sid), dict) else None
            if state in TERMINAL_LEDGER_STATES:
                continue
            pending.append({
                'id': sid,
                'title': p.stem,
                'artist': p.parent.name,
                'state': state or 'pending',
                'source': 'current_discovery',
                'detail': 'Has plain lyrics (.lrc without timestamps)' if lrc_kind == 'plain' else 'No lyrics file',
            })
    except Exception as exc:
        warnings.append(f'Library scan incomplete: {type(exc).__name__}')
        return None, None

    coverage = {
        'library_total': total,
        'existing_synchronized': sync_count,
        'existing_plain': plain_count,
        'missing_lyrics': missing_count,
        'ai_pending': len(pending),
    }
    return coverage, pending


def resolve_host_staging_file(app_root, staging_ref):
    if not staging_ref or not isinstance(staging_ref, str):
        return None
    staging_root = (app_root / 'staging').resolve()
    candidate = None
    if staging_ref.startswith('/app/staging/'):
        rel = staging_ref[len('/app/staging/'):]
        candidate = (staging_root / rel).resolve()
    else:
        p = pathlib.Path(staging_ref)
        if p.is_absolute():
            candidate = p.resolve()
        else:
            candidate = (staging_root / p).resolve()
    try:
        candidate.relative_to(staging_root)
    except ValueError:
        return None
    if not candidate.is_file() or candidate.suffix.lower() != '.lrc':
        return None
    try:
        if candidate.stat().st_size > MAX_ARTIFACT_BYTES:
            return None
    except OSError:
        return None
    return candidate


def opaque_artifact_id(host_path):
    return hashlib.sha256(str(host_path).encode('utf-8')).hexdigest()[:24]


def duration_between(start_iso, end_iso):
    if not start_iso or not end_iso:
        return None
    try:
        s = datetime.datetime.fromisoformat(start_iso)
        e = datetime.datetime.fromisoformat(end_iso)
        sec = round((e - s).total_seconds(), 1)
        return sec if sec >= 0 else None
    except Exception:
        return None


def parse_worker_record(data, filename, app_root, source_label, artifact_map):
    if not isinstance(data, dict):
        return None
    tid = str(data.get('track_id') or data.get('id') or pathlib.Path(filename).stem)
    title = str(data.get('title') or tid)
    artist = str(data.get('artist') or '')
    status = str(data.get('status') or 'unknown')
    q = data.get('selected_quality') if isinstance(data.get('selected_quality'), dict) else {}
    signals = [str(x) for x in (q.get('review_signals') or []) if isinstance(x, str)]
    phrases = [str(x) for x in (q.get('suspicious_phrase_hits') or []) if isinstance(x, str)]
    manual = [str(x) for x in (q.get('manual_checks') or []) if isinstance(x, str)]
    staging_host = resolve_host_staging_file(app_root, data.get('staging_file'))
    aid = None
    if staging_host is not None:
        aid = opaque_artifact_id(staging_host)
        artifact_map[aid] = staging_host
    rec = {
        'id': tid,
        'title': title,
        'artist': artist,
        'state': status,
        'updated_utc': data.get('finished_utc') or data.get('started_utc'),
        'language': data.get('detected_language') or data.get('automatic_language') or None,
        'method': data.get('selected_method') or None,
        'line_count': data.get('line_count') if isinstance(data.get('line_count'), int) else (q.get('segments') if isinstance(q.get('segments'), int) else None),
        'duration_seconds': duration_between(data.get('started_utc'), data.get('finished_utc')),
        'signals': signals,
        'phrase_hits': phrases,
        'manual_checks': manual,
        'artifact_id': aid,
        'artifact_available': aid is not None,
        'source': source_label,
    }
    if data.get('alignment_error'):
        rec['detail'] = str(data.get('alignment_error'))[:240]
    return rec


def collect_worker_reports(app_root, ledger_ids, warnings, artifact_map):
    reports_dir = app_root / 'reports'
    by_id = {}
    history = []
    if not reports_dir.exists():
        return by_id, history
    for p in sorted(reports_dir.glob('phase*-worker-*.json')):
        data = load_json(p, warnings, f'worker report {p.name}')
        if not isinstance(data, dict):
            continue
        tid = str(data.get('track_id') or data.get('id') or p.stem)
        is_current = tid in ledger_ids
        label = 'current_ledger_worker' if is_current else ('historical_pilot' if p.name.startswith(('phase10-', 'phase11-')) else 'historical_worker')
        rec = parse_worker_record(data, p.name, app_root, label, artifact_map)
        if not rec:
            continue
        prev = by_id.get(tid)
        if not prev or (rec.get('updated_utc') or '') >= (prev.get('updated_utc') or ''):
            by_id[tid] = rec
        if not is_current:
            history.append(rec)
    history.sort(key=lambda x: x.get('updated_utc') or '', reverse=True)
    return by_id, history


def inspect_docker_and_ollama(warnings):
    health = []
    worker_count = None
    rc, out, err = run_cmd(['docker', 'ps', '--format', '{{.Names}}\t{{.Image}}\t{{.Status}}'])
    if rc != 0:
        warnings.append(f'Docker inspection unavailable: {err or "exit " + str(rc)}')
        health.append({'name': 'Jellyfin-Media', 'state': 'unknown', 'detail': 'Docker status unavailable'})
        health.append({'name': 'thrsrv-ai', 'state': 'unknown', 'detail': 'Docker status unavailable'})
    else:
        rows = []
        for line in out.splitlines():
            parts = line.split('\t')
            if len(parts) >= 3:
                rows.append((parts[0], parts[1], parts[2]))
        by_name = {name: (img, status) for name, img, status in rows}
        for target in ['Jellyfin-Media', 'thrsrv-ai']:
            if target in by_name:
                _, st = by_name[target]
                healthy = '(healthy)' in st.lower() or st.lower().startswith('up')
                state = 'healthy' if '(healthy)' in st.lower() else ('running' if healthy else 'unhealthy')
                health.append({'name': target, 'state': state, 'detail': st})
            else:
                health.append({'name': target, 'state': 'down', 'detail': 'Container not running'})
        worker_count = sum(1 for _, img, _ in rows if img == PINNED_IMAGE)

    ollama_state = 'unknown'
    ollama_detail = 'Not reachable'
    for url in ['http://172.17.0.1:11434/api/version', 'http://127.0.0.1:11434/api/version']:
        try:
            with urllib.request.urlopen(url, timeout=2) as resp:
                if resp.status == 200:
                    payload = json.loads(resp.read().decode('utf-8', errors='replace'))
                    ver = payload.get('version', 'responding')
                    ollama_state = 'healthy'
                    ollama_detail = f'Ollama API v{ver} reachable'
                    break
        except Exception:
            continue
    health.append({'name': 'Ollama', 'state': ollama_state, 'detail': ollama_detail})
    return health, worker_count


def inspect_gpu(warnings):
    rc, out, err = run_cmd(['nvidia-smi', '--query-gpu=name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'])
    if rc != 0 or not out:
        warnings.append(f'GPU telemetry unavailable: {err or "exit " + str(rc)}')
        return None
    parts = [x.strip() for x in out.splitlines()[0].split(',')]
    if len(parts) < 4:
        return None
    try:
        return {
            'name': parts[0],
            'utilization_percent': float(parts[1]),
            'used_mib': float(parts[2]),
            'total_mib': float(parts[3]),
        }
    except ValueError:
        return None


def sync_artifacts(artifacts_dir, artifact_map, warnings):
    try:
        artifacts_dir.mkdir(parents=True, exist_ok=True)
        keep = set()
        for aid, src in artifact_map.items():
            dst = artifacts_dir / f'{aid}.lrc'
            tmp = artifacts_dir / f'.{aid}.lrc.tmp'
            shutil.copyfile(src, tmp)
            os.chmod(tmp, 0o644)
            os.replace(tmp, dst)
            keep.add(dst.name)
        for existing in artifacts_dir.glob('*.lrc'):
            if existing.name not in keep:
                existing.unlink(missing_ok=True)
    except Exception as exc:
        warnings.append(f'Artifact staging copy warning: {type(exc).__name__}')


def build_snapshot(app_root=APP_ROOT, music_root=MUSIC_ROOT, collect_live_system=True):
    warnings = []
    artifact_map = {}

    cfg = load_json(app_root / 'config/config.json', warnings, 'config', required=True)
    sched = (cfg or {}).get('schedule') if isinstance((cfg or {}).get('schedule'), dict) else {}
    tz_name = str(sched.get('timezone') or 'America/Edmonton')
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        warnings.append(f'Invalid timezone in config: {tz_name}')
        tz = datetime.timezone.utc
        tz_name = 'UTC'

    now_utc = utc_now()
    now_local = now_utc.astimezone(tz)
    start_str = str(sched.get('start_local') or '03:00')
    end_str = str(sched.get('end_local') or '07:00')
    try:
        sh, sm = [int(x) for x in start_str.split(':')[:2]]
        eh, em = [int(x) for x in end_str.split(':')[:2]]
        cur_m = now_local.hour * 60 + now_local.minute
        in_window = (sh * 60 + sm) <= cur_m < (eh * 60 + em)
    except Exception:
        in_window = False

    if collect_live_system:
        ai_svc = read_service_info('jellyfin-lyrics-sync-ai-staging-current.service', warnings)
        ai_timer = read_service_info('jellyfin-lyrics-sync-ai-staging.timer', warnings)
        lrc_svc = read_service_info('jellyfin-lyrics-sync-lrclib.service', warnings)
        lrc_timer = read_service_info('jellyfin-lyrics-sync-lrclib.timer', warnings)
        health, worker_count = inspect_docker_and_ollama(warnings)
        gpu = inspect_gpu(warnings)
    else:
        ai_svc = {'active': 'inactive', 'sub': 'dead', 'result': 'success'}
        ai_timer = {'active': 'active', 'sub': 'waiting', 'result': 'success', 'enabled': 'enabled'}
        lrc_svc = {'active': 'inactive', 'sub': 'dead', 'result': 'success'}
        lrc_timer = {'active': 'active', 'sub': 'waiting', 'result': 'success', 'enabled': 'enabled'}
        health = []
        worker_count = 0
        gpu = None

    ledger_raw = load_json(app_root / 'ledger/phase13-ai-staging.json', warnings, 'AI ledger', required=True)
    if ledger_raw is None:
        ledger_map = None
    elif isinstance(ledger_raw, dict):
        ledger_map = ledger_raw
    else:
        warnings.append('AI ledger has unexpected format')
        ledger_map = None

    current_run = load_json(app_root / 'reports/phase13-current-run.json', warnings, 'last AI run report')
    current_queue = load_json(app_root / 'reports/phase13-current-queue.json', warnings, 'current queue report')
    heartbeat = load_json(app_root / 'work/phase11-heartbeat.json', warnings, 'worker heartbeat')
    lrclib_last = load_json(app_root / 'reports/phase9-lrclib-last-run.json', warnings, 'LRCLIB last run report')

    ledger_ids = set(ledger_map.keys()) if isinstance(ledger_map, dict) else set()
    worker_by_id, history = collect_worker_reports(app_root, ledger_ids, warnings, artifact_map)

    ledger_tracks = []
    if isinstance(ledger_map, dict):
        for tid, entry in ledger_map.items():
            if not isinstance(entry, dict):
                continue
            w = worker_by_id.get(tid)
            rec = {
                'id': str(tid),
                'title': str(entry.get('title') or (w or {}).get('title') or tid),
                'artist': str((w or {}).get('artist') or ''),
                'state': str(entry.get('state') or 'unknown'),
                'updated_utc': entry.get('updated_utc') or (w or {}).get('updated_utc'),
                'language': (w or {}).get('language'),
                'method': (w or {}).get('method'),
                'line_count': (w or {}).get('line_count'),
                'duration_seconds': (w or {}).get('duration_seconds'),
                'signals': (w or {}).get('signals') or [],
                'phrase_hits': (w or {}).get('phrase_hits') or [],
                'manual_checks': (w or {}).get('manual_checks') or [],
                'artifact_id': (w or {}).get('artifact_id'),
                'artifact_available': bool((w or {}).get('artifact_available')),
                'source': 'current_ledger',
            }
            if (w or {}).get('detail'):
                rec['detail'] = w['detail']
            ledger_tracks.append(rec)
        ledger_tracks.sort(key=lambda x: x.get('updated_utc') or '', reverse=True)

    coverage, pending = scan_library(music_root, cfg, ledger_map, warnings)

    svc_running = ai_svc.get('active') in {'active', 'activating'} or (isinstance(worker_count, int) and worker_count > 0)
    last_stop_reason = (current_run or {}).get('stopped_reason') if isinstance(current_run, dict) else None
    if ai_svc.get('active') == 'unknown' and worker_count is None:
        svc_state = 'unknown'
    elif svc_running:
        svc_state = 'running'
    elif ai_svc.get('active') == 'failed' or ai_svc.get('result') not in {'success', 'unknown', ''}:
        svc_state = 'failed'
    elif last_stop_reason == 'resource_deferred':
        svc_state = 'deferred'
    else:
        svc_state = 'idle'

    current_track = None
    if svc_running:
        hb_tid = (heartbeat or {}).get('track_id') if isinstance(heartbeat, dict) else None
        q_tracks = (current_queue or {}).get('tracks') if isinstance(current_queue, dict) else []
        matched = None
        if isinstance(q_tracks, list):
            for t in q_tracks:
                if isinstance(t, dict) and (not hb_tid or t.get('id') == hb_tid):
                    matched = t
                    break
        if matched:
            current_track = {
                'id': str(matched.get('id') or hb_tid or 'active'),
                'title': str(matched.get('title') or 'Active track'),
                'artist': str(matched.get('artist') or ''),
                'state': str((heartbeat or {}).get('stage') or 'worker_running'),
                'updated_utc': (heartbeat or {}).get('last_heartbeat_utc'),
                'source': 'live_worker',
            }

    if isinstance(ledger_map, dict):
        staged_review = sum(1 for x in ledger_tracks if x['state'] in {'staged_review_required', 'review_required'})
        rejected = sum(1 for x in ledger_tracks if x['state'] == 'rejected_instrumental')
        completed = sum(1 for x in ledger_tracks if x['state'] in {'staged_review_required', 'review_required', 'published', 'rejected_instrumental'})
        failed_cnt = sum(1 for x in ledger_tracks if x['state'] in {'failed', 'timeout'})
        deferred_cnt = sum(1 for x in ledger_tracks if x['state'] == 'deferred_resource_conflict')
        ledger_total = len(ledger_tracks)
    else:
        staged_review = rejected = completed = failed_cnt = deferred_cnt = ledger_total = None

    all_results = ledger_tracks + history
    flagged_results = sum(1 for x in all_results if (x.get('signals') or x.get('phrase_hits')))

    lrc_tracks = (lrclib_last or {}).get('tracks') if isinstance(lrclib_last, dict) else None
    no_match_cnt = sum(1 for t in lrc_tracks if isinstance(t, dict) and t.get('state') == 'no_match') if isinstance(lrc_tracks, list) else None
    uncertain_cnt = (lrclib_last or {}).get('uncertain') if isinstance(lrclib_last, dict) else None
    lrc_errors = len((lrclib_last or {}).get('errors') or []) if isinstance(lrclib_last, dict) and isinstance((lrclib_last or {}).get('errors'), list) else None

    quality_cfg = (cfg or {}).get('quality') if isinstance((cfg or {}).get('quality'), dict) else {}
    rs_cfg = quality_cfg.get('review_signals') if isinstance(quality_cfg.get('review_signals'), dict) else {}
    models_cfg = (cfg or {}).get('models') if isinstance((cfg or {}).get('models'), dict) else {}

    publish_val = cfg.get('publish') if isinstance(cfg, dict) and isinstance(cfg.get('publish'), bool) else None

    snapshot = {
        'schema_version': 1,
        'transport': 'live',
        'collected_utc': iso_utc(now_utc),
        'host': socket.gethostname(),
        'server_local': now_local.isoformat(),
        'timezone': tz_name,
        'schedule': {
            'start': start_str,
            'end': end_str,
            'in_window': in_window,
            'next_run_utc': ai_timer.get('next_run_utc') or None,
            'timer_enabled': ai_timer.get('enabled') == 'enabled',
            'timer_active': ai_timer.get('active') == 'active',
            'max_heavy_jobs': int(sched.get('max_heavy_jobs') or (cfg or {}).get('max_heavy_jobs') or 1),
            'sequential': bool(sched.get('sequential', True)),
        },
        'publication_enabled': publish_val,
        'service': {
            **ai_svc,
            'state': svc_state,
            'worker_count': worker_count,
            'current_track': current_track,
            'heartbeat_stage': (heartbeat or {}).get('stage') if isinstance(heartbeat, dict) else None,
            'heartbeat_utc': (heartbeat or {}).get('last_heartbeat_utc') if isinstance(heartbeat, dict) else None,
        },
        'counts': {
            'library_total': coverage['library_total'] if coverage else None,
            'existing_synchronized': coverage['existing_synchronized'] if coverage else None,
            'existing_plain': coverage['existing_plain'] if coverage else None,
            'missing_lyrics': coverage['missing_lyrics'] if coverage else None,
            'ai_pending': coverage['ai_pending'] if coverage else None,
            'ledger_total': ledger_total,
            'completed': completed,
            'staged_review': staged_review,
            'rejected': rejected,
            'failed': failed_cnt,
            'deferred': deferred_cnt,
            'historical_results': len(history),
            'flagged_results': flagged_results,
        },
        'pending': pending if pending is not None else [],
        'ledger': ledger_tracks,
        'history': history,
        'last_run': {
            'status': str((current_run or {}).get('status') or 'unknown') if isinstance(current_run, dict) else 'unknown',
            'finished_utc': (current_run or {}).get('finished_utc') if isinstance(current_run, dict) else None,
            'started_utc': (current_run or {}).get('started_utc') if isinstance(current_run, dict) else None,
            'processed': (current_run or {}).get('processed') if isinstance(current_run, dict) else None,
            'failed': (current_run or {}).get('failed') if isinstance(current_run, dict) else None,
            'deferred': (current_run or {}).get('deferred') if isinstance(current_run, dict) else None,
            'stopped_reason': last_stop_reason,
        },
        'lrclib': {
            'service': lrc_svc,
            'timer': lrc_timer,
            'last_run_utc': (lrclib_last or {}).get('utc') if isinstance(lrclib_last, dict) else None,
            'current_tracks': (lrclib_last or {}).get('current_tracks') if isinstance(lrclib_last, dict) else None,
            'skipped_existing': (lrclib_last or {}).get('skipped_existing') if isinstance(lrclib_last, dict) else None,
            'queried': (lrclib_last or {}).get('queried') if isinstance(lrclib_last, dict) else None,
            'writes': (lrclib_last or {}).get('writes') if isinstance(lrclib_last, dict) else None,
            'no_match': no_match_cnt,
            'uncertain': uncertain_cnt,
            'errors': lrc_errors,
        },
        'health': health,
        'gpu': gpu,
        'policy': {
            'default_model': str(models_cfg.get('default') or 'small'),
            'escalation': [str(x) for x in (models_cfg.get('escalation') or ['medium', 'large-v3'])],
            'demucs': str(models_cfg.get('demucs') or 'conditional'),
            'manual_checks': [str(x) for x in (rs_cfg.get('manual_checks') or [])],
            'flag_only': bool(rs_cfg.get('flag_only', True)),
        },
        'warnings': warnings,
    }
    return snapshot, artifact_map


def write_snapshot(out_dir=OUT_DIR):
    out_dir = pathlib.Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    snapshot, artifact_map = build_snapshot()
    sync_artifacts(out_dir / 'artifacts', artifact_map, snapshot['warnings'])
    tmp = out_dir / '.status.json.tmp'
    tmp.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.chmod(tmp, 0o644)
    os.replace(tmp, out_dir / 'status.json')
    return snapshot


if __name__ == '__main__':
    write_snapshot()
