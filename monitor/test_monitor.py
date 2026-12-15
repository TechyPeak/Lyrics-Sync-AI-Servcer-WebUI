import json
import pathlib
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

from monitor import collector, http_server


class MonitorTests(unittest.TestCase):
    def make_fixture(self):
        td = tempfile.TemporaryDirectory()
        root = pathlib.Path(td.name)
        app = root / 'app'
        music = root / 'music'
        for d in ['config', 'ledger', 'reports', 'staging/phase11-ai', 'work']:
            (app / d).mkdir(parents=True, exist_ok=True)
        (music / 'ArtistA').mkdir(parents=True, exist_ok=True)

        (music / 'ArtistA' / 'Synced.mp3').write_bytes(b'audio')
        (music / 'ArtistA' / 'Synced.lrc').write_text('[00:01.00] Hello\n', encoding='utf-8')
        (music / 'ArtistA' / 'Plain.mp3').write_bytes(b'audio')
        (music / 'ArtistA' / 'Plain.lrc').write_text('Plain lyrics only\n', encoding='utf-8')
        (music / 'ArtistA' / 'Missing.mp3').write_bytes(b'audio')
        (music / 'ArtistA' / 'Staged.mp3').write_bytes(b'audio')

        staged_id = collector.stable_id(music / 'ArtistA' / 'Staged.mp3')
        (app / 'config/config.json').write_text(json.dumps({
            'publish': False,
            'schedule': {'timezone': 'America/Edmonton', 'start_local': '03:00', 'end_local': '07:00', 'sequential': True, 'max_heavy_jobs': 1},
            'exclude': {'item_ids': [], 'paths': [], 'folders': [], 'patterns': []},
            'quality': {'review_signals': {'flag_only': True, 'manual_checks': ['missing_verses']}},
        }), encoding='utf-8')
        (app / 'ledger/phase13-ai-staging.json').write_text(json.dumps({
            staged_id: {'state': 'staged_review_required', 'title': 'Staged', 'updated_utc': '2026-12-15T21:06:45+00:00'}
        }), encoding='utf-8')
        (app / 'staging/phase11-ai' / f'{staged_id}.lrc').write_text('[00:02.00] Test\n', encoding='utf-8')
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
            'line_count': 12,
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
        # Stale heartbeat while systemd service is inactive must NOT look running
        (app / 'work/phase11-heartbeat.json').write_text(json.dumps({
            'stage': 'worker_running',
            'track_id': staged_id,
            'last_heartbeat_utc': '2026-12-15T10:00:00+00:00',
        }), encoding='utf-8')
        return td, app, music, staged_id

    def test_collector_separates_coverage_pending_ledger_and_history(self):
        td, app, music, staged_id = self.make_fixture()
        try:
            snap, artifacts = collector.build_snapshot(app_root=app, music_root=music, collect_live_system=False)
            self.assertEqual(snap['service']['state'], 'idle')
            self.assertIsNone(snap['service']['current_track'])
            self.assertEqual(snap['counts']['library_total'], 4)
            self.assertEqual(snap['counts']['existing_synchronized'], 1)
            self.assertEqual(snap['counts']['existing_plain'], 1)
            self.assertEqual(snap['counts']['missing_lyrics'], 2)
            # Plain + Missing are eligible; Synced has timestamps; Staged is terminal in ledger
            self.assertEqual(snap['counts']['ai_pending'], 2)
            self.assertEqual(snap['counts']['ledger_total'], 1)
            self.assertEqual(snap['counts']['completed'], 1)
            self.assertEqual(snap['counts']['historical_results'], 1)
            self.assertEqual(snap['counts']['flagged_results'], 1)
            self.assertEqual(snap['ledger'][0]['id'], staged_id)
            self.assertEqual(snap['ledger'][0]['duration_seconds'], 40.0)
            self.assertTrue(snap['ledger'][0]['artifact_available'])
            self.assertEqual(len(artifacts), 2)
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
            snap, _ = collector.build_snapshot(app_root=app, music_root=root / 'no-music', collect_live_system=False)
            self.assertIsNone(snap['publication_enabled'])
            self.assertIsNone(snap['counts']['library_total'])
            self.assertIsNone(snap['counts']['ai_pending'])
            self.assertIsNone(snap['counts']['ledger_total'])
            self.assertTrue(len(snap['warnings']) >= 2)

    def test_http_server_security_and_artifact_guards(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            static_dir = root / 'public'
            state_dir = root / 'state'
            (static_dir).mkdir()
            (state_dir / 'artifacts').mkdir(parents=True)
            (static_dir / 'index.html').write_text('<!doctype html><html><body>ok</body></html>', encoding='utf-8')
            (state_dir / 'status.json').write_text(json.dumps({'ok': True}), encoding='utf-8')
            valid_id = 'a' * 24
            (state_dir / 'artifacts' / f'{valid_id}.lrc').write_text('[00:01.00] line\n', encoding='utf-8')

            handler = http_server.make_handler(
                static_dir=static_dir.resolve(),
                state_dir=state_dir.resolve(),
                allowed_nets=[http_server.ipaddress.ip_network('127.0.0.0/8')],
                allowed_hosts=set(),  # tested directly below via helper
            )
            server = http_server.ReusableTCPServer(('127.0.0.1', 0), handler)
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            try:
                base = f'http://127.0.0.1:{port}'
                with urllib.request.urlopen(f'{base}/api/status') as r:
                    self.assertEqual(r.status, 200)
                    self.assertEqual(r.headers.get('Cache-Control'), 'no-store')
                    self.assertEqual(json.loads(r.read().decode()), {'ok': True})

                with urllib.request.urlopen(f'{base}/api/artifacts/{valid_id}') as r:
                    self.assertEqual(r.status, 200)
                    self.assertIn('text/plain', r.headers.get('Content-Type', ''))
                    self.assertEqual(r.headers.get('X-Content-Type-Options'), 'nosniff')

                for bad_path in ['/api/artifacts/../../etc/passwd', '/api/artifacts/not-hex', '/api/unknown']:
                    with self.assertRaises(urllib.error.HTTPError) as ctx:
                        urllib.request.urlopen(f'{base}{bad_path}')
                    self.assertEqual(ctx.exception.code, 404)

                req = urllib.request.Request(f'{base}/api/status', method='POST', data=b'{}')
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req)
                self.assertEqual(ctx.exception.code, 405)

                self.assertTrue(http_server.client_allowed('192.168.1.55'))
                self.assertFalse(http_server.client_allowed('8.8.8.8'))
                self.assertTrue(http_server.host_header_allowed('192.168.1.200:8791', {'192.168.1.200:8791'}))
                self.assertFalse(http_server.host_header_allowed('evil.example', {'192.168.1.200:8791'}))
            finally:
                server.shutdown()
                server.server_close()


if __name__ == '__main__':
    unittest.main()
