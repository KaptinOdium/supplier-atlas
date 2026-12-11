"""Refresh the shared Global Incident Tracker cache from public ISO and type lists.

The collector never reads an Atlas account, supplier list or supplier-derived
geography. Only the browser knows which of the public queries concern a user.
"""
import argparse
import json
import os
import re
import tempfile
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from http.client import HTTPException
from itertools import zip_longest
from math import ceil
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen


DATA = Path(__file__).resolve().parents[1] / 'docs' / 'data'
SCOPE = DATA / 'incident-scope.json'
OUTPUT = DATA / 'incidents.json'
TRACKER = 'https://globalincidenttracker.com'
AGENT = 'Supplier Atlas incident collector/1.0 (+https://github.com/KaptinOdium/supplier-atlas)'
MAX_RESPONSE = 8_000_000
MAX_CACHE = 32_000_000
# Ask for the largest observed list response. Keep each country and category
# independent so a full worldwide response never truncates the merged dataset.
PAGE_SIZE = 2000
TIMEOUT = 12
SPACING = 21  # Fewer than three automated requests per minute, including retries.
RETENTION = 48 * 3600
UTC = timezone.utc


def stamp(seconds):
    return datetime.fromtimestamp(seconds, UTC).isoformat(timespec='seconds').replace('+00:00', 'Z')


def epoch(value):
    if not value:
        return 0
    return datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp()


def retry_after(value, now):
    """Translate both forms of HTTP Retry-After to a UTC deadline."""
    if value:
        try:
            if value.strip().isdigit() and len(value.strip()) <= 9:
                return now + int(value)
            return parsedate_to_datetime(value).timestamp()
        except (ValueError, TypeError, OverflowError):
            pass
    return 0


def fetch(country, kind):
    params = {'format': 'list', 'days': 1, 'limit': PAGE_SIZE}
    if country:
        params['country'] = country
    if kind:
        params['type'] = kind
    request = Request(TRACKER + '/api/incidents.php?' + urlencode(params),
                      headers={'User-Agent': AGENT, 'Accept': 'application/json'})
    with urlopen(request, timeout=TIMEOUT) as response:
        data = response.read(MAX_RESPONSE + 1)
    if len(data) > MAX_RESPONSE:
        raise ValueError('Oversized response')
    return json.loads(data)


def source_url(value):
    if not isinstance(value, str) or len(value) > 2048 or re.search(r'[\x00-\x20\\]', value):
        return ''
    try:
        url = urlsplit(value)
        if url.scheme in ('http', 'https') and url.hostname and '@' not in url.netloc:
            return value
    except ValueError:
        pass
    return ''


def incident(row):
    """Project untrusted records onto the metadata needed for local matching."""
    if not isinstance(row, dict):
        raise ValueError('Invalid record')
    key = str(row.get('id'))
    code = row.get('country_code') or ''
    kind = row.get('type')
    occurred = row.get('occurred_at')
    link = source_url(row.get('permalink'))
    if not (re.fullmatch(r'[1-9][0-9]{0,17}', key)
            and isinstance(code, str) and re.fullmatch(r'(?:[A-Z]{2})?', code)
            and isinstance(kind, str) and re.fullmatch(r'[a-z0-9-]{1,60}', kind)
            and isinstance(occurred, str) and re.fullmatch(r'\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\dZ?', occurred)
            and link.startswith(TRACKER + '/incident/') and len(link) > len(TRACKER + '/incident/')):
        raise ValueError('Invalid record metadata')
    datetime.fromisoformat(occurred.rstrip('Z'))
    item = {'id': key, 'country_code': code, 'type': kind, 'occurred_at': occurred,
            'permalink': link, 'url': source_url(row.get('url'))}
    for field, limit in [('title', 1200), ('source', 120), ('country', 160),
                         ('type_label', 100), ('severity_label', 80)]:
        value = row.get(field) or ''
        if not isinstance(value, str):
            raise ValueError('Invalid text metadata')
        item[field] = value.strip()[:limit]
    if not item['title'] or (code and not item['country']):
        raise ValueError('Missing record fields')
    return item


def parse_response(payload, country, kind):
    """A cap, a shorter-than-reported list and an empty result are distinct."""
    if not isinstance(payload, dict):
        raise ValueError('Invalid feed')
    count, rows = payload.get('count'), payload.get('incidents')
    if type(count) is not int or not isinstance(rows, list) or count < len(rows):
        raise ValueError('Inconsistent count')
    records = {}
    for row in rows:
        item = incident(row)
        if (country and item['country_code'] != country) or (kind and item['type'] != kind):
            raise ValueError('Response does not match the requested filter')
        records[item['id']] = item
    status = 'capped' if len(rows) >= PAGE_SIZE or count > len(rows) else 'ok'
    return status, len(rows), records


def plan(countries, types):
    for code, kind in zip_longest(countries, types):
        if code:
            yield code, ''
        if kind:
            yield '', kind


def initial_query(country, kind):
    return {'country': country, 'type': kind, 'status': 'pending', 'checkedAt': None,
            'attemptedAt': None, 'count': 0, 'ids': []}


def collect(previous, countries, types, *, max_queries=120, max_seconds=2700,
            reader=fetch, clock=time.time, sleep=time.sleep):
    """Take a bounded turn through the oldest attempts and preserve other results."""
    start = clock()
    deadline = start + max_seconds
    next_request = epoch(previous.get('retryAt'))
    records = {item['id']: item for item in map(incident, previous.get('incidents', []))}
    old = {(q['country'], q['type']): q for q in previous.get('queries', [])}
    queries = {}

    def include(key):
        if key not in queries:
            queries[key] = dict(old[key]) if key in old else initial_query(*key)

    def add_splits():
        # A capped fire list and a capped US list can *both* omit a US fire.
        # Supplement both broad queries, without relabelling either as complete.
        hot = [kind for kind in types if queries['', kind]['status'] == 'capped']
        for country in countries:
            if queries[country, '']['status'] == 'capped':
                for kind in hot:
                    include((country, kind))

    for key in plan(countries, types):
        include(key)
    add_splits()
    # Never let a dead endpoint or a new supplemental query starve the rotation.
    queue = sorted(queries, key=lambda key: queries[key]['attemptedAt'] or '')
    remaining = max_queries
    for key in queue:
        if not remaining or max(clock(), next_request) + TIMEOUT > deadline:
            break
        query = queries[key]
        for attempt in range(2):
            wait = next_request - clock()
            if wait > 0:
                sleep(wait)
            remaining -= 1
            query['attemptedAt'] = stamp(clock())
            retry, pause = True, 0
            try:
                status, count, updates = parse_response(reader(*key), *key)
            except HTTPError as exc:
                pause = retry_after(exc.headers.get('Retry-After') if exc.headers else None, clock())
                retry = exc.code in (408, 429) or 500 <= exc.code < 600
                reason = 'HTTP ' + str(exc.code)
                exc.close()
            except (HTTPException, OSError):
                reason = 'Network error or timeout'
            except (ValueError, RecursionError):
                reason = 'Invalid or mismatched response'
            else:
                records.update(updates)
                query.update(status=status, checkedAt=stamp(clock()), count=count, ids=list(updates))
                query.pop('error', None)
                break
            finally:
                next_request = max(clock() + SPACING, pause)
            # Keep previous evidence and its actual date visible after a failed refresh.
            query.update(status='failed', error=reason)
            if not retry or not remaining or next_request + TIMEOUT > deadline:
                break

    add_splits()
    finish = clock()
    used = set()
    for query in queries.values():
        if query['checkedAt'] and epoch(query['checkedAt']) < finish - RETENTION:
            query.update(status='failed', error='Expired result', checkedAt=None, count=0, ids=[])
        used.update(query['ids'])
    generated = previous.get('generatedAt') if remaining == max_queries else None
    result = {'version': 1, 'generatedAt': generated or stamp(finish),
              'queries': list(queries.values()), 'incidents': [records[key] for key in sorted(used)]}
    if next_request > finish:
        # Include the inter-request delay across sequential jobs and manual runs.
        result['retryAt'] = stamp(ceil(next_request))
    return result


def save(path, snapshot):
    data = json.dumps(snapshot, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(data) > MAX_CACHE:
        raise ValueError('Cache exceeds size limit; previous snapshot kept')
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(data)
        temp.write(b'\n')
    try:
        os.replace(temp.name, path)
    finally:
        Path(temp.name).unlink(missing_ok=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=OUTPUT)
    parser.add_argument('--max-queries', type=int, default=120, help='HTTP attempt budget, including retries')
    parser.add_argument('--max-seconds', type=int, default=2700)
    parser.add_argument('--countries', help='Comma-separated codes for a limited test run')
    parser.add_argument('--types', help='Comma-separated categories for a limited test run')
    args = parser.parse_args(argv)
    if args.max_queries < 1 or args.max_seconds < TIMEOUT:
        parser.error('Allow at least one request and %s seconds.' % TIMEOUT)
    scope = json.loads(SCOPE.read_text(encoding='utf-8'))
    countries, types = scope['countries'], scope['types']
    if args.countries is not None or args.types is not None:
        if args.output.resolve() == OUTPUT.resolve():
            parser.error('Use a separate --output file for a restricted test run.')
        countries = list(dict.fromkeys(filter(None, (args.countries or '').split(','))))
        types = list(dict.fromkeys(filter(None, (args.types or '').split(','))))
        if (not countries and not types) or set(countries) - set(scope['countries']) or set(types) - set(scope['types']):
            parser.error('Choose valid country or type keys from incident-scope.json.')
    old = json.loads(args.output.read_text(encoding='utf-8')) if args.output.exists() else {}
    if old and old.get('version') != 1:
        parser.error('Unrecognized snapshot format.')
    result = collect(old, countries, types, max_queries=args.max_queries, max_seconds=args.max_seconds)
    save(args.output, result)
    totals = {s: sum(q['status'] == s for q in result['queries']) for s in ('ok', 'capped', 'failed', 'pending')}
    print(f"{len(result['incidents'])} distinct public incidents. Query status: {totals}")


if __name__ == '__main__':
    main()
