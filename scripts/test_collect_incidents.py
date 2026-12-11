import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

import collect_incidents as feed


NOW = feed.epoch('2026-12-11T22:00:00Z')
EXAMPLE = {'id': 42, 'country': 'Germany', 'country_code': 'DE', 'type': 'fire',
           'title': 'Temporary plant closure in Nürnberg', 'source': 'press',
           'permalink': feed.TRACKER + '/incident/example-42', 'url': 'https://example.org/fire',
           'occurred_at': '2026-12-11 20:00:00', 'description': 'Do not republish this field'}
EMPTY = {'count': 0, 'incidents': []}
ONE = {'count': 1, 'incidents': [EXAMPLE]}


class Fixture:
    """Run the actual scheduler and retries without network access or real delays."""
    def __init__(self, *results):
        self.pending = list(results)
        self.calls = []
        self.now = NOW

    def read(self, *key):
        self.calls.append((self.now, key))
        value = self.pending.pop(0)
        if isinstance(value, Exception):
            raise value
        return value

    def sleep(self, seconds):
        self.now += seconds

    def run(self, previous=None, countries=('DE',), types=(), **limits):
        return feed.collect(previous or {}, countries, types, reader=self.read,
                            clock=lambda: self.now, sleep=self.sleep, **limits)


class IncidentCollectorTests(unittest.TestCase):
    def test_scope_and_first_batch(self):
        config = json.loads(feed.SCOPE.read_text(encoding='utf-8'))
        self.assertEqual(len(set(config['countries'])), 249)
        self.assertEqual(len(set(config['types'])), 23)
        self.assertTrue({'DE', 'CZ', 'JP', 'KR', 'MX', 'US', 'CN', 'TW', 'HK', 'PR'} <= set(config['countries']))
        self.assertTrue({'cyber-attack', 'industrial-accident', 'power-outage', 'fire'} <= set(config['types']))
        client = Fixture(*[EMPTY] * 5)
        result = client.run(**config, max_queries=5)
        self.assertEqual(len(result['queries']), 272)
        self.assertEqual([key for _, key in client.calls],
                         [('DE', ''), ('', 'fire'), ('CZ', ''), ('', 'flood'), ('US', '')])
        self.assertEqual([t - NOW for t, _ in client.calls], [0, 21, 42, 63, 84])
        self.assertEqual(result['queries'][5]['status'], 'pending')
        self.assertIsNone(result['queries'][5]['checkedAt'])

    def test_endpoint_and_metadata_only(self):
        with patch.object(feed, 'urlopen') as opener:
            opener.return_value.__enter__.return_value.read.return_value = json.dumps(ONE).encode()
            reply = feed.fetch('DE', 'fire')
            request = opener.call_args.args[0]
            self.assertEqual(request.full_url, feed.TRACKER + '/api/incidents.php?format=list&days=1&limit=2000&country=DE&type=fire')
            self.assertIn('Supplier Atlas', request.get_header('User-agent'))
            self.assertIsNone(request.data)
            self.assertEqual(opener.call_args.kwargs['timeout'], feed.TIMEOUT)
        result = Fixture(reply).run()
        self.assertNotIn('description', result['incidents'][0])
        self.assertEqual(result['incidents'][0]['title'], EXAMPLE['title'])
        self.assertEqual(result['incidents'][0]['country_code'], 'DE')
        self.assertEqual(result['queries'][0]['checkedAt'], feed.stamp(NOW))

    def test_overlap_is_deduplicated_and_deletions_are_reference_aware(self):
        client = Fixture(ONE, dict(ONE, incidents=[dict(EXAMPLE, id='42', title='Updated')]), EMPTY, EMPTY)
        both = client.run(types=['fire'])
        self.assertEqual([q['ids'] for q in both['queries']], [['42'], ['42']])
        self.assertEqual([item['title'] for item in both['incidents']], ['Updated'])
        one = client.run(both, types=['fire'], max_queries=1)
        self.assertEqual([q['ids'] for q in one['queries']], [[], ['42']])
        self.assertEqual(len(one['incidents']), 1)
        none = client.run(one, types=['fire'], max_queries=1)
        self.assertEqual(none['incidents'], [])

    def test_valid_zero_and_unsupported_country_or_type_results(self):
        ok = Fixture(EMPTY).run()['queries'][0]
        self.assertEqual((ok['status'], ok['count']), ('ok', 0))
        for bad in [{}, {'count': 0, 'incidents': [EXAMPLE]}, dict(ONE, count=True),
                    {'incidents': [None], 'count': 1}, dict(ONE, incidents=[dict(EXAMPLE, country_code='FR')]),
                    dict(ONE, incidents=[dict(EXAMPLE, occurred_at='2026-11-31 00:00:00')]),
                    dict(ONE, incidents=[dict(EXAMPLE, permalink='https://invalid.test/incident/42')])]:
            with self.subTest(payload=bad):
                result = Fixture(bad, bad).run()
                self.assertEqual(result['queries'][0]['status'], 'failed')
                self.assertIsNone(result['queries'][0]['checkedAt'])
                self.assertEqual(result['incidents'], [])
        ocean = dict(EXAMPLE, country_code=None, country=None, url='javascript:alert(1)')
        ok = Fixture(dict(ONE, incidents=[ocean])).run(countries=[], types=['fire'])
        self.assertEqual(ok['incidents'][0]['url'], '')
        with self.assertRaises(ValueError):
            feed.parse_response(ONE, '', 'flood')

    def test_cap_and_truncation_request_the_intersection_without_claiming_completeness(self):
        capped = {'count': 2000, 'incidents': [dict(EXAMPLE, id=i+1) for i in range(2000)]}
        extended = {'count': 1300, 'incidents': capped['incidents'][:1300]}
        status, count, records = feed.parse_response(extended, 'DE', 'fire')
        self.assertEqual((status, count, len(records)), ('ok', 1300, 1300))
        client = Fixture(capped, dict(ONE, count=2), ONE)
        broad = client.run(types=['fire'])
        self.assertEqual([q['status'] for q in broad['queries']], ['capped', 'capped', 'pending'])
        narrow = client.run(broad, types=['fire'], max_queries=1)
        self.assertEqual(client.calls[-1][1], ('DE', 'fire'))
        self.assertEqual([q['status'] for q in narrow['queries']], ['capped', 'capped', 'ok'])
        self.assertEqual(len(narrow['incidents']), 2000)

    def test_failed_refresh_records_its_own_time_and_keeps_last_evidence_then_expires_it(self):
        failed = HTTPError(feed.TRACKER, 403, 'internal detail', {}, None)
        client = Fixture(ONE, TimeoutError('internal detail'), failed, TimeoutError())
        first = client.run()
        second = client.run(first)
        query = second['queries'][0]
        self.assertEqual(query['status'], 'failed')
        self.assertEqual(query['checkedAt'], feed.stamp(NOW))
        self.assertGreater(query['attemptedAt'], query['checkedAt'])
        self.assertEqual(query['error'], 'HTTP 403')
        self.assertNotIn('internal detail', json.dumps(second))
        self.assertEqual(first['incidents'], second['incidents'])
        client.now += feed.RETENTION
        expired = client.run(second, max_queries=1)
        self.assertIsNone(expired['queries'][0]['checkedAt'])
        self.assertEqual(expired['incidents'], [])

    def test_throttle_and_retry_after_span_multiple_batches(self):
        rate = HTTPError(feed.TRACKER, 429, '', {'Retry-After': '150'}, None)
        client = Fixture(rate, EMPTY, EMPTY)
        first = client.run(countries=['DE', 'CZ'], max_seconds=100)
        self.assertEqual(len(client.calls), 1)
        self.assertEqual([q['status'] for q in first['queries']], ['failed', 'pending'])
        self.assertGreaterEqual(feed.epoch(first['retryAt']), NOW + 150)
        second = client.run(first, countries=['DE', 'CZ'], max_seconds=100)
        self.assertEqual(first, second)
        third = client.run(second, countries=['DE', 'CZ'])
        self.assertEqual(client.calls[1][1], ('CZ', ''))
        self.assertGreaterEqual(client.calls[1][0], NOW + 150)
        self.assertEqual([q['status'] for q in third['queries']], ['ok', 'ok'])
        self.assertEqual(feed.retry_after('Fri, 11 Dec 2026 22:01:00 GMT', NOW), NOW + 60)

    def test_transient_retries_are_paced_and_count_against_both_budgets(self):
        client = Fixture(HTTPError(feed.TRACKER, 503, '', {}, None), ONE)
        result = client.run(countries=['DE', 'CZ'], max_queries=2)
        self.assertEqual([t - NOW for t, _ in client.calls], [0, 21])
        self.assertEqual([q['status'] for q in result['queries']], ['ok', 'pending'])
        self.assertNotIn('error', result['queries'][0])
        short = Fixture(TimeoutError())
        result = short.run(countries=['DE', 'CZ'], max_seconds=25)
        self.assertEqual([q['status'] for q in result['queries']], ['failed', 'pending'])

    def test_snapshot_is_utf8_and_atomic(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'feed.json'
            result = Fixture(ONE).run()
            feed.save(path, result)
            self.assertEqual(json.loads(path.read_text(encoding='utf-8')), result)
            with patch.object(feed, 'MAX_CACHE', 100), self.assertRaises(ValueError):
                feed.save(path, result)
            self.assertEqual(json.loads(path.read_text(encoding='utf-8')), result)


if __name__ == '__main__':
    unittest.main()
