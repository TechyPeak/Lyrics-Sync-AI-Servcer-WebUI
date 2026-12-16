import http.cookiejar
import json
import pathlib
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

from monitor import collector, http_server, ops_daemon


class MonitorTests(unittest.TestCase):
    def make_fixture(self):
        td = tempfile.TemporaryDirectory()
        root = pathlib.Path(td.name)
        app = root / 'app'
        music = root / 'music'
        state = root / 'state'
        for d in ['config', 'ledger', 'reports', 'staging/phase11-ai', 'work', 'backups']:
            (app / d).mkdir(parents=True, exist_ok=True)
        (music / 'ArtistA').mkdir(parents=True, exist_ok=True)
        state.mkdir(parents=True, exist_ok=True)

        (music / 'ArtistA' / 'Synced.mp3').write_bytes(b'ID3synced-audio-bytes-0123456789')
        (music / 'ArtistA' / 'Synced.lrc').write_text('[00:01.00] Existing Sync\n', encoding='utf-8')
        (music / 'ArtistA' / 'Plain.mp3').write_bytes(b'ID3plain-audio-bytes-0123456789')
        (music / 'ArtistA' / 'Plain.lrc').write_text('Plain lyrics only\n', encoding='utf-8')
        (music / 'ArtistA' / 'Missing.mp3').write_bytes(b'ID3missing-audio-bytes')
        (music / 'ArtistA' / 'Staged.mp3').write_bytes(b'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ')

        staged_id = collector.stable_id(music / 'ArtistA' / 'Staged.mp3')
        synced_id = collector.stable_id(music / 'ArtistA' / 'Synced.mp3')
        (app / 'config/config.json').write_text(json.dumps({
            'publish': False,
            'schedule': {'timezone': 'America/Edmonton', 'start_local': '00:00', 'end_local': '06:00', 'sequential': True, 'max_heavy_jobs': 1},
            'exclude': {'item_ids': [], 'paths': [], 'folders': [], 'patterns': []},
            'quality': {'review_signals': {'flag_only': True, 'manual_checks': ['missing_verses']}},
        }), encoding='utf-8')
        (app / 'ledger/phase13-ai-staging.json').write_text(json.dumps({
            staged_id: {'state': 'staged_review_required', 'title': 'Staged', 'updated_utc': '2026-12-15T21:06:45+00:00'},
        }), encoding='utf-8')
        (app / 'staging/phase11-ai' / f'{staged_id}.lrc').write_text('[00:02.00] مرحبا بالعالم\n[00:05.50] Second line\n', encoding='utf-8')
        (app / 'staging/phase11-ai/hist-1.lrc').write_text('[00:03.00] Hist\n', encoding='utf-8')
        (app / 'reports' / f'phase11-worker-{staged_id}.json').write_text(json.dumps({
            'track_id': staged_id,
            'title': 'Staged',
            'artist': 'ArtistA',
            'status': 'staged_review_required',
            'started_utc': '2026-12-15T21:06:00+00:00',
            'finished_utc': '2026-12-15T21:06:40+00:00',
            'detected_language': 'ar',
            'selected_method': 'small',
            'line_count': 2,
            'staging_file': f'/app/staging/phase11-ai/{staged_id}.lrc',
            'selected_quality': {
                'review_signals': ['suspicious_common_phrase'],
                'suspicious_phrase_hits': ['اشتركوا في القناة'],
                'manual_checks': ['missing_verses'],
            },
        }), encoding='utf-8')
        (app / 'reports/phase11-worker-hist-1.json').write_text(json.dumps({
            'track_id': 'hist-1',
            'title': 'Historical Track',
            'artist': 'ArtistB',
            'status': 'staged_review_required',
            'finished_utc': '2026-12-14T10:00:00+00:00',
            'staging_file': '/app/staging/phase11-ai/hist-1.lrc',
        }), encoding='utf-8')
        (app / 'work/phase11-heartbeat.json').write_text(json.dumps({
            'stage': 'worker_running',
            'track_id': staged_id,
            'last_heartbeat_utc': '2026-12-15T10:00:00+00:00',
        }), encoding='utf-8')
        return td, app, music, state, staged_id, synced_id

    def test_collector_separates_coverage_pending_ledger_and_history(self):
        td, app, music, state, staged_id, _ = self.make_fixture()
        try:
            snap, artifacts, track_index = collector.build_snapshot(app_root=app, music_root=music, collect_live_system=False)
            self.assertEqual(snap['service']['state'], 'idle')
            self.assertIsNone(snap['service']['current_track'])
            self.assertEqual(snap['counts']['library_total'], 4)
            self.assertEqual(snap['counts']['existing_synchronized'], 1)
            self.assertEqual(snap['counts']['existing_plain'], 1)
            self.assertEqual(snap['counts']['missing_lyrics'], 2)
            self.assertEqual(snap['counts']['ai_pending'], 2)
            self.assertIsNone(snap['system_resources'])
            self.assertEqual(snap['counts']['ledger_total'], 1)
            self.assertEqual(snap['counts']['staged_review'], 1)
            self.assertEqual(snap['counts']['approved'], 0)
            self.assertEqual(snap['counts']['published'], 0)
            self.assertEqual(snap['counts']['historical_results'], 1)
            self.assertEqual(snap['ledger'][0]['id'], staged_id)
            self.assertEqual(snap['ledger'][0]['review_state'], 'review')
            self.assertTrue(snap['ledger'][0]['audio_available'])
            self.assertTrue(snap['ledger'][0]['artifact_available'])
            self.assertEqual(len(artifacts), 2)
            self.assertIn(staged_id, track_index)
        finally:
            td.cleanup()

    def test_parse_systemd_unix_timestamp(self):
        self.assertEqual(collector.parse_systemd_timestamp('@1797411600'), '2026-12-16T09:00:00+00:00')
        self.assertIsNone(collector.parse_systemd_timestamp(''))
        self.assertIsNone(collector.parse_systemd_timestamp('0'))

    def test_collector_handles_missing_and_malformed_sources_without_fake_zeros(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            app = root / 'app'
            (app / 'config').mkdir(parents=True)
            (app / 'config/config.json').write_text('{bad json', encoding='utf-8')
            snap, _, _ = collector.build_snapshot(app_root=app, music_root=root / 'no-music', collect_live_system=False)
            self.assertIsNone(snap['publication_enabled'])
            self.assertIsNone(snap['counts']['library_total'])
            self.assertIsNone(snap['counts']['ai_pending'])
            self.assertIsNone(snap['counts']['ledger_total'])
            self.assertTrue(len(snap['warnings']) >= 2)

    def test_ops_service_edit_versions_approve_publish_and_rollback(self):
        td, app, music, state, staged_id, _ = self.make_fixture()
        try:
            collector.write_snapshot(out_dir=state, app_root=app, music_root=music, collect_live_system=False)
            svc = ops_daemon.LyricsOpsService(app_root=app, music_root=music, state_dir=state, jellyfin_url='')

            # Get LRC
            detail = svc.handle('get_lrc', {'track_id': staged_id}, 'admin')
            self.assertEqual(detail['review_state'], 'review')
            self.assertEqual(detail['existing_lrc_kind'], 'missing')
            self.assertEqual(len(detail['versions']), 0)

            # Edit LRC creates version snapshot
            edited = svc.handle(
                'edit_lrc',
                {'track_id': staged_id, 'content': '[00:02.10] مرحبا بالعالم المعدل\n[00:06.00] Updated line\n', 'note': 'Timing fix'},
                'admin',
            )
            self.assertEqual(len(edited['versions']), 1)
            vid = edited['versions'][0]['version_id']
            self.assertIn('المعدل', edited['content'])

            # Cannot publish before approval
            with self.assertRaises(ops_daemon.OpsError) as ctx:
                svc.handle('publish', {'track_id': staged_id, 'confirm_sha256': edited['sha256'], 'confirm_ack': True}, 'admin')
            self.assertEqual(ctx.exception.code, 409)

            # Approve in review ledger (does NOT write .lrc to music dir)
            app_res = svc.handle('approve', {'track_id': staged_id, 'note': 'Checked audio'}, 'admin')
            self.assertEqual(app_res['review_state'], 'approved')
            target_lrc = music / 'ArtistA' / 'Staged.lrc'
            self.assertFalse(target_lrc.exists())

            # Publish with mismatched sha fails
            with self.assertRaises(ops_daemon.OpsError) as ctx:
                svc.handle('publish', {'track_id': staged_id, 'confirm_sha256': '0' * 64, 'confirm_ack': True}, 'admin')
            self.assertEqual(ctx.exception.code, 409)

            # Publish with matching sha & explicit ack succeeds and keeps config.json publish=false
            pub_res = svc.handle('publish', {'track_id': staged_id, 'confirm_sha256': edited['sha256'], 'confirm_ack': True}, 'admin')
            self.assertEqual(pub_res['status'], 'written')
            self.assertTrue(target_lrc.is_file())
            self.assertIn('المعدل', target_lrc.read_text(encoding='utf-8'))
            self.assertFalse(json.loads((app / 'config/config.json').read_text())['publish'])

            # Rollback removes newly published file since no prior LRC existed
            rb_res = svc.handle('rollback', {'publication_id': pub_res['publication_id'], 'confirm_ack': True}, 'admin')
            self.assertEqual(rb_res['status'], 'rolled_back')
            self.assertFalse(target_lrc.exists())

            # Restore previous LRC version
            restored = svc.handle('restore_version', {'track_id': staged_id, 'version_id': vid}, 'admin')
            self.assertIn('Second line', restored['content'])
            self.assertEqual(len(restored['versions']), 2)
        finally:
            td.cleanup()

    def test_ops_service_protects_existing_synchronized_lyrics(self):
        td, app, music, state, staged_id, _ = self.make_fixture()
        try:
            # Place a pre-existing synchronized .lrc next to Staged.mp3
            (music / 'ArtistA' / 'Staged.lrc').write_text('[00:01.00] Human curated sync\n', encoding='utf-8')
            collector.write_snapshot(out_dir=state, app_root=app, music_root=music, collect_live_system=False)
            svc = ops_daemon.LyricsOpsService(app_root=app, music_root=music, state_dir=state, jellyfin_url='')
            detail = svc.handle('get_lrc', {'track_id': staged_id}, 'admin')
            self.assertTrue(detail['existing_synchronized_protected'])
            svc.handle('approve', {'track_id': staged_id}, 'admin')
            with self.assertRaises(ops_daemon.OpsError) as ctx:
                svc.handle('publish', {'track_id': staged_id, 'confirm_sha256': detail['sha256'], 'confirm_ack': True}, 'admin')
            self.assertEqual(ctx.exception.code, 409)
            self.assertIn('Human curated sync', (music / 'ArtistA' / 'Staged.lrc').read_text(encoding='utf-8'))
        finally:
            td.cleanup()

    def test_http_server_auth_csrf_range_audio_and_security(self):
        td, app, music, state, staged_id, _ = self.make_fixture()
        try:
            static_dir = app.parent / 'public'
            static_dir.mkdir()
            (static_dir / 'index.html').write_text('<!doctype html><html><body>ok</body></html>', encoding='utf-8')
            snap = collector.write_snapshot(out_dir=state, app_root=app, music_root=music, collect_live_system=False)
            valid_aid = snap['ledger'][0]['artifact_id']

            svc = ops_daemon.LyricsOpsService(app_root=app, music_root=music, state_dir=state, jellyfin_url='')

            def fake_auth(u, p):
                if u == 'admin' and p == 'secret':
                    return {'username': 'admin', 'jellyfin_token': 'tok-1'}, None
                if u == 'guest' and p == 'secret':
                    return None, 'administrator_role_required'
                return None, 'invalid_credentials'

            def local_ops(action, params, operator, token=''):
                try:
                    return {'ok': True, 'data': svc.handle(action, params, operator, token)}
                except ops_daemon.OpsError as exc:
                    return {'ok': False, 'code': exc.code, 'error': exc.message}

            handler = http_server.make_handler(
                static_dir=static_dir.resolve(),
                state_dir=state.resolve(),
                music_root=music.resolve(),
                allowed_nets=[http_server.ipaddress.ip_network('127.0.0.0/8')],
                allowed_hosts=set(),
                auth_fn=fake_auth,
                ops_fn=local_ops,
            )
            server = http_server.ReusableTCPServer(('127.0.0.1', 0), handler)
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            try:
                base = f'http://127.0.0.1:{port}'
                jar = http.cookiejar.CookieJar()
                opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

                # Read-only status & logs & artifacts work without login
                with opener.open(f'{base}/api/status') as r:
                    self.assertEqual(r.status, 200)
                    self.assertEqual(r.headers.get('Cache-Control'), 'no-store')

                with opener.open(f'{base}/api/logs') as r:
                    self.assertEqual(r.status, 200)
                    self.assertIn('entries', json.loads(r.read().decode()))

                with opener.open(f'{base}/api/artifacts/{valid_aid}') as r:
                    self.assertEqual(r.status, 200)
                    self.assertEqual(r.headers.get('X-Content-Type-Options'), 'nosniff')

                # Traversal & bad artifact IDs return 404
                for bad_path in ['/api/artifacts/../../etc/passwd', '/api/artifacts/not-hex', '/api/unknown']:
                    with self.assertRaises(urllib.error.HTTPError) as ctx:
                        opener.open(f'{base}{bad_path}')
                    self.assertEqual(ctx.exception.code, 404)

                # Audio & management actions blocked before login (401)
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    opener.open(f'{base}/api/audio/{staged_id}')
                self.assertEqual(ctx.exception.code, 401)

                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    opener.open(urllib.request.Request(f'{base}/api/review/{staged_id}/approve', method='POST', data=b'{}'))
                self.assertEqual(ctx.exception.code, 401)

                # Non-admin user gets 403
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    opener.open(urllib.request.Request(
                        f'{base}/api/auth/login',
                        method='POST',
                        data=json.dumps({'username': 'guest', 'password': 'secret'}).encode(),
                        headers={'Content-Type': 'application/json'},
                    ))
                self.assertEqual(ctx.exception.code, 403)

                # Admin login succeeds
                with opener.open(urllib.request.Request(
                    f'{base}/api/auth/login',
                    method='POST',
                    data=json.dumps({'username': 'admin', 'password': 'secret'}).encode(),
                    headers={'Content-Type': 'application/json'},
                )) as r:
                    self.assertEqual(r.status, 200)
                    sess = json.loads(r.read().decode())
                    self.assertTrue(sess['authenticated'])
                    csrf = sess['csrf_token']

                # Authenticated audio Range request returns 206 Partial Content
                req = urllib.request.Request(f'{base}/api/audio/{staged_id}', headers={'Range': 'bytes=0-9'})
                with opener.open(req) as r:
                    self.assertEqual(r.status, 206)
                    self.assertEqual(r.read(), b'0123456789')
                    self.assertEqual(r.headers.get('Accept-Ranges'), 'bytes')

                # Missing CSRF token on POST approve gets 403
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    opener.open(urllib.request.Request(
                        f'{base}/api/review/{staged_id}/approve',
                        method='POST',
                        data=b'{}',
                        headers={'Content-Type': 'application/json'},
                    ))
                self.assertEqual(ctx.exception.code, 403)

                # Valid CSRF token approves track
                with opener.open(urllib.request.Request(
                    f'{base}/api/review/{staged_id}/approve',
                    method='POST',
                    data=json.dumps({'note': 'Verified'}).encode(),
                    headers={'Content-Type': 'application/json', 'X-CSRF-Token': csrf},
                )) as r:
                    self.assertEqual(r.status, 200)
                    self.assertEqual(json.loads(r.read().decode())['review_state'], 'approved')

                # POST to /api/status still rejected with 405
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    opener.open(urllib.request.Request(f'{base}/api/status', method='POST', data=b'{}'))
                self.assertEqual(ctx.exception.code, 405)

                self.assertTrue(http_server.client_allowed('192.168.1.55'))
                self.assertFalse(http_server.client_allowed('8.8.8.8'))
                self.assertTrue(http_server.host_header_allowed('192.168.1.200:8791', {'192.168.1.200:8791'}))
                self.assertFalse(http_server.host_header_allowed('evil.example', {'192.168.1.200:8791'}))
            finally:
                server.shutdown()
                server.server_close()
        finally:
            td.cleanup()


if __name__ == '__main__':
    unittest.main()
