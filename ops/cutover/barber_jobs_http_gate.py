"""Run an existing Barber ARM64 artifact against disposable PG17/PostgREST/HTTP fixtures.

Linux Docker only. No Cloud credential, published port, scheduler, or external provider.
Run from an isolated checkout of this project; resources have unique ownership labels.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import time
import uuid

PG = 'sha256:d74eeac9a635390a49bc21bd49fccd973de707e2a53a76ac49b552b8712ec46f'
REST = 'sha256:54000f24847d01a2c2302e0041cf0618b875c57fb48507d743cfa9aaa50bf43c'
LABEL = 'dz23.barber-jobs-http'
SOURCE = Path(__file__).resolve().parents[2]
SHOP_A = '10000000-0000-4000-8000-000000000001'
SHOP_B = '10000000-0000-4000-8000-000000000002'
CLIENT_A = '20000000-0000-4000-8000-000000000001'
CLIENT_B = '20000000-0000-4000-8000-000000000002'
REVIEW = '/api/public/hooks/review-requests'
REMIND = '/api/public/hooks/barber-reminders'
OUTBOX = '/api/cron/outbox-process'
CLEANUP = '/api/public/hooks/platform-cleanup'


def require(condition, code):
    if not condition:
        raise ValueError(code)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_source(path):
    return (SOURCE / path).read_text(encoding='utf-8-sig').replace('\r', '')


def fixture_sql():
    definitions = [
        ('supabase/migrations/20260817120000_quest216-backend-contracts.sql',
         r'CREATE TABLE IF NOT EXISTS public\.idempotency_keys \([\s\S]*?\n\);'),
        ('supabase/migrations/20260730231225_aff12c38-2d62-42bb-917f-7b9039f96b41.sql',
         r'CREATE TABLE IF NOT EXISTS public\.rate_limit_buckets[\s\S]*?GRANT EXECUTE ON FUNCTION public\.rate_limit_check\(TEXT, INTEGER, INTEGER\) TO service_role;'),
        ('supabase/migrations/20260819100000_quest228-realtime-orchestration-foundation.sql',
         r'DO \$\$ BEGIN[\s\S]*?(?=-- ============================================================\n-- 5\. idempotency_records)'),
        ('supabase/migrations/20260825220000_quest257-outbox-atomic-claim.sql', r'[\s\S]+'),
    ]
    sql = read_source('ops/cutover/barber_jobs_http_fixture.sql') + '\n'
    sources = []
    for path, pattern in definitions:
        text = read_source(path)
        match = re.search(pattern, text)
        require(match is not None, 'QA_HISTORICAL_DDL_NOT_FOUND')
        body = match.group(0)
        sources.append({'path': path, 'source_lf_sha256': digest(text.encode()), 'excerpt_lf_sha256': digest(body.encode())})
        sql += body + '\n'
    sql += '''
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
CREATE TRIGGER qa_appointment_write BEFORE UPDATE ON public.appointments FOR EACH ROW EXECUTE FUNCTION public.qa_fail_write();
CREATE TRIGGER qa_claim_write BEFORE UPDATE ON public.idempotency_keys FOR EACH ROW EXECUTE FUNCTION public.qa_fail_write();
CREATE TRIGGER qa_outbox_write BEFORE UPDATE ON public.outbox_events FOR EACH ROW EXECUTE FUNCTION public.qa_fail_write();
'''
    sql += f"""
INSERT INTO public.shops VALUES
('{SHOP_A}', 'Synthetic A', 'qa-a', 'qa-a', 'connected', 'evolution'),
('{SHOP_B}', 'Synthetic B', 'qa-b', 'qa-b', 'connected', 'evolution');
INSERT INTO public.clients(id,shop_id,name,phone) VALUES
('{CLIENT_A}', '{SHOP_A}', 'Synthetic A', '00000000001'),
('{CLIENT_B}', '{SHOP_B}', 'Synthetic B', '00000000002');
"""
    return sql, sources


def private_file(path, text):
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, 'w', encoding='utf-8', newline='\n') as stream:
        stream.write(text)


class Gate:
    def __init__(self, image, revision, root=SOURCE):
        require(re.fullmatch('sha256:[a-f0-9]{64}', image) is not None, 'QA_IMAGE_REQUIRED')
        require(re.fullmatch('[a-f0-9]{40}', revision) is not None, 'QA_REVISION_REQUIRED')
        self.image, self.revision, self.root = image, revision, root
        self.token = str(uuid.uuid4())
        self.prefix = 'barber-jobs-http-' + self.token[:8]
        self.network = self.prefix + '-network'
        self.names = {part: self.prefix + '-' + part for part in ['pg', 'rest', 'fixture', 'app']}
        self.attempted = []
        self.network_attempted = False
        self.directory_created = False
        self.directory = root / '.tmp' / self.prefix
        self.report = {'status': 'FAIL', 'contract': 'barber_artifact_http_pg17', 'checks': [],
                       'image': image, 'revision': revision, 'postgres_image': PG, 'postgrest_image': REST,
                       'cloud_connections': 0, 'external_provider_calls': 0, 'cron_activations': 0,
                       'checked_at': datetime.now(timezone.utc).isoformat(), 'cleanup': False}

    def docker(self, *args, input=None, timeout=60, allowed_failure=False):
        result = subprocess.run(['sudo', '-n', 'docker', *args], input=input, text=True,
                                encoding='utf-8', capture_output=True, timeout=timeout, check=False)
        if not allowed_failure:
            require(result.returncode == 0, 'QA_DOCKER_COMMAND_FAILED')
        return result

    def check(self, name, condition, **metadata):
        self.report['checks'].append({'name': name, 'passed': bool(condition), **metadata})
        require(condition, 'QA_ASSERTION_FAILED')

    def sql(self, sql):
        return self.docker('exec', '-i', self.names['pg'], 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1',
                           '-h', '127.0.0.1', '-U', 'postgres', '-d', 'qa_jobs', input=sql).stdout.strip()

    def count(self, query):
        return int(self.sql(query))

    def start(self, part, image, memory, cpu, extra):
        self.attempted.append(part)
        self.docker('run', '-d', '--pull', 'never', '--name', self.names[part], '--label', LABEL + '=' + self.token,
                    '--network', self.network, '--network-alias', part, '--log-driver', 'none',
                    '--memory', memory, '--memory-swap', memory, '--cpus', cpu, '--pids-limit', '96',
                    '--security-opt', 'no-new-privileges', *extra, image, *(['node', '/fixture.mjs'] if part == 'fixture' else []))

    def http(self, path, auth='correct', method='POST', control=None, body=None):
        require(path in [REVIEW, REMIND, OUTBOX, CLEANUP, '/api/public/live', '/__control'], 'QA_HTTP_PATH_GUARD')
        options = {'path': path, 'auth': auth, 'method': method, 'control': control, 'body': body}
        script = '''
const options = OPTIONS;
const control = options.path === '/__control';
const headers = {'content-type':'application/json'};
if (control) headers['x-qa-control'] = process.env.QA_CONTROL_TOKEN;
else if (options.auth !== 'missing') {
  const secret = options.auth === 'wrong' ? 'incorrect' : process.env.CRON_SECRET;
  if (options.path === '/api/cron/outbox-process' || options.path.endsWith('/platform-cleanup')) {
    headers[options.auth === 'alternate' ? 'x-cron-secret' : 'authorization'] = options.auth === 'alternate' ? secret : 'Bearer ' + secret;
  } else {
    headers[options.auth === 'alternate' ? 'authorization' : 'x-cron-secret'] = options.auth === 'alternate' ? 'Bearer ' + secret : secret;
  }
}
const response = await fetch((control ? 'http://127.0.0.1:8080' : 'http://app:3000') + options.path, {
  method:options.method, headers, redirect:'error', signal:AbortSignal.timeout(45000),
  ...(options.method === 'POST' ? {body:JSON.stringify(control ? options.control : (options.body ?? {}))} : {})
});
const text = await response.text();
let value = null;
try { value = JSON.parse(text); } catch { /* method errors may be plain text */ }
process.stdout.write(JSON.stringify({status:response.status, value}));
'''.replace('OPTIONS', json.dumps(options))
        result = self.docker('exec', '-i', self.names['fixture'], 'node', '--input-type=module', '-', input=script)
        return json.loads(result.stdout)

    def control(self, mode=None, reset=False):
        return self.http('/__control', method='POST' if mode else 'GET', control={'mode': mode, 'reset': reset})['value']

    def deliveries(self):
        return self.control()['deliveries']

    def fixture_appointment(self, number, shop=SHOP_A, client=CLIENT_A, hours=-3, status='completed'):
        require(type(number) is int and 1 <= number <= 100, 'QA_FIXTURE_ID_GUARD')
        require(shop in [SHOP_A, SHOP_B] and client in [CLIENT_A, CLIENT_B], 'QA_FIXTURE_SCOPE_GUARD')
        require(type(hours) is int and -48 <= hours <= 48 and status in ['completed', 'pending'], 'QA_FIXTURE_TIME_GUARD')
        record_id = f'30000000-0000-4000-8000-{number:012d}'
        self.sql(f"INSERT INTO appointments(id,shop_id,client_id,starts_at,status) VALUES ('{record_id}','{shop}','{client}',now()+interval '{hours} hours','{status}');")
        return record_id

    def fixture_event(self, number, shop=SHOP_A, client=CLIENT_A, payload_shop=None):
        require(type(number) is int and 1 <= number <= 100, 'QA_FIXTURE_ID_GUARD')
        require(shop in [SHOP_A, SHOP_B] and client in [CLIENT_A, CLIENT_B] and payload_shop in [None, SHOP_A, SHOP_B], 'QA_FIXTURE_SCOPE_GUARD')
        record_id = f'40000000-0000-4000-8000-{number:012d}'
        payload = json.dumps({'shop_id': payload_shop or shop, 'client_id': client, 'appointment_id': record_id})
        self.sql(f"INSERT INTO domain_events(id,tenant_id,aggregate_type,aggregate_id,event_type) VALUES ('{record_id}','{shop}','appointment','{record_id}','APPOINTMENT_CANCELLED'); INSERT INTO outbox_events(id,tenant_id,event_id,event_type,aggregate_id,channel,payload) VALUES ('{record_id}','{shop}','{record_id}','APPOINTMENT_CANCELLED','{record_id}','whatsapp','{payload}'::jsonb);")
        return record_id

    def reset_case(self):
        self.sql('TRUNCATE qa_faults, appointments, idempotency_keys, rate_limit_buckets, domain_events CASCADE;')
        self.control('ok', True)

    def run_checks(self):
        for path in [REVIEW, REMIND, OUTBOX, CLEANUP]:
            for auth in ['missing', 'wrong', 'alternate']:
                response = self.http(path, auth=auth)
                self.check('auth_' + path.rsplit('/', 1)[1] + '_' + auth, response['status'] == 401, http_status=response['status'])
        self.check('unauthorized_has_no_delivery_or_claim', not self.deliveries() and self.count('SELECT count(*) FROM idempotency_keys') == 0)
        self.check('review_get_method', self.http(REVIEW, method='GET')['status'] == 405)

        self.reset_case()
        a = self.fixture_appointment(1)
        b = self.fixture_appointment(2, SHOP_B, CLIENT_B)
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda _: self.http(REVIEW), range(2)))
        self.check('review_concurrent_http', all(row['status'] in [200, 503] for row in responses), statuses=[row['status'] for row in responses])
        self.check('review_unique_dispatch_per_shop', sorted(row['instance'] for row in self.deliveries()) == ['qa-a', 'qa-b'])
        self.check('review_persisted_ack_and_scope', self.count(f"SELECT count(*) FROM appointments a JOIN idempotency_keys i ON i.key='barber-appointment-delivery:v1:'||a.shop_id::text||':'||a.id::text||':review' WHERE a.id IN ('{a}','{b}') AND a.review_request_sent_at IS NOT NULL AND i.response_status=200 AND i.response_body->>'state'='sent' AND i.expires_at='infinity'") == 2)
        self.sql(f"UPDATE appointments SET review_request_sent_at=NULL WHERE id='{a}'")
        response = self.http(REVIEW, body={'shop_id': SHOP_B, 'appointment_id': b})
        self.check('review_replay_ignores_request_scope', response['status'] == 200 and response['value']['replayed'] == 1 and len(self.deliveries()) == 2)

        self.reset_case()
        self.fixture_appointment(3, hours=24, status='pending')
        self.fixture_appointment(4, SHOP_B, CLIENT_B, hours=2, status='pending')
        response = self.http(REMIND)
        self.check('reminders_http_and_markers', response['status'] == 200 and self.count('SELECT count(*) FROM appointments WHERE confirmation_sent_at IS NOT NULL') == 2 and self.count('SELECT count(*) FROM appointments WHERE reminder_24h_sent_at IS NOT NULL OR reminder_2h_sent_at IS NOT NULL') == 2)
        self.check('reminders_distinct_kinds', self.count("SELECT count(*) FROM idempotency_keys WHERE response_status=200 AND response_body->>'state'='sent'") == 4 and len(self.deliveries()) == 4)
        response = self.http(REMIND)
        self.check('reminders_replay_no_dispatch', response['status'] == 200 and len(self.deliveries()) == 4)

        for mode in ['missing_receipt', 'failure', 'disconnect']:
            self.reset_case()
            self.fixture_appointment(5)
            self.control(mode)
            response = self.http(REVIEW)
            self.check('review_uncertain_' + mode, response['status'] == 503 and len(self.deliveries()) == 1 and self.count("SELECT count(*) FROM idempotency_keys WHERE response_status=409 AND response_body->>'state'='delivery_uncertain'") == 1 and self.count('SELECT count(*) FROM appointments WHERE review_request_sent_at IS NOT NULL') == 0)
            self.control('ok')
            response = self.http(REVIEW)
            self.check('review_uncertain_not_retried_' + mode, response['status'] == 503 and len(self.deliveries()) == 1)

        for fault in ['appointment_update', 'claim_final']:
            self.reset_case()
            self.fixture_appointment(6)
            self.sql(f"INSERT INTO qa_faults VALUES ('{fault}')")
            response = self.http(REVIEW)
            self.check('review_ack_failure_' + fault, response['status'] == 503 and len(self.deliveries()) == 1 and self.count("SELECT count(*) FROM idempotency_keys WHERE response_status=202 AND response_body->>'state'='provider_acknowledged'") == 1)
            self.sql('TRUNCATE qa_faults')
            self.http(REVIEW)
            self.check('review_ack_failure_no_redispatch_' + fault, len(self.deliveries()) == 1)

        self.reset_case()
        self.fixture_appointment(7)
        self.sql('REVOKE SELECT ON appointments FROM service_role')
        response = self.http(REVIEW)
        self.sql('GRANT SELECT ON appointments TO service_role')
        self.check('review_query_failure_no_dispatch', response['status'] == 503 and not self.deliveries())

        self.reset_case()
        self.fixture_event(1)
        self.fixture_event(2, SHOP_B, CLIENT_B)
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda _: self.http(OUTBOX), range(2)))
        self.check('outbox_concurrent_http_and_ack', all(row['status'] == 200 for row in responses) and len(self.deliveries()) == 2 and self.count("SELECT count(*) FROM outbox_events WHERE status='DELIVERED'") == 2)
        self.check('outbox_shop_routing', sorted(row['instance'] for row in self.deliveries()) == ['qa-a','qa-b'])
        self.http(OUTBOX)
        self.check('outbox_replay_no_dispatch', len(self.deliveries()) == 2)

        self.reset_case()
        self.fixture_event(3, payload_shop=SHOP_B)
        response = self.http(OUTBOX)
        self.check('outbox_payload_scope_mismatch_no_dispatch', response['status'] == 200 and not self.deliveries() and self.count("SELECT count(*) FROM outbox_events WHERE status='PENDING' AND attempt_count=1 AND last_error='outbox_shop_scope_mismatch'") == 1)

        self.reset_case()
        self.fixture_event(4)
        self.sql("INSERT INTO qa_faults VALUES ('outbox_delivered')")
        response = self.http(OUTBOX)
        self.check('outbox_ack_failure_visible', response['status'] == 500 and len(self.deliveries()) == 1 and self.count("SELECT count(*) FROM outbox_events WHERE status='PROCESSING' AND processed_at IS NULL") == 1)
        self.sql('TRUNCATE qa_faults')
        self.http(OUTBOX)
        self.check('outbox_ack_failure_not_retried', len(self.deliveries()) == 1)

        self.reset_case()
        self.fixture_event(5)
        self.control('missing_receipt')
        response = self.http(OUTBOX)
        self.check('outbox_uncertain_receipt_not_delivered', response['status'] == 500 and len(self.deliveries()) == 1 and self.count("SELECT count(*) FROM outbox_events WHERE status='PROCESSING'") == 1)
        self.control('ok')
        self.http(OUTBOX)
        self.check('outbox_uncertain_not_retried', len(self.deliveries()) == 1)

        self.reset_case()
        self.sql("INSERT INTO idempotency_keys(key,scope,created_at,expires_at,response_status) VALUES ('expired-done','fixture',now()-interval '40 days',now()-interval '1 day',200), ('expired-pending','fixture',now()-interval '40 days',now()-interval '1 day',NULL), ('never-expire','fixture',now()-interval '40 days','infinity',409)")
        response = self.http(CLEANUP)
        self.check('cleanup_http_retains_pending_and_uncertain', response['status'] == 200 and self.sql("SELECT string_agg(key,',' ORDER BY key) FROM idempotency_keys") == 'expired-pending,never-expire')
        self.check('fixture_blocked_unexpected_routes', self.control()['blocked'] == 0)

    def setup(self):
        require(os.name == 'posix', 'QA_LINUX_REQUIRED')
        os.umask(0o077)
        require((self.root / 'package.json').is_file(), 'QA_PROJECT_REQUIRED')
        require(self.directory.resolve().is_relative_to(self.root.resolve()), 'QA_DIRECTORY_SCOPE_GUARD')
        self.directory.parent.mkdir(exist_ok=True)
        self.directory.mkdir(mode=0o700)
        self.directory_created = True
        for image in [self.image, PG, REST]:
            info = json.loads(self.docker('image', 'inspect', image).stdout)[0]
            require(info['Id'] == image and info['Architecture'] == 'arm64', 'QA_IMAGE_PIN_GUARD')
            if image == self.image:
                require(info['Config'].get('Labels', {}).get('org.opencontainers.image.revision') == self.revision, 'QA_REVISION_GUARD')
        secret = secrets.token_urlsafe(36)
        environment = {
            'CRON_SECRET': secret, 'PLATFORM_CLEANUP_SECRET': secret,
            'SUPABASE_URL': 'http://fixture:8080', 'SUPABASE_SERVICE_ROLE_KEY': 'sb_secret_' + secrets.token_urlsafe(36),
            'EVOLUTION_API_URL': 'http://fixture:8080', 'EVOLUTION_API_KEY': secrets.token_urlsafe(36),
            'QA_CONTROL_TOKEN': secrets.token_urlsafe(36), 'PUBLIC_APP_HOST': 'fixture.invalid',
        }
        private_file(self.directory / 'runtime.env', ''.join(key + '=' + value + '\n' for key, value in environment.items()))
        self.network_attempted = True
        self.docker('network', 'create', '--internal', '--label', LABEL + '=' + self.token, self.network)
        network = json.loads(self.docker('network', 'inspect', self.network).stdout)[0]
        self.check('network_internal', network['Internal'] is True)
        self.start('pg', PG, '384m', '0.35', ['--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=256m',
                  '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=qa_jobs'])
        for _ in range(40):
            if self.docker('exec', self.names['pg'], 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', allowed_failure=True).returncode == 0:
                break
            time.sleep(0.5)
        else:
            raise ValueError('QA_DATABASE_NOT_READY')
        sql, sources = fixture_sql()
        self.report['historical_sources'] = sources
        self.report['fixture_sql_sha256'] = digest(sql.encode())
        self.report['helper_sources'] = [{'path': name, 'sha256': digest((self.root / name).read_bytes())}
                                         for name in ['ops/cutover/barber_jobs_http_gate.py',
                                                      'ops/cutover/barber_jobs_http_fixture.mjs',
                                                      'ops/cutover/barber_jobs_http_fixture.sql']]
        self.sql(sql)
        self.start('rest', REST, '128m', '0.15', ['--read-only', '--cap-drop', 'ALL',
                   '-e', 'PGRST_DB_URI=postgresql://postgres@pg:5432/qa_jobs', '-e', 'PGRST_DB_SCHEMAS=public',
                   '-e', 'PGRST_DB_ANON_ROLE=service_role', '-e', 'PGRST_LOG_LEVEL=crit'])
        self.start('fixture', self.image, '96m', '0.15', ['--read-only', '--cap-drop', 'ALL',
                   '--env-file', str(self.directory / 'runtime.env'), '--mount',
                   'type=bind,src=' + str(self.root / 'ops/cutover/barber_jobs_http_fixture.mjs') + ',dst=/fixture.mjs,readonly'])
        self.start('app', self.image, '512m', '0.35', ['--read-only', '--cap-drop', 'ALL',
                   '--tmpfs', '/tmp:rw,noexec,nosuid,size=32m', '--env-file', str(self.directory / 'runtime.env')])
        for _ in range(30):
            try:
                if self.http('/api/public/live', method='GET')['status'] == 200:
                    break
            except (ValueError, subprocess.SubprocessError):
                pass
            time.sleep(0.5)
        else:
            raise ValueError('QA_ARTIFACT_NOT_READY')
        for part in self.names:
            info = json.loads(self.docker('inspect', self.names[part]).stdout)[0]
            self.check('isolated_' + part, set(info['NetworkSettings']['Networks']) == {self.network}
                       and not info['HostConfig']['PortBindings'] and info['HostConfig']['LogConfig']['Type'] == 'none')

    def cleanup(self):
        failures = []
        for part in reversed(self.attempted):
            name = self.names[part]
            try:
                result = self.docker('inspect', name, allowed_failure=True)
                if result.returncode == 0:
                    info = json.loads(result.stdout)[0]
                    require(info['Config'].get('Labels', {}).get(LABEL) == self.token, 'QA_CLEANUP_OWNERSHIP')
                    self.docker('rm', '-f', '-v', name)
                require(not self.docker('ps', '-a', '--filter', 'name=^/' + name + '$', '--format', '{{.ID}}').stdout.strip(), 'QA_CONTAINER_REMAINS')
            except Exception:
                failures.append(part)
        if self.network_attempted:
            try:
                result = self.docker('network', 'inspect', self.network, allowed_failure=True)
                if result.returncode == 0:
                    info = json.loads(result.stdout)[0]
                    require(info.get('Labels', {}).get(LABEL) == self.token, 'QA_NETWORK_OWNERSHIP')
                    self.docker('network', 'rm', self.network)
                require(not self.docker('network', 'ls', '--filter', 'name=^' + self.network + '$', '--format', '{{.ID}}').stdout.strip(), 'QA_NETWORK_REMAINS')
            except Exception:
                failures.append('network')
        env = self.directory / 'runtime.env'
        try:
            if self.directory_created and env.exists():
                require(not env.is_symlink() and env.parent.resolve() == self.directory.resolve()
                        and env.resolve().is_relative_to(self.root.resolve()), 'QA_ENV_CLEANUP_SCOPE')
                env.unlink()
        except Exception:
            failures.append('synthetic-env')
        self.report['cleanup_failures'] = failures
        self.report['cleanup'] = not failures
        return not failures

    def execute(self):
        passed = False
        try:
            self.setup()
            self.run_checks()
            passed = True
        except Exception as error:
            self.report['failure'] = str(error) if isinstance(error, ValueError) and re.fullmatch('QA_[A-Z_]+', str(error)) else 'QA_GATE_FAILED'
            self.report['failure_type'] = type(error).__name__
        finally:
            try:
                cleaned = self.cleanup()
            except Exception:
                cleaned = False
                self.report['cleanup_failures'] = ['cleanup_exception']
            if passed and cleaned:
                self.report['status'] = 'PASS'
            if self.directory_created:
                try:
                    private_file(self.directory / 'receipt.json', json.dumps(self.report, indent=2) + '\n')
                except Exception:
                    self.report['status'] = 'FAIL'
                    self.report['failure'] = 'QA_RECEIPT_WRITE_FAILED'
            print(json.dumps({**self.report, 'receipt': str(self.directory / 'receipt.json')}))
        return self.report['status'] == 'PASS'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', required=True)
    parser.add_argument('--revision', required=True)
    args = parser.parse_args()
    try:
        success = Gate(args.image, args.revision).execute()
    except Exception:
        print(json.dumps({'status': 'FAIL', 'failure': 'QA_INITIAL_GUARD_FAILED'}))
        success = False
    raise SystemExit(0 if success else 1)
