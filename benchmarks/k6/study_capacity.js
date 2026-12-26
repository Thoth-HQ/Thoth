import http from 'k6/http';
import { check, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter } from 'k6/metrics';

const benchData = new SharedArray('bench_users', () => [JSON.parse(open('/data/users.json'))]);

const BASE_URL = __ENV.BASE_URL || 'http://thoth-caddy:80';
const MODE = __ENV.MODE || 'paced';
const VUS = Number(__ENV.VUS || '50');
const DURATION = __ENV.DURATION || '20s';

const unexpectedStatuses = new Counter('unexpected_statuses');

export const options = {
  vus: VUS,
  duration: DURATION,
  noConnectionReuse: false,
  thresholds: {
    http_req_failed: ['rate<0.05'],
  },
};

const FTS_QUERIES = ['opbellen', 'fiets', 'eten', 'werken', 'gemeente', 'uitspraak'];
const PHRASE_QUERIES = ['op de trein', 'naar huis', 'de nieuwe fiets'];
const LOOKUP_FORMS = ['opgebeld', 'liepen', 'kinderen', 'huizen'];

export default function () {
  const data = benchData[0];
  const userIdx = (MODE === 'saturation')
    ? ((__VU - 1 + __ITER) % data.users.length)
    : ((__VU - 1) % data.users.length);
  const user = data.users[userIdx];

  const headers = {
    Authorization: `Bearer ${user.token}`,
    'Content-Type': 'application/json',
  };

  const roll = Math.random();
  let res;
  let routeTag = 'unknown';

  if (roll < 0.20) {
    routeTag = 'home';
    res = http.get(`${BASE_URL}/api/home`, { headers, tags: { route: routeTag } });
  } else if (roll < 0.35) {
    routeTag = 'review_queue';
    res = http.get(`${BASE_URL}/api/review/queue?limit=20`, { headers, tags: { route: routeTag } });
  } else if (roll < 0.55) {
    const queue = http.get(`${BASE_URL}/api/review/queue?limit=20`, {
      headers, tags: { route: 'review_queue' },
    });
    if (queue.status !== 200 || !queue.json('items').length) {
      unexpectedStatuses.add(1, { route: 'review_queue', status: String(queue.status) });
      return;
    }
    const items = queue.json('items');
    const word = items[(__VU + __ITER) % items.length];
    routeTag = 'review_submit';
    const key = `cap-rev-${__VU}-${__ITER}-${Date.now()}`;
    const body = JSON.stringify({
      word_id: word.word_id,
      schedule_version: word.schedule_version,
      rating: 'again',
      duration_ms: 900,
    });
    res = http.post(`${BASE_URL}/api/review/submit`, body, {
      headers: Object.assign({}, headers, { 'Idempotency-Key': key }),
      tags: { route: routeTag },
    });
  } else if (roll < 0.70) {
    routeTag = 'sprint_finish';
    const key = `cap-sprint-${__VU}-${__ITER}-${Date.now()}`;
    const body = JSON.stringify({ total: 10, correct: 8, duration_ms: 1100 });
    res = http.post(`${BASE_URL}/api/practice/sprint/finish`, body, {
      headers: Object.assign({}, headers, { 'Idempotency-Key': key }),
      tags: { route: routeTag },
    });
  } else if (roll < 0.80) {
    routeTag = 'practice_articles';
    res = http.get(`${BASE_URL}/api/practice/articles?limit=10`, { headers, tags: { route: routeTag } });
  } else if (roll < 0.90) {
    routeTag = 'corpus_search';
    const q = (__ITER % 2 === 0)
      ? FTS_QUERIES[(__VU + __ITER) % FTS_QUERIES.length]
      : PHRASE_QUERIES[(__VU + __ITER) % PHRASE_QUERIES.length];
    res = http.get(`${BASE_URL}/api/corpus/search?q=${encodeURIComponent(q)}&limit=10`, {
      headers,
      tags: { route: routeTag },
    });
  } else {
    routeTag = 'lookup';
    const form = LOOKUP_FORMS[(__VU + __ITER) % LOOKUP_FORMS.length];
    res = http.get(`${BASE_URL}/api/lookup?word=${encodeURIComponent(form)}`, {
      headers,
      tags: { route: routeTag },
    });
  }

  const ok = check(res, {
    'status is 200': (r) => r.status === 200,
  });
  if (!ok) {
    unexpectedStatuses.add(1, { route: routeTag, status: String(res.status) });
    console.warn(`UNEXPECTED route=${routeTag} status=${res.status} user=${user.email}`);
  }

  if (MODE === 'paced') {
    sleep(2.0 + Math.random() * 2.0);
  }
}
