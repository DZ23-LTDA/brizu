import contextlib
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import barber_jobs_http_gate as module


class GateSafetyTests(unittest.TestCase):
    def gate(self):
        return module.Gate('sha256:' + '1' * 64, '2' * 40)

    def test_requires_exact_image_and_revision_before_docker(self):
        for image, revision in [('latest', '2' * 40), ('sha256:' + '1' * 64, 'main')]:
            with self.assertRaises(ValueError): module.Gate(image, revision)

    def test_historical_sources_are_exact_bounded_sections(self):
        sql, sources = module.fixture_sql()
        self.assertEqual(len(sources), 4)
        self.assertIn('for update skip locked', sql)
        self.assertIn('CREATE TABLE IF NOT EXISTS public.idempotency_keys', sql)
        self.assertIn('CREATE TABLE IF NOT EXISTS public.outbox_events', sql)
        self.assertNotIn('CREATE TABLE IF NOT EXISTS public.google_connect_invites', sql)
        self.assertNotIn('CREATE TABLE IF NOT EXISTS public.idempotency_records', sql)

    def test_http_external_route_rejected_before_docker(self):
        gate = self.gate()
        with patch.object(gate, 'docker') as docker:
            with self.assertRaises(ValueError): gate.http('https://external.invalid')
            docker.assert_not_called()

    def test_cleanup_rejects_foreign_ownership_and_never_removes_it(self):
        gate = self.gate()
        gate.attempted = ['pg']
        calls = []
        def docker(*args, **kwargs):
            calls.append(args)
            return SimpleNamespace(returncode=0, stdout=json.dumps([{'Config': {'Labels': {module.LABEL: 'foreign'}}}]))
        with patch.object(gate, 'docker', docker):
            self.assertFalse(gate.cleanup())
        self.assertFalse(any(args[0] == 'rm' for args in calls))
        self.assertEqual(gate.report['cleanup_failures'], ['pg'])

    def test_success_is_not_emitted_until_cleanup_confirms_absence(self):
        gate = self.gate()
        with patch.object(gate, 'setup'), patch.object(gate, 'run_checks'), patch.object(gate, 'cleanup', return_value=False):
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertFalse(gate.execute())
        self.assertEqual(gate.report['status'], 'FAIL')

    def test_partial_failure_preserves_receipt_without_error_payload(self):
        gate = self.gate()
        gate.report['checks'].append({'name': 'first', 'passed': True})
        with patch.object(gate, 'setup', side_effect=RuntimeError('private-provider-body')), patch.object(gate, 'cleanup', return_value=True):
            output = io.StringIO()
            with contextlib.redirect_stdout(output): self.assertFalse(gate.execute())
        self.assertNotIn('private-provider-body', output.getvalue())
        self.assertEqual(gate.report['checks'], [{'name': 'first', 'passed': True}])

    def test_env_cleanup_requires_created_directory(self):
        gate = self.gate()
        root = module.SOURCE / '.tmp'
        root.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as folder:
            gate.directory = Path(folder)
            env = gate.directory / 'runtime.env'
            env.write_text('synthetic', encoding='utf-8')
            gate.cleanup()
            self.assertTrue(env.exists())


if __name__ == '__main__': unittest.main()
